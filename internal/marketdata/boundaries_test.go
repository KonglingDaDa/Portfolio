package marketdata

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestQueryLimitsPriorityAndMarketSegments(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	ts := int64(1780322400)
	bars := make([]c.KlineBar, 5100)
	for n := range bars {
		bars[n] = bar(ts+int64(n)*60, "100", "110", "90", "105")
	}
	if _, err := e.store(ctx, "MES", "1m", bars, c.KlineSourceCSV, true); err != nil {
		t.Fatal(err)
	}
	latest, err := e.Query(ctx, c.KlineQuery{Symbol: "MES", Interval: "1m"})
	if err != nil || len(latest.Bars) != 300 || latest.Bars[0].OpenTime != ts+4800*60 {
		t.Fatalf("latest count=%d %v", len(latest.Bars), err)
	}
	from, to := time.Unix(ts, 0), time.Unix(ts+5100*60, 0)
	window, err := e.Query(ctx, c.KlineQuery{Symbol: "MES", Interval: "1m", FromTime: &from, ToTime: &to})
	if err != nil || len(window.Bars) != 5000 || window.FetchNotice == "" {
		t.Fatalf("bounded count=%d %v", len(window.Bars), err)
	}
	addTrade(t, e, "priority", "LONG", "2026-06-01T14:02:00Z")
	q, err := e.Query(ctx, c.KlineQuery{Symbol: "AAPL", Interval: "1m", TradeID: ptr("priority"), TradingDay: ptr("2030-01-01"), FromTime: &from, ToTime: &to})
	if err != nil || q.Symbol != "MES" || q.WindowStart.Format(time.RFC3339) != "2026-06-01T13:00:10Z" || q.WindowEnd.Format(time.RFC3339) != "2026-06-01T14:32:00Z" {
		t.Fatalf("priority %+v %v", q, err)
	}
	summary, err := e.MarketSummary(ctx, "wb_default_live", "2026-06-01", []string{"MES", "MESZ6"})
	if err != nil || len(summary) != 4 {
		t.Fatalf("summary %+v %v", summary, err)
	}
	count := 0
	for _, s := range summary {
		count += s["bar_count"].(int)
		if s["symbol"] != "MES" || s["interval"] != c.KlineInterval1m || s["open_price"] != "100" || s["range_pct"] != "20" || s["change_pct"] != "5" {
			t.Fatal(s)
		}
	}
	if count != 420 {
		t.Fatalf("session bar count %d", count)
	} // 14:00 UTC to 21:00 UTC
	start, end, err := sessionWindow("2026-06-01", false, "1m")
	if err != nil || start.Format(time.RFC3339) != "2026-06-01T08:00:00Z" || end.Format(time.RFC3339) != "2026-06-02T00:00:00Z" {
		t.Fatalf("stock %s %s %v", start, end, err)
	}
	start, end, err = sessionWindow("2026-06-01", true, "1d")
	if err != nil || start.Format("2006-01-02") != "2026-04-02" || end.Format("2006-01-02") != "2026-06-06" {
		t.Fatalf("daily %s %s %v", start, end, err)
	}
}
func TestImportAndBackfillHardLimits(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	for _, raw := range []string{strings.Repeat("x", maxCSVBytes+1), "time,open,high,low,close\n" + strings.Repeat("1780322400,100,110,90,105\n", maxCSVRows+1)} {
		if _, err := e.ImportCSV(ctx, c.KlineImportCSVRequest{Symbol: "MES", Interval: "1m", CSV: raw}); err == nil {
			t.Fatal("accepted oversized CSV")
		}
	}
	status, err := e.Status(ctx)
	if err != nil || status.TotalBars != 0 {
		t.Fatalf("partial oversized import %+v %v", status, err)
	}
	tx, err := e.ledger.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for n := 0; n < 501; n++ {
		_, err := tx.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,multiplier_snapshot,net_pnl) VALUES(?,'wb_default_live','MES','2026-06-01','2026-06-01T14:00:00Z','2026-06-01T14:02:00Z',1,'LONG','5','0')`, fmt.Sprint(n))
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Backfill(ctx, c.ExcursionBackfillRequest{WorkbookID: ptr("wb_default_live"), TradingDay: ptr("2026-06-01")}); err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("backfill cap %v", err)
	}
}
