package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	_ "modernc.org/sqlite"
	c "portfolio/internal/contracts"
)

// Embedder returns ("", nil, nil) when explicitly disabled. All enabled-provider
// failures must return errors; malformed successful responses are rejected.
type Embedder func(context.Context, []string) (string, [][]float32, error)
type Reranker func(context.Context, string, []c.MemorySearchHit) ([]c.MemorySearchHit, string, error)
type Option func(*Engine)

func WithEmbedder(f Embedder) Option { return func(e *Engine) { e.embed = f } }
func WithReranker(f Reranker) Option { return func(e *Engine) { e.rerank = f } }

type document struct {
	entry c.MemoryEntry
	blob  []byte
}

// Engine owns only a disposable search database. Close releases both index and
// change-observer connections. No FTS objects are ever created in the ledger.
type Engine struct {
	mu       sync.Mutex
	index    *sql.DB
	observer *sql.DB
	ledger   *sql.DB
	version  int64
	ready    bool
	docs     map[string]document
	embed    Embedder
	rerank   Reranker
	// Set only after a real adapter response; status never guesses compatibility.
	activeModel string
	activeDims  int
}

// sqlitePathURI builds an RFC 8089 file URI. Windows drive-letter paths need a
// leading slash (/C:/...) so net/url emits file:///C:/... instead of an opaque URI.
func sqlitePathURI(filePath string, windowsOS bool) url.URL {
	slashed := filepath.ToSlash(filePath)
	if windowsOS {
		slashed = strings.ReplaceAll(slashed, "\\", "/")
		if len(slashed) >= 2 && slashed[1] == ':' && slashed[0] != '/' {
			slashed = "/" + slashed
		}
	}
	return url.URL{Scheme: "file", Path: slashed}
}

func (e *Engine) recordEmbeddingModel(model string, dims int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.activeModel, e.activeDims = model, dims
}

func New(stateDir string, opts ...Option) (*Engine, error) {
	name := ":memory:"
	if stateDir != "" {
		if err := os.MkdirAll(stateDir, 0700); err != nil {
			return nil, err
		}
		p, err := filepath.Abs(filepath.Join(stateDir, ".search-fts.db"))
		if err != nil {
			return nil, err
		}
		u := sqlitePathURI(p, runtime.GOOS == "windows")
		name = u.String()
	}
	db, err := sql.Open("sqlite", name)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA busy_timeout=5000; CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(entry_id UNINDEXED,kind UNINDEXED,workbook_id UNINDEXED,symbol UNINDEXED,trading_day UNINDEXED,title_tokens,body_tokens)`)
	if err != nil {
		db.Close()
		return nil, err
	}
	e := &Engine{index: db}
	for _, o := range opts {
		o(e)
	}
	return e, nil
}
func (e *Engine) Close() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.observer != nil {
		if err := e.observer.Close(); err != nil {
			return err
		}
	}
	return e.index.Close()
}

func (e *Engine) observe(ctx context.Context, db *sql.DB) (int64, error) {
	if e.ledger != db {
		if e.observer != nil {
			if err := e.observer.Close(); err != nil {
				return 0, err
			}
		}
		e.observer = nil
		e.ledger = db
		e.ready = false
		rows, err := db.QueryContext(ctx, "PRAGMA database_list")
		if err != nil {
			return 0, err
		}
		var file string
		for rows.Next() {
			var seq int
			var name, p string
			if err = rows.Scan(&seq, &name, &p); err != nil {
				rows.Close()
				return 0, err
			}
			if name == "main" {
				file = p
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return 0, err
		}
		if file != "" {
			u := sqlitePathURI(file, runtime.GOOS == "windows")
			q := u.Query()
			q.Set("mode", "ro")
			u.RawQuery = q.Encode()
			e.observer, err = sql.Open("sqlite", u.String())
			if err != nil {
				return 0, err
			}
			e.observer.SetMaxOpenConns(1)
		}
	}
	if e.observer == nil {
		return -1, nil
	}
	var version int64
	err := e.observer.QueryRowContext(ctx, "PRAGMA data_version").Scan(&version)
	return version, err
}
func (e *Engine) RebuildIndex(ctx context.Context, db *sql.DB) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.refresh(ctx, db, true)
}
func (e *Engine) refresh(ctx context.Context, db *sql.DB, force bool) error {
	version, err := e.observe(ctx, db)
	if err != nil {
		return err
	}
	if !force && e.ready && version != -1 && version == e.version {
		return nil
	}
	docs, err := loadDocuments(ctx, db)
	if err != nil {
		e.ready = false
		return err
	}
	// Pre-tokenization is derived metadata. Updating only changed rows avoids
	// dirtying the ledger or triggering rebuilds on repeated read requests.
	for _, d := range docs {
		if strings.HasPrefix(d.entry.ID, "pattern:") || strings.HasPrefix(d.entry.ID, "trade:") || strings.HasPrefix(d.entry.ID, "daily:") {
			continue
		}
		tokens := TokenizeSearch(d.entry.Title + " " + d.entry.ContentMD + " " + strings.Join(d.entry.Tags, " "))
		if _, err = db.ExecContext(ctx, `UPDATE memory_entries SET cjk_tokens=? WHERE id=? AND cjk_tokens<>?`, tokens, d.entry.ID, tokens); err != nil {
			return err
		}
	}
	tx, err := e.index.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM memory_fts`); err != nil {
		return err
	}
	for _, d := range docs {
		v := d.entry
		if _, err = tx.ExecContext(ctx, `INSERT INTO memory_fts(entry_id,kind,workbook_id,symbol,trading_day,title_tokens,body_tokens) VALUES(?,?,?,?,?,?,?)`, v.ID, v.Kind, value(v.WorkbookID), v.Symbol, v.TradingDay, TokenizeSearch(v.Title), TokenizeSearch(v.ContentMD+" "+v.Symbol+" "+strings.Join(v.Tags, " "))); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	e.docs = docs
	e.ready = true
	// Retain the pre-read version: concurrent commits (including derived token
	// writes) cause one more refresh rather than allowing a stale snapshot.
	e.version = version
	return nil
}

