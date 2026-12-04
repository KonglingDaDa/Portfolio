package intraday_test

import (
	"fmt"
	"testing"

	c "portfolio/internal/contracts"
)

func closeOutcomeInput(outcome c.CloseOutcome) map[string]any {
	return map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-11-25T14:30:00Z", "direction": "LONG", "net_pnl": "-3.40", "close_outcome": outcome}
}

func TestCloseOutcomePersistenceValidationAndReopen(t *testing.T) {
	s, db := harness(t)
	for _, outcome := range []c.CloseOutcome{c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit, c.CloseOutcomeBreakeven, c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss} {
		t.Run(string(outcome), func(t *testing.T) {
			in := closeOutcomeInput(outcome)
			saved := trade(t, s, in)
			path := "/trades/" + saved.ID
			got := request[c.TradeDetail](t, s, "GET", path, nil, 200)
			if got.CloseOutcome != outcome || got.Revision != 1 {
				t.Fatalf("read outcome/revision: %+v", got)
			}
			delete(in, "close_outcome")
			saved = request[c.TradeSaveResult](t, s, "PUT", path, in, 200).Trades[0]
			if saved.CloseOutcome != outcome || saved.Revision != 2 {
				t.Fatalf("legacy PUT lost outcome: %+v", saved)
			}
			cleared := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 2, "close_outcome": ""}, 200)
			if cleared.CloseOutcome != "" || cleared.Revision != 3 {
				t.Fatalf("clear: %+v", cleared)
			}
			var n int
			if err := db.QueryRow(`SELECT count(*) FROM trade_close_outcomes WHERE trade_id=?`, saved.ID).Scan(&n); err != nil || n != 0 {
				t.Fatalf("clear must delete row: %d %v", n, err)
			}
			patched := request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 3, "close_outcome": outcome}, 200)
			if patched.CloseOutcome != outcome || patched.Revision != 4 {
				t.Fatalf("patch: %+v", patched)
			}
			request[c.ErrorResponse](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 3, "close_outcome": ""}, 409)
			request[c.ErrorResponse](t, s, "PATCH", path+"/review", map[string]any{"close_outcome": "UNKNOWN"}, 400)
			request[c.ErrorResponse](t, s, "PUT", path, closeOutcomeInput("UNKNOWN"), 400)
			reopened := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "execution_legs": []map[string]string{{"executed_at": "2026-11-25T14:30:00Z", "action": "BUY", "qty": "1", "price": "7000", "fee": "1.70"}}}
			reopened["close_outcome"] = outcome
			request[c.ErrorResponse](t, s, "PUT", path, reopened, 400)
			delete(reopened, "close_outcome")
			open := request[c.TradeSaveResult](t, s, "PUT", path, reopened, 200).Trades[0]
			if open.ClosedAt != nil || open.CloseOutcome != "" || open.Revision != 5 {
				t.Fatalf("reopen must clear label: %+v", open)
			}
			if err := db.QueryRow(`SELECT count(*) FROM trade_close_outcomes WHERE trade_id=?`, saved.ID).Scan(&n); err != nil || n != 0 {
				t.Fatalf("reopen must delete row: %d %v", n, err)
			}
			request[c.ErrorResponse](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 5, "close_outcome": outcome}, 400)
			cleared = request[c.TradeDetail](t, s, "PATCH", path+"/review", map[string]any{"expected_revision": 5, "close_outcome": ""}, 200)
			if cleared.Revision != 6 || cleared.CloseOutcome != "" {
				t.Fatalf("empty outcome on open: %+v", cleared)
			}
		})
	}
	request[c.ErrorResponse](t, s, "POST", "/trades", closeOutcomeInput("UNKNOWN"), 400)
}

func TestCloseOutcomeHistoryClassificationAndAtomicOpenTail(t *testing.T) {
	s, db := harness(t)
	for i, row := range []struct {
		outcome c.CloseOutcome
		net     string
	}{{c.CloseOutcomeStopLoss, "-100"}, {c.CloseOutcomeBreakeven, "-3.40"}, {c.CloseOutcomeTrailProfit, "200"}, {c.CloseOutcomeUnset, "0"}} {
		in := closeOutcomeInput(row.outcome)
		in["net_pnl"] = row.net
		in["opened_at"] = fmt.Sprintf("2026-11-25T14:%02d:00Z", 30+i)
		trade(t, s, in)
	}
	openInput := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "execution_legs": []map[string]string{{"executed_at": "2026-11-25T15:00:00Z", "action": "BUY", "qty": "1", "price": "7000", "fee": "1.70"}}}
	open := trade(t, s, openInput)
	openInput["close_outcome"] = c.CloseOutcomeTakeProfit
	request[c.ErrorResponse](t, s, "POST", "/trades", openInput, 400)
	// A request producing one closed trade and an open tail must roll back entirely.
	openInput["execution_legs"] = []map[string]string{{"executed_at": "2026-11-25T16:00:00Z", "action": "BUY", "qty": "1", "price": "7000"}, {"executed_at": "2026-11-25T16:05:00Z", "action": "SELL", "qty": "2", "price": "7010"}}
	request[c.ErrorResponse](t, s, "POST", "/trades", openInput, 400)
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM trades`).Scan(&n); err != nil || n != 5 {
		t.Fatalf("rejected request leaked writes: %d %v", n, err)
	}
	for _, query := range []string{"", "&sort=NET_PNL_DESC", "&session=OPEN"} {
		all := request[c.HistoryResult](t, s, "GET", "/trades?limit=1"+query, nil, 200)
		sum := all.HistorySummary
		if all.Total != 5 || len(all.Trades) != 1 || sum.Wins != 1 || sum.Losses != 1 || sum.BreakEven != 2 || sum.NetPnL.String() != "96.6" {
			t.Fatalf("summary %q: %+v", query, all)
		}
		unset := request[c.HistoryResult](t, s, "GET", "/trades?close_outcome=__UNSET__"+query, nil, 200)
		if unset.Total != 1 || unset.Trades[0].ClosedAt == nil || unset.Trades[0].ID == open.ID {
			t.Fatalf("unset included open: %+v", unset)
		}
		flat := request[c.HistoryResult](t, s, "GET", "/trades?close_outcome=BREAKEVEN"+query, nil, 200)
		if flat.Total != 1 || flat.HistorySummary.BreakEven != 1 || flat.HistorySummary.NetPnL.String() != "-3.4" {
			t.Fatalf("flat query: %+v", flat)
		}
	}
	request[c.ErrorResponse](t, s, "GET", "/trades?close_outcome=INVALID", nil, 400)
}
