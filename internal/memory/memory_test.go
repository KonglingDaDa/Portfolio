package memory

import (
	"context"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

const live = "wb_default_live"

func ptr[T any](v T) *T { return &v }
func fixture(t *testing.T) (*sql.DB, *Engine, string) {
	t.Helper()
	root := t.TempDir()
	d, err := db.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	e, err := New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := e.Close(); err != nil {
			t.Error(err)
		}
		d.Close()
	})
	exec(t, d, `INSERT INTO workbooks(id,name,kind,include_in_stats) VALUES('sim','Simulation','SIM',1),('excluded','Excluded live','LIVE',0)`)
	return d, e, root
}
func exec(t *testing.T, d *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.Exec(q, args...); err != nil {
		t.Fatal(err)
	}
}
func addEntry(t *testing.T, d *sql.DB, wb *string, title, body string) c.MemoryEntry {
	t.Helper()
	v, err := CreateEntry(context.Background(), d, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, WorkbookID: wb, Title: title, ContentMD: body})
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func search(t *testing.T, e *Engine, d *sql.DB, text string, wb *string) c.MemorySearchResponse {
	t.Helper()
	v, err := e.Search(context.Background(), d, c.MemorySearchQuery{Q: &text, WorkbookID: wb, Limit: ptr(100)})
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func ids(v c.MemorySearchResponse) []string {
	out := []string{}
	for _, h := range v.Hits {
		out = append(out, h.Entry.ID)
	}
	return out
}
func containsID(v c.MemorySearchResponse, id string) bool {
	for _, h := range v.Hits {
		if h.Entry.ID == id {
			return true
		}
	}
	return false
}

func TestChineseBigramsAndScope(t *testing.T) {
	tokens := strings.Fields(TokenizeSearch("亏损加仓 反手 MES MNQ 2026"))
	for _, want := range []string{"亏", "亏损", "损加", "加仓", "反手", "mes", "mnq", "2026"} {
		found := false
		for _, got := range tokens {
			if got == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing token %q: %v", want, tokens)
		}
	}
	d, e, root := fixture(t)
	l := addEntry(t, d, ptr(live), "执行纪律", "亏损加仓之后反手")
	s := addEntry(t, d, ptr("sim"), "模拟纪律", "反手 加仓")
	x := addEntry(t, d, ptr("excluded"), "不计统计", "反手 加仓")
	g := addEntry(t, d, nil, "原书", "反手之前等待信号")
	for _, term := range []string{"反手", "加仓"} {
		v := search(t, e, d, term, ptr(live))
		if v.RetrievalMode != "FTS5_LEXICAL" || !containsID(v, l.ID) || containsID(v, s.ID) || containsID(v, x.ID) {
			t.Fatalf("scoping %q: %+v", term, v)
		}
	}
	v := search(t, e, d, "反手", nil)
	if !containsID(v, g.ID) || containsID(v, s.ID) || containsID(v, x.ID) {
		t.Fatal(ids(v))
	}
	v = search(t, e, d, "反手", ptr("sim"))
	if !containsID(v, s.ID) || containsID(v, l.ID) {
		t.Fatal(ids(v))
	}
	if _, err := os.Stat(filepath.Join(root, ".search-fts.db")); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := d.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name LIKE 'memory_fts%'`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("FTS polluted ledger: %d %v", count, err)
	}
	var text string
	if err := d.QueryRow(`SELECT cjk_tokens FROM memory_entries WHERE id=?`, l.ID).Scan(&text); err != nil || !strings.Contains(text, "反手") {
		t.Fatalf("tokens not persisted: %q %v", text, err)
	}
	// SQLite commits by another connection invalidate the observer automatically.
	exec(t, d, `UPDATE memory_entries SET content_md='独特形态' WHERE id=?`, l.ID)
	if containsID(search(t, e, d, "加仓", ptr(live)), l.ID) {
		t.Fatal("stale index after update")
	}
	exec(t, d, `DELETE FROM memory_entries WHERE id=?`, g.ID)
	if containsID(search(t, e, d, "反手", ptr(live)), g.ID) {
		t.Fatal("stale index after delete")
	}
}
func TestAllSourcesAndDraftSuppression(t *testing.T) {
	d, e, _ := fixture(t)
	exec(t, d, `INSERT INTO pattern_cards(id,title,summary) VALUES('p','反手形态','等待确认')`)
	exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,executive_summary,lessons_json) VALUES(?,'2026-11-20','确认反手','[{"title":"禁止加仓","action":"等待"},{"title":"幻觉标签","action":"不可信"}]')`, live)
	exec(t, d, `INSERT INTO daily_review_meta(workbook_id,trading_day,ai_provenance_json) VALUES(?,'2026-11-20','{"conclusion.lessons.1":{"origin":"ai","accepted":false}}')`, live)
	addTrade(t, d, "trade", live, "2026-11-20", "A", "ON_PLAN", "反手笔记")
	addTrade(t, d, "machine", live, "2026-11-20", "A", "ON_PLAN", "<!-- entry-checklist -->{\"text\":\"反手\"}")
	exec(t, d, `INSERT INTO trade_review_meta(trade_id,lesson_summary_md) VALUES('trade','加仓经验')`)
	v := search(t, e, d, "反手", ptr(live))
	for _, id := range []string{"pattern:p", "daily:" + live + ":2026-11-20", "trade:trade"} {
		if !containsID(v, id) {
			t.Fatalf("missing source %s: %v", id, ids(v))
		}
	}
	if containsID(v, "trade:machine") {
		t.Fatal("indexed checklist-only trade")
	}
	if len(search(t, e, d, "幻觉标签", ptr(live)).Hits) != 0 {
		t.Fatal("AI draft leaked into retrieval")
	}
}
func TestHybridRRFAndInvalidVectors(t *testing.T) {
	d, e, _ := fixture(t)
	ctx := context.Background()
	a := addEntry(t, d, ptr(live), "反手纪律", "反手等待")
	b := addEntry(t, d, ptr(live), "突破", "另外的语义经验")
	s := addEntry(t, d, ptr("sim"), "模拟", "不可召回")
	set := func(id, model string, v []float32) {
		t.Helper()
		blob, err := EncodeEmbedding(v)
		if err != nil {
			t.Fatal(err)
		}
		exec(t, d, `UPDATE memory_entries SET embedding_model=?,embedding_dims=?,embedding_blob=? WHERE id=?`, model, len(v), blob, id)
	}
	set(a.ID, "v1", []float32{0, 1})
	set(b.ID, "v1", []float32{1, 0})
	set(s.ID, "v1", []float32{1, 0})
	e.embed = func(context.Context, []string) (string, [][]float32, error) { return "v1", [][]float32{{1, 0}}, nil }
	v := search(t, e, d, "反手", ptr(live))
	if v.RetrievalMode != "HYBRID_RRF" || len(v.Hits) != 2 || v.Hits[0].Entry.ID != a.ID || containsID(v, s.ID) {
		t.Fatalf("RRF: %+v", v)
	}
	// Lexical rank 1 + semantic rank 2 wins over vector-only rank 1.
	want := 1.0/61 + 1.0/62
	if got, _ := v.Hits[0].Score.Float64(); math.Abs(got-want) > 1e-12 {
		t.Fatalf("RRF score %g != %g", got, want)
	}
	e.embed = func(context.Context, []string) (string, [][]float32, error) { return "v2", [][]float32{{1, 0}}, nil }
	if v = search(t, e, d, "反手", ptr(live)); v.RetrievalMode != "FTS5_LEXICAL" || len(v.Hits) != 1 {
		t.Fatal(v)
	}
	e.embed = func(context.Context, []string) (string, [][]float32, error) { return "v1", [][]float32{{1, 0}}, nil }
	exec(t, d, `UPDATE memory_entries SET embedding_blob=x'0000000000000000' WHERE workbook_id=?`, live)
	if v = search(t, e, d, "反手", ptr(live)); v.RetrievalMode != "FTS5_LEXICAL" {
		t.Fatal(v)
	}
	if _, err := EncodeEmbedding([]float32{float32(math.NaN())}); err == nil {
		t.Fatal("accepted NaN")
	}
	bad := make([]byte, 4)
	binary.LittleEndian.PutUint32(bad, math.Float32bits(float32(math.Inf(1))))
	if _, ok := decodeEmbedding(bad, 1); ok {
		t.Fatal("accepted infinity")
	}
	if _, ok := decodeEmbedding([]byte{1}, 2); ok {
		t.Fatal("accepted short blob")
	}
	e.embed = func(context.Context, []string) (string, [][]float32, error) {
		return "", nil, errors.New("provider unavailable")
	}
	if _, err := e.Search(ctx, d, c.MemorySearchQuery{Q: ptr("反手")}); err == nil {
		t.Fatal("embed error hidden")
	}
}
func TestOptionalEmbeddingPersistenceAndStaleVectors(t *testing.T) {
	d, e, _ := fixture(t)
	ctx := context.Background()
	e.embed = func(_ context.Context, texts []string) (string, [][]float32, error) {
		vectors := make([][]float32, len(texts))
		for i := range vectors {
			vectors[i] = []float32{1, 2, 3}
		}
		return "local-vector-v1", vectors, nil
	}
	entry, err := e.CreateEntry(ctx, d, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "反手", ContentMD: "等待确认"})
	if err != nil || entry.EmbeddingDims != 3 || entry.EmbeddingModel != "local-vector-v1" {
		t.Fatal(entry, err)
	}
	var blob []byte
	if err = d.QueryRow(`SELECT embedding_blob FROM memory_entries WHERE id=?`, entry.ID).Scan(&blob); err != nil {
		t.Fatal(err)
	}
	if vector, ok := decodeEmbedding(blob, 3); !ok || !reflect.DeepEqual(vector, []float32{1, 2, 3}) {
		t.Fatalf("invalid stored vector: %v", vector)
	}
	if got := search(t, e, d, "反手", nil); got.RetrievalMode != "HYBRID_RRF" {
		t.Fatal(got)
	}
	status, err := e.Status(ctx, d)
	if err != nil || status.RetrievalMode != "HYBRID_RRF" || status.EmbeddingCount != 1 {
		t.Fatal(status, err)
	}
	// Out-of-band edits cannot reuse embeddings for old content.
	exec(t, d, `UPDATE memory_entries SET content_md='修订后内容' WHERE id=?`, entry.ID)
	if got := search(t, e, d, "反手", nil); got.RetrievalMode != "FTS5_LEXICAL" {
		t.Fatal(got)
	}
	e.embed = func(context.Context, []string) (string, [][]float32, error) {
		return "bad", [][]float32{{0, 0}}, nil
	}
	if _, err = e.CreateEntry(ctx, d, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "must not save", ContentMD: "invalid vector"}); err == nil {
		t.Fatal("invalid vector was accepted")
	}
	var count int
	if err = d.QueryRow(`SELECT count(*) FROM memory_entries`).Scan(&count); err != nil || count != 1 {
		t.Fatal("partial entry persisted", count, err)
	}
}

