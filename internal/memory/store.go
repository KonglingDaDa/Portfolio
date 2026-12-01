package memory

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	c "portfolio/internal/contracts"
)

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type invalid string

func (e invalid) Error() string { return string(e) }
func value[T any](p *T) (v T) {
	if p != nil {
		return *p
	}
	return
}
func hash(s string) string { b := sha256.Sum256([]byte(s)); return hex.EncodeToString(b[:]) }
func validDay(s string) bool {
	d, e := time.Parse(time.DateOnly, s)
	return e == nil && d.Year() > 0 && d.Format(time.DateOnly) == s
}
func validKind(k c.MemoryKind) bool {
	return k == c.MemoryKindBookNote || k == c.MemoryKindEpisode || k == c.MemoryKindHabitTrend || k == c.MemoryKindMacroEvent
}

func validateInput(in c.MemoryEntryInput) error {
	if !validKind(in.Kind) {
		return invalid("invalid memory kind")
	}
	if strings.TrimSpace(in.Title) == "" || strings.TrimSpace(in.ContentMD) == "" {
		return invalid("title and content_md are required")
	}
	if len(in.Title) > 4096 || len(in.ContentMD) > 1<<20 {
		return invalid("memory entry too large")
	}
	if in.WorkbookID != nil && strings.TrimSpace(*in.WorkbookID) == "" {
		return invalid("workbook_id must not be empty")
	}
	if value(in.SourceRevision) < 0 {
		return invalid("source_revision must be nonnegative")
	}
	if d := value(in.TradingDay); d != "" && !validDay(d) {
		return invalid("invalid trading_day")
	}
	if len(in.Tags) > 100 {
		return invalid("too many tags")
	}
	for _, tag := range in.Tags {
		if len(tag) > 256 {
			return invalid("tag too long")
		}
	}
	return nil
}

const entryColumns = `id,kind,workbook_id,topic_key,source_type,source_id,source_revision,trading_day,symbol,title,content_md,tags_json,embedding_model,embedding_dims,content_sha256,updated_at`

func scanEntry(row interface{ Scan(...any) error }) (e c.MemoryEntry, err error) {
	var tags, updated string
	err = row.Scan(&e.ID, &e.Kind, &e.WorkbookID, &e.TopicKey, &e.SourceType, &e.SourceID, &e.SourceRevision, &e.TradingDay, &e.Symbol, &e.Title, &e.ContentMD, &tags, &e.EmbeddingModel, &e.EmbeddingDims, &e.ContentSHA256, &updated)
	if err != nil {
		return
	}
	if err = json.Unmarshal([]byte(tags), &e.Tags); err != nil {
		return
	}
	e.UpdatedAt, err = time.Parse(time.RFC3339Nano, updated)
	return
}
func checkWorkbook(ctx context.Context, q queryer, id *string) error {
	if id == nil {
		return nil
	}
	var n int
	if err := q.QueryRowContext(ctx, `SELECT count(*) FROM workbooks WHERE id=?`, *id).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return invalid("unknown workbook_id")
	}
	return nil
}
func insertEntry(ctx context.Context, tx *sql.Tx, in c.MemoryEntryInput, id string) (c.MemoryEntry, error) {
	var out c.MemoryEntry
	if err := validateInput(in); err != nil {
		return out, err
	}
	if err := checkWorkbook(ctx, tx, in.WorkbookID); err != nil {
		return out, err
	}
	tags, err := json.Marshal(in.Tags)
	if err != nil {
		return out, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO memory_entries(id,kind,workbook_id,topic_key,source_type,source_id,source_revision,trading_day,symbol,title,content_md,tags_json,cjk_tokens,content_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, in.Kind, in.WorkbookID, value(in.TopicKey), value(in.SourceType), value(in.SourceID), value(in.SourceRevision), value(in.TradingDay), value(in.Symbol), in.Title, in.ContentMD, string(tags), TokenizeSearch(in.Title+" "+in.ContentMD+" "+strings.Join(in.Tags, " ")), hash(in.ContentMD))
	if err != nil {
		return out, err
	}
	return scanEntry(tx.QueryRowContext(ctx, `SELECT `+entryColumns+` FROM memory_entries WHERE id=?`, id))
}
func CreateEntry(ctx context.Context, db *sql.DB, in c.MemoryEntryInput) (c.MemoryEntry, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return c.MemoryEntry{}, err
	}
	defer tx.Rollback()
	e, err := insertEntry(ctx, tx, in, "mem_"+uuid.NewString())
	if err != nil {
		return e, err
	}
	return e, tx.Commit()
}