// confirmedText walks saved review text using the same provenance paths as
// the editor, including individual array items and nested paragraph fields.
func confirmedText(provenance map[string]c.AIProvenanceEntry, path string, node any) []string {
	if Unconfirmed(provenance, path) {
		return nil
	}
	var out []string
	switch v := node.(type) {
	case string:
		if strings.TrimSpace(v) != "" {
			out = append(out, v)
		}
	case []any:
		for i, child := range v {
			out = append(out, confirmedText(provenance, fmt.Sprintf("%s.%d", path, i), child)...)
		}
	case map[string]any:
		keys := make([]string, 0, len(v))
		for key := range v {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			out = append(out, confirmedText(provenance, path+"."+key, v[key])...)
		}
	}
	return out
}

func loadDocuments(ctx context.Context, db *sql.DB) (map[string]document, error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	docs := map[string]document{}
	rows, err := tx.QueryContext(ctx, `SELECT `+entryColumns+` FROM memory_entries WHERE `+freshEpisodeSQL)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		v, err := scanEntry(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		docs[v.ID] = document{entry: v}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT id,embedding_blob FROM memory_entries WHERE embedding_blob IS NOT NULL AND `+freshEpisodeSQL)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var blob []byte
		if err = rows.Scan(&id, &blob); err != nil {
			rows.Close()
			return nil, err
		}
		if d, ok := docs[id]; ok {
			d.blob = blob
			docs[id] = d
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT id,title,category,summary,book_name,chapter_ref,print_page,pdf_page FROM pattern_cards`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, title, cat, summary, book, chapter, print, pdf string
		if err = rows.Scan(&id, &title, &cat, &summary, &book, &chapter, &print, &pdf); err != nil {
			rows.Close()
			return nil, err
		}
		v := c.MemoryEntry{ID: "pattern:" + id, Kind: c.MemoryKindBookNote, SourceType: "PATTERN_CARD", SourceID: id, Title: title, ContentMD: strings.TrimSpace(fmt.Sprintf("%s\n\n%s %s (print %s / PDF %s)", summary, book, chapter, print, pdf)), Tags: c.List[string]{cat}}
		docs[v.ID] = document{entry: v}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT d.workbook_id,d.trading_day,d.executive_summary,d.edge_note,d.danger_note,d.lessons_json,d.what_worked_json,d.what_didnt_json,COALESCE(m.worked_items_json,'[]'),COALESCE(m.didnt_items_json,'[]'),COALESCE(m.ai_provenance_json,'{}'),COALESCE(m.revision,0),d.grade_comment,d.market_phases_json,d.execution_notes_json,d.scratchpad_md,d.ref_english_text,d.ref_chinese_translation,COALESCE(m.reflection_prompts_json,'[]') FROM daily_reviews d LEFT JOIN daily_review_meta m USING(workbook_id,trading_day)`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var wb, day, summary, edge, danger, lessons, worked, didnt, wi, di, prov string
		var gradeComment, phases, execution, scratchpad, english, chinese, prompts string
		var rev int
		if err = rows.Scan(&wb, &day, &summary, &edge, &danger, &lessons, &worked, &didnt, &wi, &di, &prov, &rev, &gradeComment, &phases, &execution, &scratchpad, &english, &chinese, &prompts); err != nil {
			rows.Close()
			return nil, err
		}
		var p map[string]c.AIProvenanceEntry
		var ls []c.Lesson
		var ws, ds []string
		var wis, dis []c.ReviewItem
		for _, x := range []struct {
			raw string
			dst any
		}{{prov, &p}, {lessons, &ls}, {worked, &ws}, {didnt, &ds}, {wi, &wis}, {di, &dis}} {
			if err = json.Unmarshal([]byte(x.raw), x.dst); err != nil {
				rows.Close()
				return nil, err
			}
		}
		var body []string
		for _, x := range []struct{ path, text string }{{"overview.grade_comment", gradeComment}, {"scratchpad.markdown", scratchpad}, {"reference.ref_english_text", english}, {"reference.ref_chinese_translation", chinese}} {
			body = append(body, confirmedText(p, x.path, x.text)...)
		}
		for _, x := range []struct{ path, raw string }{{"overview.market_phases", phases}, {"execution.notes", execution}, {"conclusion.reflection_prompts", prompts}} {
			var tree any
			if err = json.Unmarshal([]byte(x.raw), &tree); err != nil {
				rows.Close()
				return nil, err
			}
			body = append(body, confirmedText(p, x.path, tree)...)
		}
		for _, x := range []struct{ key, text string }{{"executive_summary", summary}, {"edge_note", edge}, {"danger_note", danger}} {
			if !Unconfirmed(p, "overview", x.key) {
				body = append(body, x.text)
			}
		}
		for _, l := range ConfirmedLessons(ls, p) {
			body = append(body, l.Title+" "+l.Action)
		}
		for _, x := range []struct {
			key    string
			items  []c.ReviewItem
			legacy []string
		}{{"worked_items", wis, ws}, {"didnt_items", dis, ds}} {
			if len(x.items) > 0 {
				for i, v := range x.items {
					root := fmt.Sprintf("conclusion.%s.%d", x.key, i)
					body = append(body, confirmedText(p, root+".title", v.Title)...)
					body = append(body, confirmedText(p, root+".detail", v.Detail)...)
				}
			} else {
				key := "what_worked"
				if x.key == "didnt_items" {
					key = "what_didnt"
				}
				for i, v := range x.legacy {
					if !Unconfirmed(p, "conclusion", key, fmt.Sprint(i)) {
						body = append(body, v)
					}
				}
			}
		}
		text := strings.TrimSpace(strings.Join(body, "\n"))
		if text == "" {
			continue
		}
		v := c.MemoryEntry{ID: "daily:" + wb + ":" + day, Kind: c.MemoryKindEpisode, WorkbookID: &wb, SourceType: "DAILY_REVIEW", SourceID: wb + ":" + day, SourceRevision: rev, TradingDay: day, Title: day + " Daily Review", ContentMD: text}
		docs[v.ID] = document{entry: v}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = tx.QueryContext(ctx, `SELECT t.id,t.workbook_id,t.trading_day,t.symbol,t.notes_md,t.setup_tags_json,t.mistake_tags_json,COALESCE(m.lesson_summary_md,''),COALESCE(m.revision,0) FROM trades t LEFT JOIN trade_review_meta m ON m.trade_id=t.id WHERE trim(t.notes_md)<>'' OR t.setup_tags_json<>'[]' OR t.mistake_tags_json<>'[]' OR trim(COALESCE(m.lesson_summary_md,''))<>''`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, wb, day, symbol, notes, setups, mistakes, lesson string
		var rev int
		if err = rows.Scan(&id, &wb, &day, &symbol, &notes, &setups, &mistakes, &lesson, &rev); err != nil {
			rows.Close()
			return nil, err
		}
		var a, b []string
		if err = json.Unmarshal([]byte(setups), &a); err != nil {
			rows.Close()
			return nil, err
		}
		if err = json.Unmarshal([]byte(mistakes), &b); err != nil {
			rows.Close()
			return nil, err
		}
		notes, _, _ = strings.Cut(notes, "<!-- entry-checklist -->")
		if strings.TrimSpace(notes+lesson) == "" && len(a)+len(b) == 0 {
			continue
		}
		v := c.MemoryEntry{ID: "trade:" + id, Kind: c.MemoryKindEpisode, WorkbookID: &wb, SourceType: "TRADE", SourceID: id, SourceRevision: rev, TradingDay: day, Symbol: symbol, Title: day + " " + symbol + " Trade", ContentMD: strings.TrimSpace(notes + "\n\n" + lesson), Tags: append(a, b...)}
		docs[v.ID] = document{entry: v}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return docs, nil
}
