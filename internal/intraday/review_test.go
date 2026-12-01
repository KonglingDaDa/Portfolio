package intraday_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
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

func TestReviewPatchPreservesLedgerGalleryAndChecklist(t *testing.T) {
	s, db := harness(t)
	seedTradeAttachment(t, db, "chart", strings.Repeat("a", 64))
	const checklist = "<!-- entry-checklist -->\n- [x] Stop chosen\n- [x] Risk checked"
	in := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "notes_md": "Original\n\n" + checklist, "lesson_summary_md": "Initial lesson", "ref_aligned": 1,
		"attachments": []map[string]string{{"attachment_id": "chart", "category": "ENTRY", "caption": "Entry"}},
		"execution_legs": []map[string]string{
			{"executed_at": "2026-11-25T12:00:00Z", "action": "BUY", "qty": "2", "price": "100", "fee": "1"},
			{"executed_at": "2026-11-25T12:10:00Z", "action": "SELL", "qty": "2", "price": "105", "fee": "1"},
		}}
	before := trade(t, s, in)
	if before.Revision != 1 || before.LessonSummaryMD != "Initial lesson" || before.RefAligned != 1 {
		t.Fatalf("creation metadata: %+v", before)
	}
	path := "/trades/" + before.ID
	// Triggers reject even a same-value touch. This guards the physical boundary,
	// including accidental execution-ID regeneration or attachment replacement.
	for _, table := range []string{"trade_executions", "trade_attachments"} {
		for _, op := range []string{"INSERT", "UPDATE", "DELETE"} {
			if _, err := db.Exec(`CREATE TRIGGER guard_` + table + `_` + op + ` BEFORE ` + op + ` ON ` + table + ` BEGIN SELECT RAISE(ABORT,'review touched ledger children'); END`); err != nil {
				t.Fatal(err)
			}
		}
	}
	updated := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 1, "notes_md": "Reviewed", "lesson_summary_md": "Wait for confirmation", "grade": "B", "trade_style": "SCALP", "ref_aligned": -1, "setup_tags": []string{"Reversal"}, "signal_bar_quality": "strong", "entry_order_type": "STOP", "open_type": "GAP"}, 200)
	if updated.Revision != 2 || updated.NotesMD != "Reviewed\n\n"+checklist || updated.LessonSummaryMD != "Wait for confirmation" || updated.RefAligned != -1 || updated.SignalBarQuality != "strong" {
		t.Fatalf("patch metadata: %+v", updated)
	}
	if !reflect.DeepEqual(updated.Executions, before.Executions) || !reflect.DeepEqual(updated.Attachments, before.Attachments) || updated.NetPnL.String() != before.NetPnL.String() || updated.TotalFees.String() != before.TotalFees.String() || updated.InitialRisk1R != nil {
		t.Fatalf("patch changed ledger: %+v", updated)
	}
	duplicate := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 2, "notes_md": updated.NotesMD}, 200)
	if duplicate.Revision != 3 || strings.Count(duplicate.NotesMD, "<!-- entry-checklist -->") != 1 {
		t.Fatal("checklist duplicated")
	}
	cleared := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 3, "notes_md": "", "lesson_summary_md": "", "setup_tags": []string{}}, 200)
	if cleared.Revision != 4 || cleared.NotesMD != checklist || cleared.LessonSummaryMD != "" || len(cleared.SetupTags) != 0 {
		t.Fatalf("clear semantics: %+v", cleared)
	}
	conflict := request[c.ErrorResponse](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 1, "grade": "F"}, 409)
	if conflict.Error.Code != c.CodeConflict || conflict.Error.Message != "Trade was modified in another session; reload and retry" {
		t.Fatal(conflict)
	}
	for _, bad := range []map[string]any{{"ref_aligned": 2}, {"grade": "Z"}, {"trade_style": "INVALID"}, {"plan_adherence": "INVALID"}, {"notes_md": strings.Repeat("x", 100001)}, {"expected_revision": 0}, {"execution_legs": []any{}}, {"attachments": []any{}}, {"net_pnl": "999"}} {
		request[c.ErrorResponse](t, s, "PATCH", path+"/review", bad, 400)
	}
	stored := request[c.TradeDetail](t, s, "GET", path, nil, 200)
	if stored.Revision != 4 || stored.Grade != c.GradeB {
		t.Fatalf("failed patch mutated record: %+v", stored)
	}
	history := request[c.HistoryResult](t, s, "GET", "/trades?trade_id="+before.ID, nil, 200)
	if history.Trades[0].Revision != 4 || history.Trades[0].RefAligned != -1 {
		t.Fatal("history missing review metadata")
	}
	request[c.ErrorResponse](t, s, "PATCH", "/trades/missing/review", map[string]any{}, 404)
}