func validateQuery(q c.MemorySearchQuery) error {
	if q.Kind != nil && !validKind(*q.Kind) {
		return invalid("invalid kind")
	}
	if q.WorkbookID != nil && strings.TrimSpace(*q.WorkbookID) == "" {
		return invalid("empty workbook_id")
	}
	for _, d := range []*string{q.DateFrom, q.DateTo} {
		if d != nil && !validDay(*d) {
			return invalid("invalid date filter")
		}
	}
	if q.DateFrom != nil && q.DateTo != nil && *q.DateFrom > *q.DateTo {
		return invalid("date_from exceeds date_to")
	}
	if q.Limit != nil && (*q.Limit < 1 || *q.Limit > 100) {
		return invalid("limit must be 1..100")
	}
	if q.Offset != nil && (*q.Offset < 0 || *q.Offset > 100000) {
		return invalid("offset must be 0..100000")
	}
	if q.Q != nil && len(*q.Q) > 4096 {
		return invalid("query too long")
	}
	return nil
}

// An omitted workbook means LIVE workbooks included in statistics, plus global
// book knowledge. Explicit IDs never include any other workbook.
const freshEpisodeSQL = `(source_type<>'DAILY_REVIEW' OR EXISTS (SELECT 1 FROM daily_reviews d LEFT JOIN daily_review_meta m USING(workbook_id,trading_day) WHERE d.workbook_id||':'||d.trading_day=memory_entries.source_id AND COALESCE(m.revision,0)=memory_entries.source_revision))`

