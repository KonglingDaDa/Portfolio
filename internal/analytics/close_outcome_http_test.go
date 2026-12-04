package analytics_test

import (
	"fmt"
	"net/http"
	"slices"
	"testing"

	c "portfolio/internal/contracts"
)

func TestCloseOutcomeCanonicalMetricsAcrossHTTP(t *testing.T) {
	s, _ := openAnalytics(t)
	for i, row := range []struct {
		outcome c.CloseOutcome
		net, r  string
	}{{c.CloseOutcomeStopLoss, "-100", "-1"}, {c.CloseOutcomeBreakeven, "-3.40", "-0.034"}, {c.CloseOutcomeTrailProfit, "200", "2"}} {
		in := quick(book, "MES", "LONG", fmt.Sprintf("2026-11-25T14:%02d:00Z", 30+i), row.net, row.r, "A", "SWING")
		in["close_outcome"] = row.outcome
		post(t, s, in)
	}
	for _, unit := range []string{string(c.UnitUSD), string(c.UnitR)} {
		k := get[c.Overview](t, s, "/overview?unit="+unit).KPIs
		if k.Wins != 1 || k.Losses != 1 || k.BreakEven != 1 {
			t.Fatalf("%s counts: %+v", unit, k)
		}
		verifyDecimal(t, "win rate", k.WinRate, "50")
		verifyDecimal(t, "daily win rate", k.DailyWinRate, "100")
		if unit == string(c.UnitUSD) {
			verifyDecimal(t, "net", &k.NetPnL, "96.6")
			verifyDecimal(t, "expectancy", k.Expectancy, "32.2")
			verifyDecimal(t, "win", k.AvgWin, "200")
			verifyDecimal(t, "loss", k.AvgLoss, "-100")
		} else {
			verifyDecimal(t, "net R", &k.NetPnL, "0.966")
			verifyDecimal(t, "expectancy R", k.Expectancy, "0.322")
		}
		verifyDecimal(t, "PF", k.ProfitFactor, "1.934235976789168278529981")
		verifyDecimal(t, "payoff", k.PayoffRatio, "2")
	}
	b := get[c.DimensionBreakdown](t, s, "/breakdown?dimension=CLOSE_OUTCOME")
	keys := []string{}
	for _, bucket := range b.Buckets {
		keys = append(keys, bucket.Key)
	}
	if !slices.Equal(keys, []string{"TRAIL_PROFIT", "BREAKEVEN", "STOP_LOSS"}) || b.Streaks.MaxLossStreak != 1 || b.Streaks.CurrentStreak != 1 {
		t.Fatalf("breakdown: %+v", b)
	}
	bars := get[[]c.Last100RBar](t, s, "/last-r")
	if len(bars) != 3 || bars[1].CloseOutcome != c.CloseOutcomeBreakeven {
		t.Fatalf("last R outcomes: %+v", bars)
	}
	verifyDecimal(t, "flat keeps prior win rate", bars[1].RollingWinRate, "0")
	verifyDecimal(t, "rolling win rate", bars[2].RollingWinRate, "50")
	// Journal and both History routes consume the same persisted outcome labels.
	history := api[c.HistoryResult](t, s, http.MethodGet, "/journal/workbooks/"+book+"/trades", nil, 200)
	if history.Summary == nil {
		t.Fatal("journal history omitted metrics")
	}
	verifyDecimal(t, "journal net", &history.Summary.NetPnL, "96.6")
	verifyDecimal(t, "journal win rate", history.Summary.WinRate, "50")
	// Fill the remaining buckets and a truly open position. Every drill bucket must
	// reconcile across both public history endpoints, without counting OPEN as UNSET.
	for i, outcome := range []c.CloseOutcome{c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailLoss, c.CloseOutcomeUnset} {
		in := quick(book, "MES", "LONG", fmt.Sprintf("2026-11-25T14:%02d:00Z", 40+i), "0.1", "0.001", "A", "SWING")
		in["close_outcome"] = outcome
		post(t, s, in)
	}
	post(t, s, map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "execution_legs": []map[string]string{{"executed_at": "2026-11-25T15:00:00Z", "action": "BUY", "qty": "1", "price": "7000"}}})
	b = get[c.DimensionBreakdown](t, s, "/breakdown?dimension=CLOSE_OUTCOME")
	keys = nil
	for _, bucket := range b.Buckets {
		keys = append(keys, bucket.Key)
		label := bucket.Key
		if label == "UNSET" {
			label = "__UNSET__"
		}
		for _, path := range []string{"/intraday/trades", "/journal/workbooks/" + book + "/trades"} {
			h := api[c.HistoryResult](t, s, http.MethodGet, path+"?close_outcome="+label, nil, 200)
			if h.Total != bucket.TradeCount || h.Total != 1 || h.Trades[0].ClosedAt == nil {
				t.Fatalf("bucket/drill mismatch %s %s: %+v", path, label, h)
			}
		}
	}
	if !slices.Equal(keys, []string{"TAKE_PROFIT", "TRAIL_PROFIT", "BREAKEVEN", "TRAIL_LOSS", "STOP_LOSS", "UNSET"}) {
		t.Fatalf("bucket ordering: %v", keys)
	}
	m := get[c.CrossMatrix2D](t, s, "/cross-matrix?x=CLOSE_OUTCOME&y=CLOSE_OUTCOME")
	if !slices.Equal(m.XLabels, keys) || !slices.Equal(m.YLabels, keys) || len(m.Cells) != 6 {
		t.Fatalf("matrix axes: %+v", m)
	}
	for _, cell := range m.Cells {
		if cell.X != cell.Y || cell.TradeCount != 1 {
			t.Fatalf("matrix duplicated sample: %+v", cell)
		}
	}
	for _, path := range []string{"/intraday/trades", "/journal/workbooks/" + book + "/trades"} {
		api[c.ErrorResponse](t, s, http.MethodGet, path+"?close_outcome=UNKNOWN", nil, 400)
	}
}