func TestTradePutRevisionAndLegacyMeta(t *testing.T) {
	s, db := harness(t)
	in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-11-25T12:00:00Z", "direction": "LONG", "net_pnl": "10", "lesson_summary_md": "keep", "signal_bar_quality": "strong", "entry_order_type": "LIMIT", "open_type": "RANGE", "ref_aligned": 1}
	before := trade(t, s, in)
	path := "/trades/" + before.ID
	for _, key := range []string{"lesson_summary_md", "signal_bar_quality", "entry_order_type", "open_type", "ref_aligned"} {
		delete(in, key)
	}
	in["expected_revision"] = 1
	saved := request[c.TradeSaveResult](t, s, "PUT", path, in, 200).Trades[0]
	if saved.Revision != 2 || saved.LessonSummaryMD != "keep" || saved.RefAligned != 1 || saved.OpenType != "RANGE" {
		t.Fatalf("PUT lost optional metadata: %+v", saved)
	}
	request[c.ErrorResponse](t, s, "PUT", path, in, 409)
	delete(in, "expected_revision")
	saved = request[c.TradeSaveResult](t, s, "PUT", path, in, 200).Trades[0]
	if saved.Revision != 3 {
		t.Fatal("legacy PUT did not increment revision")
	}
	if _, err := db.Exec(`DELETE FROM trade_review_meta WHERE trade_id=?`, before.ID); err != nil {
		t.Fatal(err)
	}
	legacy := request[c.TradeDetail](t, s, "GET", path, nil, 200)
	if legacy.Revision != 1 || legacy.LessonSummaryMD != "" {
		t.Fatalf("legacy read: %+v", legacy)
	}
	patched := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 1, "lesson_summary_md": "new"}, 200)
	if patched.Revision != 2 {
		t.Fatal("legacy PATCH did not initialize at current+1")
	}
}

func TestReviewConcurrentWritersAndCommittedHook(t *testing.T) {
	s, db := harness(t)
	created := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-11-25T12:00:00Z", "direction": "LONG", "net_pnl": "10"})
	mux := http.NewServeMux()
	var calls int
	intraday.RegisterRoutesWithOptions(mux, db, "", intraday.WithOnReviewSaved(func(ctx context.Context, db *sql.DB, wb, day string) {
		calls++
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Error("hook could not acquire write transaction", err)
			return
		}
		defer tx.Rollback()
		var revision int
		if err := tx.QueryRowContext(ctx, `SELECT revision FROM trade_review_meta WHERE trade_id=?`, created.ID).Scan(&revision); err != nil || revision != 2 {
			t.Errorf("hook saw uncommitted revision: %d %v", revision, err)
		}
		if err := tx.Commit(); err != nil {
			t.Error(err)
		}
	}))
	hooked := httptest.NewServer(mux)
	defer hooked.Close()
	start := make(chan struct{})
	codes := make(chan int, 2)
	failures := make(chan error, 2)
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			req, err := http.NewRequest("PATCH", hooked.URL+prefix+"/trades/"+created.ID+"/review", strings.NewReader(`{"expected_revision":1,"grade":"A"}`))
			if err != nil {
				failures <- err
				return
			}
			req.Header.Set("Content-Type", "application/json")
			res, err := hooked.Client().Do(req)
			if err != nil {
				failures <- err
				return
			}
			defer res.Body.Close()
			_, _ = io.Copy(io.Discard, res.Body)
			codes <- res.StatusCode
		}()
	}
	close(start)
	wg.Wait()
	close(codes)
	close(failures)
	for err := range failures {
		t.Fatal(err)
	}
	got := []int{}
	for code := range codes {
		got = append(got, code)
	}
	slices.Sort(got)
	if !reflect.DeepEqual(got, []int{200, 409}) || calls != 1 {
		t.Fatalf("concurrent result: %v hooks=%d", got, calls)
	}
}

