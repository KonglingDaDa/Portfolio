package server

import (
	"context"
	"database/sql"
	"reflect"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/memory"
)

func historyQueryLedger(t *testing.T) *sql.DB {
	t.Helper()
	database, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	return database
}

func TestDayHistoryQueryScopeAndDeduplication(t *testing.T) {
	database := historyQueryLedger(t)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := database.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO workbooks(id,name,kind) VALUES('other','Other','SIM')`)
	const insert = `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,setup_tags_json,mistake_tags_json,notes_md) VALUES(?,?,'GC',?,'2026-06-01T14:00:00Z',1,'LONG','100','0',?,?,?)`
	exec(insert, "a", "wb_default_live", "2026-06-01", `["回踩","回踩"]`, `["冲动"]`, "破结构止损")
	exec(insert, "b", "wb_default_live", "2026-06-01", `["回踩"]`, `["冲动"]`, "破结构止损")
	exec(insert, "c", "other", "2026-06-01", `["other-scope"]`, `[]`, "must-not-leak")
	exec(insert, "d", "wb_default_live", "2026-06-02", `[]`, `[]`, "future-must-not-leak")
	exec(`INSERT INTO daily_reviews(workbook_id,trading_day,scratchpad_md) VALUES('wb_default_live','2026-06-01','核对执行依据'),('other','2026-06-01','other-review')`)
	req := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
	symbols, hint, err := dayHistoryQuery(context.Background(), database, req)
	if err != nil || !reflect.DeepEqual(symbols, []string{"GC"}) || hint != "GC 回踩 冲动 破结构止损 核对执行依据" {
		t.Fatal(symbols, hint, err)
	}
	req.TradingDay = "2026-06-03"
	symbols, hint, err = dayHistoryQuery(context.Background(), database, req)
	if err != nil || len(symbols) != 0 || hint != "" {
		t.Fatal("empty day", symbols, hint, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err = dayHistoryQuery(ctx, database, req); err == nil {
		t.Fatal("cancel ignored")
	}
}

func TestAIHistoryBundleRetrievesUserNotesAndCountsOnlyHits(t *testing.T) {
	database := historyQueryLedger(t)
	ctx := context.Background()
	if _, err := database.Exec(`INSERT INTO daily_reviews(workbook_id,trading_day,scratchpad_md) VALUES('wb_default_live','2026-06-01','executionreview')`); err != nil {
		t.Fatal(err)
	}
	entry, err := memory.CreateEntry(ctx, database, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "executionreview", ContentMD: "executionreview user-authored review guidance"})
	if err != nil {
		t.Fatal(err)
	}
	engine, err := memory.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	if err = engine.RebuildIndex(ctx, database); err != nil {
		t.Fatal(err)
	}
	bundle, err := buildAIHistoryBundle(ctx, database, engine, c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"})
	if err != nil {
		t.Fatal(err)
	}
	history := bundle.Payload.(memory.DayHistoryContext)
	if len(history.BookNotes) != 1 || history.BookNotes[0].Entry.ID != entry.ID || bundle.MemoryHitCount != len(history.BookNotes)+len(history.SimilarTrades) {
		t.Fatal("scratchpad retrieval or hit count", bundle)
	}
	for key := range bundle.CoachContext.(map[string]any) {
		if strings.Contains(key, "strategy") {
			t.Fatal("strategy routing remains", key)
		}
	}
}