func scopeSQL(q c.MemorySearchQuery) (string, []any) {
	clauses := []string{freshEpisodeSQL}
	args := []any{}
	if q.WorkbookID != nil {
		clauses = append(clauses, `(workbook_id=? OR workbook_id IS NULL)`)
		args = append(args, *q.WorkbookID)
	} else {
		clauses = append(clauses, `(workbook_id IS NULL OR workbook_id IN (SELECT id FROM workbooks WHERE kind='LIVE' AND include_in_stats=1))`)
	}
	if q.Kind != nil {
		clauses = append(clauses, "kind=?")
		args = append(args, *q.Kind)
	}
	if q.Symbol != nil {
		clauses = append(clauses, "(symbol=? OR symbol='')")
		args = append(args, *q.Symbol)
	}
	if q.DateFrom != nil {
		clauses = append(clauses, "(trading_day='' OR trading_day>=?)")
		args = append(args, *q.DateFrom)
	}
	if q.DateTo != nil {
		clauses = append(clauses, "(trading_day='' OR trading_day<=?)")
		args = append(args, *q.DateTo)
	}
	return strings.Join(clauses, " AND "), args
}
func readEntries(ctx context.Context, q queryer, filter c.MemorySearchQuery) ([]c.MemoryEntry, error) {
	where, args := scopeSQL(filter)
	rows, err := q.QueryContext(ctx, `SELECT `+entryColumns+` FROM memory_entries WHERE `+where+` ORDER BY updated_at DESC,id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []c.MemoryEntry
	for rows.Next() {
		e, err := scanEntry(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
func ListEntries(ctx context.Context, db *sql.DB, q c.MemorySearchQuery) (c.List[c.MemoryEntry], error) {
	if err := validateQuery(q); err != nil {
		return nil, err
	}
	all, err := readEntries(ctx, db, q)
	if err != nil {
		return nil, err
	}
	if s := strings.TrimSpace(value(q.Q)); s != "" {
		var filtered []c.MemoryEntry
		for _, e := range all {
			if strings.Contains(strings.ToLower(e.Title+" "+e.ContentMD), strings.ToLower(s)) {
				filtered = append(filtered, e)
			}
		}
		all = filtered
	}
	start, end := pageBounds(len(all), q)
	return all[start:end], nil
}
func pageBounds(n int, q c.MemorySearchQuery) (int, int) {
	start := min(value(q.Offset), n)
	limit := 20
	if q.Limit != nil {
		limit = *q.Limit
	}
	return start, min(start+limit, n)
}

// ConfirmedLessons removes unaccepted AI-owned blocks before they can re-enter
// model context. Provenance keys accept dotted paths and JSON pointer paths.
func ConfirmedLessons(lessons []c.Lesson, provenance map[string]c.AIProvenanceEntry) []c.Lesson {
	out := []c.Lesson{}
	for i, l := range lessons {
		if !Unconfirmed(provenance, "conclusion.lessons", fmt.Sprint(i), "title") && !Unconfirmed(provenance, "conclusion.lessons", fmt.Sprint(i), "action") {
			out = append(out, l)
		}
	}
	return out
}
func Unconfirmed(provenance map[string]c.AIProvenanceEntry, parts ...string) bool {
	target := strings.Join(parts, ".")
	for key, p := range provenance {
		if !strings.HasPrefix(strings.ToLower(p.Origin), "ai") || p.Accepted {
			continue
		}
		key = strings.Trim(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(key, "/", "."), "[", "."), "]", ""), ".")
		if key == target || strings.HasPrefix(target, key+".") {
			return true
		}
	}
	return false
}

// SyncConfirmedDay is called after a human save commits. Existing source rows
// are replaced atomically, including deletion when all lessons become drafts.
func SyncConfirmedDay(ctx context.Context, db *sql.DB, workbookID, tradingDay string) error {
	return SyncConfirmedDayWithGate(ctx, db, workbookID, tradingDay, nil)
}

// SyncConfirmedDayWithGate evaluates only confirmed text outside the write
// transaction, then verifies the source snapshot under SQLite's write lock.
// A rejected replacement removes the old episode instead of leaving stale text.
func SyncConfirmedDayWithGate(ctx context.Context, db *sql.DB, workbookID, tradingDay string, gate func(context.Context, string) (bool, error)) error {
	if !validDay(tradingDay) {
		return invalid("invalid trading day")
	}
	const snapshotSQL = `SELECT d.lessons_json,COALESCE(m.ai_provenance_json,'{}'),COALESCE(m.revision,0) FROM daily_reviews d LEFT JOIN daily_review_meta m USING(workbook_id,trading_day) WHERE d.workbook_id=? AND d.trading_day=?`
	var lessonsJSON, provenanceJSON string
	var revision int
	err := db.QueryRowContext(ctx, snapshotSQL, workbookID, tradingDay).Scan(&lessonsJSON, &provenanceJSON, &revision)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var lessons []c.Lesson
	var provenance map[string]c.AIProvenanceEntry
	if err == nil {
		if err = json.Unmarshal([]byte(lessonsJSON), &lessons); err != nil {
			return err
		}
		if err = json.Unmarshal([]byte(provenanceJSON), &provenance); err != nil {
			return err
		}
	}
	sourceID := workbookID + ":" + tradingDay
	var body strings.Builder
	for _, l := range ConfirmedLessons(lessons, provenance) {
		if strings.TrimSpace(l.Title+l.Action) != "" {
			fmt.Fprintf(&body, "### %s\n\n%s\n\n", l.Title, l.Action)
		}
	}
	// Immediately evict any outdated episode whose revision or confirmed text no longer matches
	// before calling the remote gate, so a gate outage can never leave revoked lessons searchable.
	trimmedBody := strings.TrimSpace(body.String())
	if _, err = db.ExecContext(ctx, `DELETE FROM memory_entries WHERE source_type='DAILY_REVIEW' AND source_id=? AND (source_revision<>? OR content_sha256<>?)`, sourceID, revision, hash(trimmedBody)); err != nil {
		return err
	}
	if body.Len() > 0 && gate != nil {
		keep, err := gate(ctx, trimmedBody)
		if err != nil {
			return err
		}
		if !keep {
			body.Reset()
		}
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "UPDATE daily_reviews SET lessons_json=lessons_json WHERE workbook_id=? AND trading_day=?", workbookID, tradingDay); err != nil {
		return err
	}
	var currentLessons, currentProvenance string
	var currentRevision int
	err = tx.QueryRowContext(ctx, snapshotSQL, workbookID, tradingDay).Scan(&currentLessons, &currentProvenance, &currentRevision)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if currentLessons != lessonsJSON || currentProvenance != provenanceJSON || currentRevision != revision {
		return errors.New("review changed during memory evaluation; stale verdict discarded")
	}
	id := "episode_" + hash(sourceID)
	// Keep the stable ID, but invalidate vectors when their source text changes.
	if body.Len() == 0 {
		_, err = tx.ExecContext(ctx, `DELETE FROM memory_entries WHERE source_type='DAILY_REVIEW' AND source_id=?`, sourceID)
	} else {
		text := strings.TrimSpace(body.String())
		title := tradingDay + " Trading Lessons"
		_, err = tx.ExecContext(ctx, `DELETE FROM memory_entries WHERE source_type='DAILY_REVIEW' AND source_id=? AND id<>?`, sourceID, id)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO memory_entries(id,kind,workbook_id,source_type,source_id,source_revision,trading_day,title,content_md,cjk_tokens,content_sha256) VALUES(?,'EPISODE',?,'DAILY_REVIEW',?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET source_revision=excluded.source_revision,title=excluded.title,content_md=excluded.content_md,cjk_tokens=excluded.cjk_tokens,content_sha256=excluded.content_sha256,embedding_model=CASE WHEN memory_entries.content_sha256=excluded.content_sha256 THEN memory_entries.embedding_model ELSE '' END,embedding_dims=CASE WHEN memory_entries.content_sha256=excluded.content_sha256 THEN memory_entries.embedding_dims ELSE 0 END,embedding_blob=CASE WHEN memory_entries.content_sha256=excluded.content_sha256 THEN memory_entries.embedding_blob ELSE NULL END,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`, id, workbookID, sourceID, revision, tradingDay, title, text, TokenizeSearch(title+" "+text), hash(text))
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}