func TestKeyTradesDeterministicEvidence(t *testing.T) {
	dec := func(s string) c.Decimal { return c.Decimal{Decimal: decimal.RequireFromString(s)} }
	start := time.Date(2026, 11, 25, 12, 0, 0, 0, time.UTC)
	closeAt := start.Add(time.Minute)
	makeTrade := func(id, pnl string, at time.Time) c.TradeDetail {
		return c.TradeDetail{Trade: c.Trade{ID: id, WorkbookID: book, TradingDay: "2026-11-25", OpenedAt: at, Direction: c.DirectionLong, NetPnL: dec(pnl)}}
	}
	loss := makeTrade("loss", "-100", start)
	loss.ClosedAt = &closeAt
	fast := makeTrade("fast", "50", closeAt.Add(59*time.Second))
	trades := []c.TradeDetail{fast, loss, makeTrade("tie", "50", start.Add(10*time.Minute)), makeTrade("flat", "0", start.Add(20*time.Minute))}
	rules := c.RedLines{MaxSingleLoss: c.RedLineRule{Enabled: true, Threshold: dec("100")}}
	intraday.AnnotateKeyTrades(trades, &rules)
	if !slices.Contains(trades[0].KeyTradeReasons, "止损后秒反手 (<60s>)") || !slices.Contains(trades[0].KeyTradeReasons, "单笔最大盈利") || !slices.Contains(trades[1].KeyTradeReasons, "触发风控红线") || !slices.Contains(trades[2].KeyTradeReasons, "单笔最大盈利") || trades[3].IsKeyTrade || trades[3].KeyTradeReasons == nil {
		t.Fatalf("reasons: %+v", trades)
	}
	first, _ := json.Marshal(trades)
	intraday.AnnotateKeyTrades(trades, &rules)
	second, _ := json.Marshal(trades)
	if !bytes.Equal(first, second) {
		t.Fatal("annotation not idempotent")
	}
	for _, gap := range []time.Duration{-time.Second, time.Minute} {
		next := fast
		next.OpenedAt = closeAt.Add(gap)
		pair := []c.TradeDetail{loss, next}
		intraday.AnnotateKeyTrades(pair, nil)
		if slices.Contains(pair[1].KeyTradeReasons, "止损后秒反手 (<60s>)") {
			t.Fatalf("invalid gap qualified: %s", gap)
		}
	}
	for _, tc := range []struct {
		name      string
		direction c.Direction
		actions   []c.ExecutionAction
		prices    []string
		qty       []string
		reason    string
	}{
		{"long loss", c.DirectionLong, []c.ExecutionAction{c.ExecutionActionBuy, c.ExecutionActionBuy}, []string{"100", "99"}, []string{"1", "1"}, "逆价亏损加仓"},
		{"short loss", c.DirectionShort, []c.ExecutionAction{c.ExecutionActionSell, c.ExecutionActionSell}, []string{"100", "101"}, []string{"1", "1"}, "逆价亏损加仓"},
		{"favorable", c.DirectionLong, []c.ExecutionAction{c.ExecutionActionBuy, c.ExecutionActionBuy}, []string{"100", "101"}, []string{"1", "1"}, "分批加仓"},
		// After partial exit, remaining average is 110. Comparing with the last
		// fill (120), or dividing historical cost by remaining qty, is incorrect.
		{"remaining average", c.DirectionLong, []c.ExecutionAction{c.ExecutionActionBuy, c.ExecutionActionBuy, c.ExecutionActionSell, c.ExecutionActionBuy}, []string{"100", "120", "130", "115"}, []string{"1", "1", "1", "1"}, "分批加仓"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := makeTrade("legs", "0", start)
			tr.Direction = tc.direction
			for i, action := range tc.actions {
				tr.Executions = append(tr.Executions, c.TradeExecution{Action: action, Price: dec(tc.prices[i]), Qty: dec(tc.qty[i]), ExecutedAt: start.Add(time.Duration(i) * time.Minute), SortOrder: i})
			}
			slices.Reverse(tr.Executions)
			pair := []c.TradeDetail{tr}
			intraday.AnnotateKeyTrades(pair, nil)
			if !slices.Contains(pair[0].KeyTradeReasons, tc.reason) {
				t.Fatalf("wrong averaging: %v", pair[0].KeyTradeReasons)
			}
		})
	}
}

func TestHistoryKeyTradesUseWholeDayBeforeFiltering(t *testing.T) {
	s, _ := harness(t)
	var first c.TradeDetail
	for i, pnl := range []string{"10", "100"} {
		tr := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": time.Date(2026, 11, 25, 12, i, 0, 0, time.UTC).Format(time.RFC3339), "direction": "LONG", "net_pnl": pnl})
		if i == 0 {
			first = tr
		}
	}
	out := request[c.HistoryResult](t, s, "GET", "/trades?trade_id="+first.ID+"&limit=1", nil, 200)
	if out.Trades[0].IsKeyTrade {
		t.Fatalf("filtered smaller winner incorrectly became day's best: %+v", out.Trades[0])
	}
}
