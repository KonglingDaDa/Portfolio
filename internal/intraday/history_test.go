package intraday_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestHistoryStatsOnlyMatchesOverview(t *testing.T) {
	s, database := harness(t)
	if _, err := database.ExecContext(t.Context(), `INSERT INTO workbooks(id,name,kind,include_in_stats,is_archived) VALUES
		('live2','Second live','LIVE',1,0), ('sim','Simulation','SIM',0,0),
		('sim_enabled','Enabled simulation','SIM',1,0), ('disabled','Excluded live','LIVE',0,0),
		('archived','Archived live','LIVE',1,1)`); err != nil {
		t.Fatal(err)
	}
	var simulated c.TradeDetail
	for _, sample := range []struct{ workbook, net string }{
		{book, "0.1"}, {book, "0.2"}, {"live2", "-0.07"}, {"sim", "999"},
		{"sim_enabled", "888"}, {"disabled", "777"}, {"archived", "666"},
	} {
		got := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": sample.workbook, "symbol": "MES", "direction": "LONG", "opened_at": "2026-11-09T15:00:00Z", "net_pnl": sample.net})
		if sample.workbook == "sim" {
			simulated = got
		}
	}
	res, err := s.Client().Get(s.URL + c.APIPrefix + "/analytics/overview")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("overview status: %d", res.StatusCode)
	}
	var overview c.Overview
	if err := json.NewDecoder(res.Body).Decode(&overview); err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"true", "1"} {
		out := request[c.HistoryResult](t, s, "GET", "/trades?stats_only="+value+"&limit=2", nil, 200)
		if out.Total != overview.KPIs.TradeCount || out.Total != 3 || len(out.Trades) != 2 {
			t.Fatalf("stats_only=%s: total=%d, overview=%d, page=%d", value, out.Total, overview.KPIs.TradeCount, len(out.Trades))
		}
		if out.HistorySummary == nil || out.HistorySummary.TradeCount != out.Total || !out.HistorySummary.NetPnL.Equal(overview.KPIs.NetPnL.Decimal) {
			t.Fatalf("history summary=%+v, overview=%+v", out.HistorySummary, overview.KPIs)
		}
		equalDecimal(t, "exact net", &out.HistorySummary.NetPnL, "0.23")
	}
	for _, query := range []string{"", "?stats_only=false", "?stats_only=0"} {
		out := request[c.HistoryResult](t, s, "GET", "/trades"+query, nil, 200)
		if out.Total != 7 {
			t.Fatalf("unscoped history %s: total=%d", query, out.Total)
		}
	}
	if _, err := database.ExecContext(t.Context(), `INSERT INTO import_batches(id,domain,source_format,filename,row_count) VALUES ('sim_batch','INTRADAY','CUSTOM','fixture.csv',1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.ExecContext(t.Context(), `UPDATE trades SET import_batch_id='sim_batch' WHERE id=?`, simulated.ID); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{"workbook_id=sim", "trade_id=" + simulated.ID, "import_batch_id=sim_batch"} {
		out := request[c.HistoryResult](t, s, "GET", "/trades?stats_only=true&"+query, nil, 200)
		if out.Total != 1 || len(out.Trades) != 1 || out.Trades[0].ID != simulated.ID {
			t.Fatalf("explicit scope %s: %+v", query, out)
		}
	}
	request[c.ErrorResponse](t, s, "GET", "/trades?stats_only=invalid", nil, 400)
}

func TestHistorySummaryUsesAllFilteredMatches(t *testing.T) {
	s, database := harness(t)
	seedTradeAttachment(t, database, "first", strings.Repeat("1", 64))
	seedTradeAttachment(t, database, "second", strings.Repeat("2", 64))
	for i, sample := range []struct{ net, r string }{
		{"9007199254740993.00000000001", "1.00000000001"},
		{"-9007199254740993", "-0.5"}, {"0", "0"}, {"0.2", ""},
	} {
		in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "direction": "LONG", "opened_at": "2026-11-09T15:00:00Z", "net_pnl": sample.net}
		if sample.r != "" {
			in["is_manual_r"], in["realized_r"] = true, sample.r
		}
		if i == 0 {
			in["attachments"] = []map[string]string{{"attachment_id": "first"}, {"attachment_id": "second"}}
		}
		trade(t, s, in)
	}
	// Open trades contribute their attachments and matching count, but not
	// realized P&L, R, or closed-trade win/loss/missing-R counts.
	trade(t, s, map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "screenshot_attachment_id": "first", "execution_legs": []map[string]string{
		{"executed_at": "2026-11-09T15:00:00Z", "action": "BUY", "qty": "1", "price": "100", "fee": "2"},
	}})
	trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "NQ", "direction": "LONG", "opened_at": "2026-11-09T15:00:00Z", "net_pnl": "500"})
	for _, query := range []string{
		"limit=2", "limit=2&offset=2", "sort=OPENED_ASC&limit=2",
		"sort=NET_PNL_ASC&limit=2", "sort=NET_PNL_DESC&limit=2&offset=1",
		"session=OPEN&limit=2", "session=OPEN&sort=NET_PNL_DESC&limit=2",
		"limit=0", "offset=99", "session=OPEN&offset=99",
	} {
		out := request[c.HistoryResult](t, s, "GET", "/trades?symbol=MES&"+query, nil, 200)
		summary := out.HistorySummary
		if summary == nil {
			t.Fatalf("%s: missing history_summary", query)
		}
		if out.Total != 5 || summary.TradeCount != 5 || summary.ValidRCount != 3 || summary.Wins != 2 || summary.Losses != 1 || summary.BreakEven != 1 || summary.MissingRCount != 1 || summary.ScreenshotCount != 3 {
			t.Fatalf("%s: total=%d summary=%+v", query, out.Total, summary)
		}
		if strings.Contains(query, "limit=2") && len(out.Trades) != 2 {
			t.Fatalf("%s: page length=%d", query, len(out.Trades))
		}
		equalDecimal(t, query+" net", &summary.NetPnL, "0.20000000001")
		equalDecimal(t, query+" R", summary.RealizedR, "0.50000000001")
	}
	for _, query := range []string{"symbol=UNMATCHED", "symbol=MES&session=ETH"} {
		out := request[c.HistoryResult](t, s, "GET", "/trades?"+query, nil, 200)
		if out.Total != 0 || out.HistorySummary == nil || out.HistorySummary.RealizedR != nil || out.HistorySummary.TradeCount != 0 || !out.HistorySummary.NetPnL.IsZero() {
			t.Fatalf("empty %s: %+v", query, out)
		}
	}
	missing := request[c.HistoryResult](t, s, "GET", "/trades?symbol=MES&missing_r=true&limit=0", nil, 200)
	if missing.Total != 1 || missing.HistorySummary == nil || missing.HistorySummary.RealizedR != nil || missing.HistorySummary.MissingRCount != 1 {
		t.Fatalf("missing R filter: %+v", missing)
	}
	equalDecimal(t, "missing R net", &missing.HistorySummary.NetPnL, "0.2")
}