func TestNestedProvenanceNeverFeedsDraftsBack(t *testing.T) {
	d, e, _ := fixture(t)
	exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,executive_summary,scratchpad_md) VALUES(?,'2026-11-20','saved overview','scratchpadtoken')`, live)
	exec(t, d, `INSERT INTO daily_review_meta(workbook_id,trading_day,worked_items_json,reflection_prompts_json,ai_provenance_json) VALUES(?,'2026-11-20','[{"title":"confirmedtitle","detail":"hallucinationtoken"}]','[{"question":"reflectiontoken","evidence":"evidencetoken"}]','{"conclusion.worked_items.0.detail":{"origin":"ai","accepted":false},"scratchpad.markdown":{"origin":"ai","accepted":false},"conclusion.reflection_prompts":{"origin":"ai","accepted":false}}')`, live)
	for _, query := range []string{"hallucinationtoken", "scratchpadtoken", "reflectiontoken", "evidencetoken"} {
		if len(search(t, e, d, query, ptr(live)).Hits) != 0 {
			t.Fatalf("unconfirmed field %q entered retrieval", query)
		}
	}
	if len(search(t, e, d, "confirmedtitle", ptr(live)).Hits) != 1 {
		t.Fatal("confirmed sibling text was lost")
	}
}

func TestRerankerBoundaries(t *testing.T) {
	d, e, _ := fixture(t)
	for i := 0; i < 25; i++ {
		addEntry(t, d, ptr(live), fmt.Sprintf("反手 %02d", i), "反手")
	}
	original := search(t, e, d, "反手", ptr(live))
	e.rerank = func(_ context.Context, _ string, hits []c.MemorySearchHit) ([]c.MemorySearchHit, string, error) {
		if len(hits) != 20 {
			t.Fatalf("reranker size %d", len(hits))
		}
		hits[0].Entry.ContentMD = "forged"
		for i, j := 0, len(hits)-1; i < j; i, j = i+1, j-1 {
			hits[i], hits[j] = hits[j], hits[i]
		}
		return hits, "", nil
	}
	v := search(t, e, d, "反手", ptr(live))
	if !v.JevUsed || v.Hits[0].Entry.ID != original.Hits[19].Entry.ID || v.Hits[19].Entry.ContentMD == "forged" {
		t.Fatal(v)
	}
	e.rerank = func(context.Context, string, []c.MemorySearchHit) ([]c.MemorySearchHit, string, error) {
		return []c.MemorySearchHit{{Entry: c.MemoryEntry{ID: "foreign"}}}, "", nil
	}
	v = search(t, e, d, "反手", ptr(live))
	if v.JevUsed || v.JevDegradedReason == "" || !reflect.DeepEqual(ids(v), ids(original)) {
		t.Fatal(v)
	}
	e.rerank = func(context.Context, string, []c.MemorySearchHit) ([]c.MemorySearchHit, string, error) {
		return nil, "", errors.New("timeout")
	}
	v = search(t, e, d, "反手", ptr(live))
	if v.JevUsed || !strings.Contains(v.JevDegradedReason, "timeout") {
		t.Fatal(v)
	}
}
func TestConfirmedEpisodesAndImport(t *testing.T) {
	d, _, _ := fixture(t)
	ctx := context.Background()
	exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,lessons_json) VALUES(?,'2026-11-20','[{"title":"反手","action":"先等信号"},{"title":"AI臆造","action":"不可进入记忆"}]')`, live)
	exec(t, d, `INSERT INTO daily_review_meta(workbook_id,trading_day,revision,ai_provenance_json) VALUES(?,'2026-11-20',3,'{"conclusion.lessons[1]":{"origin":"ai","accepted":false}}')`, live)
	for i := 0; i < 2; i++ {
		if err := SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 1 || entries[0].SourceRevision != 3 || strings.Contains(entries[0].ContentMD, "AI臆造") {
		t.Fatalf("episode %+v %v", entries, err)
	}
	stableID := entries[0].ID
	exec(t, d, `UPDATE daily_reviews SET lessons_json='[{"title":"加仓","action":"修订"}]' WHERE workbook_id=?`, live)
	exec(t, d, `UPDATE daily_review_meta SET revision=4,ai_provenance_json='{}' WHERE workbook_id=?`, live)
	if err = SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
		t.Fatal(err)
	}
	entries, err = ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 1 || entries[0].ID != stableID || entries[0].SourceRevision != 4 {
		t.Fatal(entries, err)
	}
	exec(t, d, `UPDATE daily_review_meta SET ai_provenance_json='{"conclusion.lessons":{"origin":"ai","accepted":false}}' WHERE workbook_id=?`, live)
	if err = SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
		t.Fatal(err)
	}
	entries, err = ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 0 {
		t.Fatal("unconfirmed episode retained", entries, err)
	}
	in := c.MemoryImportMarkdownRequest{Title: "价格行为", Markdown: "# 趋势\n\n" + strings.Repeat("反手等待", 260) + "\n\n## 入场\n\n止损规则", WorkbookID: ptr(live)}
	result, err := ImportMarkdown(ctx, d, in)
	if err != nil || result.Imported != 3 {
		t.Fatalf("import %+v %v", result, err)
	}
	for _, entry := range result.Entries {
		if len([]rune(entry.ContentMD)) > 1000 || !strings.HasPrefix(entry.Title, "价格行为 / 趋势") {
			t.Fatal(entry)
		}
	}
	result, err = ImportMarkdown(ctx, d, in)
	if err != nil || result.Imported != 0 || result.Skipped != 3 {
		t.Fatal(result, err)
	}
	// Content hashes are idempotent within a workbook, never across isolation scopes.
	in.WorkbookID = ptr("sim")
	result, err = ImportMarkdown(ctx, d, in)
	if err != nil || result.Imported != 3 {
		t.Fatal(result, err)
	}
}
func addTrade(t *testing.T, d *sql.DB, id, wb, day, grade, plan, notes string) {
	t.Helper()
	exec(t, d, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,grade,plan_adherence,notes_md) VALUES(?,?,'MES',?,?,1,'LONG','5','-10',?,?,?)`, id, wb, day, day+"T15:00:00Z", grade, plan, notes)
}
func TestTwentyTradingDayWindow(t *testing.T) {
	d, _, _ := fixture(t)
	date := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	var days []string
	for len(days) < 26 {
		if date.Weekday() != time.Saturday && date.Weekday() != time.Sunday {
			days = append(days, date.Format(time.DateOnly))
		}
		date = date.AddDate(0, 0, 1)
	}
	for i, day := range days {
		addTrade(t, d, fmt.Sprintf("l%d", i), live, day, "F", "OFF_PLAN", "反手亏损")
		addTrade(t, d, fmt.Sprintf("s%d", i), "sim", day, "A", "ON_PLAN", "反手模拟")
		exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,executive_summary,lessons_json) VALUES(?,?,?,'[{"title":"反手纪律","action":"等待信号"}]')`, live, day, "总览 "+day)
	}
	exec(t, d, `UPDATE app_settings SET value_json='{"enabled":true,"threshold":"10"}' WHERE key='max_daily_loss'`)
	exec(t, d, `INSERT INTO pattern_cards(id,title,summary) VALUES('p','反手','等待信号')`)
	out, err := BuildDayHistoryContext(context.Background(), d, live, days[25], []string{"MES"}, "反手")
	if err != nil {
		t.Fatal(err)
	}
	if len(out.TradingDays) != 20 || out.TradingDays[0] != days[24] || out.TradingDays[19] != days[5] || len(out.RecentOverviews) != 5 || len(out.RecentLessons) != 14 || len(out.ExecutionTrend) != 20 || out.ExecutionGrades.F != 20 || out.ExecutionGrades.A != 0 || out.RedLineBreaches["max_daily_loss"] != 20 {
		t.Fatalf("window %+v", out)
	}
	if out.PlanAdherenceRate == nil || out.PlanAdherenceRate.String() != "0" || len(out.SimilarTrades) != 5 || len(out.BookNotes) != 1 {
		t.Fatalf("context %+v", out)
	}
	for _, h := range out.SimilarTrades {
		if h.Entry.TradingDay >= days[25] || h.Entry.WorkbookID == nil || *h.Entry.WorkbookID != live {
			t.Fatal("future/other workbook leak", h)
		}
	}
	global, err := BuildDayHistoryContext(context.Background(), d, "", days[25], nil, "")
	if err != nil || global.ExecutionGrades.F != 20 || global.ExecutionGrades.A != 0 {
		t.Fatal(global, err)
	}
	sim, err := BuildDayHistoryContext(context.Background(), d, "sim", days[25], nil, "")
	if err != nil || sim.ExecutionGrades.A != 20 || sim.ExecutionGrades.F != 0 {
		t.Fatal(sim, err)
	}
}
func TestMemoryHTTPAndConcurrentReads(t *testing.T) {
	d, _, root := fixture(t)
	mux := http.NewServeMux()
	engine, err := RegisterRoutes(mux, d, filepath.Join(root, "http"))
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1/memory"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s = %d: %s", method, path, w.Code, w.Body)
		}
		return w
	}
	created := call("POST", "/entries", `{"kind":"BOOK_NOTE","title":"中文纪律","content_md":"反手加仓","workbook_id":"wb_default_live"}`, 201)
	var entry c.MemoryEntry
	if err = json.Unmarshal(created.Body.Bytes(), &entry); err != nil {
		t.Fatal(err)
	}
	call("GET", "/entries?workbook_id=wb_default_live", "", 200)
	got := call("GET", "/search?q=反手&workbook_id=wb_default_live", "", 200)
	if !strings.Contains(got.Body.String(), entry.ID) {
		t.Fatal(got.Body)
	}
	call("POST", "/import-markdown", `{"title":"原书","markdown":"# 反手\n\n等待确认"}`, 200)
	call("POST", "/rebuild-index", "", 200)
	call("GET", "/status", "", 200)
	call("GET", "/search?q=反手&limit=-1", "", 400)
	call("GET", "/search?q=反手&date_to=2026-99-99", "", 400)
	call("GET", "/search?q=*&kind=BAD", "", 400)
	call("POST", "/entries", `{"kind":"EPISODE","title":"bad","content_md":"bad","workbook_id":"unknown"}`, 400)
	call("DELETE", "/entries/"+entry.ID, "", 204)
	call("DELETE", "/entries/"+entry.ID, "", 404)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := engine.Search(context.Background(), d, c.MemorySearchQuery{Q: ptr("反手")})
			if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
}

func TestSQLitePathURIWindowsDriveLetter(t *testing.T) {
	u := sqlitePathURI(`D:\a\Portfolio\state\.search-fts.db`, true)
	if got, want := u.String(), "file:///D:/a/Portfolio/state/.search-fts.db"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	q := u.Query()
	q.Set("mode", "ro")
	u.RawQuery = q.Encode()
	if got, want := u.String(), "file:///D:/a/Portfolio/state/.search-fts.db?mode=ro"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
