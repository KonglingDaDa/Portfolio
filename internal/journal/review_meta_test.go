package journal

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/intraday"
)

func TestDailyReviewMetaRoundTripConflictAndReferences(t *testing.T) {
	db, mux := setup(t)
	const day = "2026-11-25"
	addTrade(t, db, "mine", seed, day, "12:00:00", "-50", "-1", "1", "B", `[]`)
	addTrade(t, db, "foreign", seed, "2026-11-26", "12:00:00", "10", "1", "1", "A", `[]`)
	path := "/" + seed + "/days/" + day
	blank := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if blank.Revision != 1 || blank.AIProvenance == nil {
		t.Fatalf("blank metadata: %+v", blank)
	}
	body := `{"expected_revision":1,"conclusion":{"worked_items":[{"title":"Followed plan","detail":"Waited","trade_id":"mine"}],"didnt_items":[{"title":"Late","trade_id":"mine"}],"reflection_prompts":[{"question":"Why?","evidence":"Entry","trade_id":"mine"}]},"ai_provenance":{"conclusion":{"origin":"AI","run_id":"run1","accepted":true,"content_hash":"abc"}}}`
	out := request[c.DailyReview](t, mux, "PUT", path, body, 200)
	if out.Revision != 2 || len(out.Conclusion.WorkedItems) != 1 || out.Conclusion.WorkedItems[0].Detail != "Waited" || !reflect.DeepEqual(out.Conclusion.WhatWorked, c.List[string]{"Followed plan"}) || out.Conclusion.WhatDidnt[0] != "Late" || !out.AIProvenance["conclusion"].Accepted {
		t.Fatalf("round trip: %+v", out)
	}
	got := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if !reflect.DeepEqual(got.Conclusion, out.Conclusion) || !reflect.DeepEqual(got.AIProvenance, out.AIProvenance) {
		t.Fatalf("GET lost metadata: %+v", got)
	}
	conflict := request[c.ErrorResponse](t, mux, "PUT", path, body, 409)
	if conflict.Error.Code != c.CodeConflict {
		t.Fatal(conflict)
	}
	for _, field := range []string{"worked_items", "didnt_items", "reflection_prompts"} {
		request[c.ErrorResponse](t, mux, "PUT", path, `{"expected_revision":2,"conclusion":{"`+field+`":[{"trade_id":"foreign"}]}}`, 400)
	}
	after := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if after.Revision != 2 || after.Conclusion.WorkedItems[0].Title != "Followed plan" {
		t.Fatalf("invalid write was not atomic: %+v", after)
	}
	// A typed legacy client serializes the new lists as [], so empty structured
	// lists must still accept its populated string lists.
	legacy := request[c.DailyReview](t, mux, "PUT", path, `{"expected_revision":2,"conclusion":{"worked_items":[],"what_worked":["Legacy title"],"what_didnt":["Legacy problem"]}}`, 200)
	if legacy.Revision != 3 || legacy.Conclusion.WorkedItems[0].Title != "Legacy title" || legacy.Conclusion.DidntItems[0].Title != "Legacy problem" || !legacy.AIProvenance["conclusion"].Accepted {
		t.Fatalf("legacy bridge: %+v", legacy)
	}
	// A migrated row with no extension record is revision 1 and maps titles.
	exec(t, db, `DELETE FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, seed, day)
	migrated := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if migrated.Revision != 1 || migrated.Conclusion.WorkedItems[0].Title != "Legacy title" || migrated.AIProvenance == nil {
		t.Fatalf("migration: %+v", migrated)
	}
}

func TestJournalHooksRunAfterCommit(t *testing.T) {
	db, _ := setup(t)
	mux := http.NewServeMux()
	calls := 0
	RegisterRoutesWithOptions(mux, db, "", WithMacroProvider(func(day string) []c.MacroEvent { return []c.MacroEvent{{Date: day, Title: "CPI"}} }), WithOnReviewSaved(func(ctx context.Context, db *sql.DB, wb, day string) {
		calls++
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal("hook blocked by writer", err)
		}
		defer tx.Rollback()
		var revision int
		if err := tx.QueryRowContext(ctx, `SELECT revision FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, wb, day).Scan(&revision); err != nil || revision != 2 {
			t.Fatalf("hook ran before commit: %d %v", revision, err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE daily_reviews SET edge_note='hook committed' WHERE workbook_id=? AND trading_day=?`, wb, day); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}))
	path := "/" + seed + "/days/2026-11-25"
	out := request[c.DailyReview](t, mux, "PUT", path, `{"expected_revision":1}`, 200)
	if calls != 1 || len(out.MacroEvents) != 1 {
		t.Fatalf("hooks missing: %d %+v", calls, out)
	}
	request[c.ErrorResponse](t, mux, "PUT", path, `{"expected_revision":1}`, 409)
	got := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if calls != 1 || got.Overview.EdgeNote != "hook committed" {
		t.Fatalf("hook repeated or write missing: %d %+v", calls, got)
	}
}

func TestDailyReviewConcurrentWriters(t *testing.T) {
	_, mux := setup(t)
	start := make(chan struct{})
	codes := make(chan int, 2)
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			r := httptest.NewRequest("PUT", base+"/"+seed+"/days/2026-11-25", strings.NewReader(`{"expected_revision":1,"scratchpad":{"markdown":"saved"}}`))
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			codes <- w.Code
		}()
	}
	close(start)
	wg.Wait()
	close(codes)
	got := []int{}
	for code := range codes {
		got = append(got, code)
	}
	slices.Sort(got)
	if !reflect.DeepEqual(got, []int{200, 409}) {
		t.Fatalf("concurrent day revisions: %v", got)
	}
	final := request[c.DailyReview](t, mux, "GET", "/"+seed+"/days/2026-11-25", "", 200)
	if final.Revision != 2 || final.Scratchpad.Markdown != "saved" {
		t.Fatalf("concurrent state: %+v", final)
	}
}

func TestLatestAIRunAndEvidenceHash(t *testing.T) {
	db, mux := setup(t)
	const day = "2026-11-25"
	addTrade(t, db, "one", seed, day, "12:00:00", "10", "1", "1", "A", `[]`)
	addTrade(t, db, "two", seed, day, "13:00:00", "-5", "-0.5", "1", "B", `[]`)
	trades, err := ReadTrades(t.Context(), db, seed, day, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	rules, err := intraday.ReadRedLines(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	hash := DayEvidenceHash(seed, day, trades, rules)
	reverse := []c.TradeDetail{trades[1], trades[0]}
	intraday.AnnotateKeyTrades(reverse, &rules)
	if hash != DayEvidenceHash(seed, day, reverse, rules) {
		t.Fatal("hash depends on ordering/annotations")
	}
	exec(t, db, `INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,evidence_hash,output_json,created_at) VALUES ('old','DAY_DIAGNOSIS',?,?, 'model',?,'{}','2026-11-25T12:00:00Z'),('new','DAY_DIAGNOSIS',?,?,'model',?,'{}','2026-11-25T12:00:00.001Z'),('other','TRADE_DIAGNOSIS',?,?,'model',?,'{}','2026-11-25T14:00:00Z')`, seed, day, hash, seed, day, hash, seed, day, hash)
	path := "/" + seed + "/days/" + day
	got := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if got.LatestAIRun == nil || got.LatestAIRun.ID != "new" || got.LatestAIRun.Stale || got.LatestAIRun.Output == nil {
		t.Fatalf("latest run: %+v", got.LatestAIRun)
	}
	exec(t, db, `INSERT INTO trade_review_meta(trade_id,revision) VALUES('one',2)`)
	got = request[c.DailyReview](t, mux, "GET", path, "", 200)
	if !got.LatestAIRun.Stale || got.Trades[0].Revision != 2 {
		t.Fatal("revision did not invalidate diagnosis")
	}
	exec(t, db, `UPDATE trade_review_meta SET lesson_summary_md='lesson',signal_bar_quality='strong',entry_order_type='STOP',open_type='GAP',ref_aligned=-1 WHERE trade_id='one'`)
	history := request[c.HistoryResult](t, mux, "GET", "/"+seed+"/trades?trade_id=one", "", 200)
	if len(history.Trades) != 1 || history.Trades[0].LessonSummaryMD != "lesson" || history.Trades[0].RefAligned != -1 || !history.Trades[0].IsKeyTrade {
		t.Fatalf("journal history missing metadata: %+v", history)
	}
	changed := rules
	changed.MaxSingleLoss.Enabled = !rules.MaxSingleLoss.Enabled
	if hash == DayEvidenceHash(seed, day, trades, changed) {
		t.Fatal("rules omitted from evidence")
	}
	for _, change := range []func(*c.TradeDetail){
		func(t *c.TradeDetail) { t.NetPnL = money(decimal.NewFromInt(99)) },
		func(t *c.TradeDetail) { t.RealizedR = moneyPtr(decimal.NewFromInt(2)) },
		func(t *c.TradeDetail) { t.SetupTags = c.List[string]{"new"} },
	} {
		copy := append([]c.TradeDetail(nil), trades...)
		change(&copy[0])
		if hash == DayEvidenceHash(seed, day, copy, rules) {
			t.Fatal("trade evidence omitted")
		}
	}
}

func TestDeepestNetLossChronologyAndPartialCloses(t *testing.T) {
	stamp := func(s string) time.Time {
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	a := c.TradeDetail{Trade: c.Trade{ID: "a", OpenedAt: stamp("2026-11-25T12:00:00Z"), NetPnL: money(decimal.NewFromInt(100))}}
	b := c.TradeDetail{Trade: c.Trade{ID: "b", OpenedAt: stamp("2026-11-25T13:00:00Z"), NetPnL: money(decimal.RequireFromString("-192.50"))}}
	closeA := stamp("2026-11-25T14:00:00Z")
	closeB := stamp("2026-11-25T13:30:00Z")
	a.ClosedAt = &closeA
	b.ClosedAt = &closeB
	got := Performance([]c.TradeDetail{a, b})
	if got.DeepestNetLoss.StringFixed(2) != "-192.50" {
		t.Fatal(got.DeepestNetLoss)
	}
	partial := c.TradeDetail{Trade: c.Trade{ID: "partial", Direction: c.DirectionLong, MultiplierSnapshot: money(decimal.NewFromInt(5)), NetPnL: money(decimal.NewFromInt(50))}}
	for i, leg := range []struct {
		action     c.ExecutionAction
		qty, price string
	}{{c.ExecutionActionBuy, "2", "100"}, {c.ExecutionActionSell, "1", "80"}, {c.ExecutionActionSell, "1", "130"}} {
		partial.Executions = append(partial.Executions, c.TradeExecution{ExecutedAt: closeA.Add(time.Duration(i) * time.Minute), Action: leg.action, Qty: money(decimal.RequireFromString(leg.qty)), Price: money(decimal.RequireFromString(leg.price)), SortOrder: i})
	}
	result := Performance([]c.TradeDetail{partial})
	if result.DeepestNetLoss.StringFixed(2) != "-100.00" || result.NetPnL.String() != "50" {
		t.Fatalf("partial trough: %+v", result)
	}
	if Performance([]c.TradeDetail{a}).DeepestNetLoss.StringFixed(2) != "0.00" || Performance(nil).DeepestNetLoss.StringFixed(2) != "0.00" {
		t.Fatal("nonnegative curve must have zero low")
	}
	// Exact decimal payload, not a binary floating approximation.
	raw, err := json.Marshal(result)
	if err != nil || !strings.Contains(string(raw), `"deepest_net_loss":"-100"`) {
		t.Fatalf("decimal wire: %s %v", raw, err)
	}
}
