package analytics_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

func openAnalytics(t *testing.T) (*httptest.Server, *sql.DB) {
	t.Helper()
	dir := t.TempDir()
	d, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := d.Close(); err != nil {
			t.Error(err)
		}
	})
	router, closeRouter, err := server.NewRouterWithCleanup(d, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := closeRouter(); err != nil {
			t.Error(err)
		}
	})
	s := httptest.NewServer(router)
	t.Cleanup(s.Close)
	return s, d
}

func api[T any](t *testing.T, s *httptest.Server, method, path string, input any, status int) T {
	t.Helper()
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(t.Context(), method, s.URL+c.APIPrefix+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := s.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.StatusCode, status, data)
	}
	var result T
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatalf("decode %s: %v", data, err)
	}
	return result
}

func get[T any](t *testing.T, s *httptest.Server, path string) T {
	t.Helper()
	return api[T](t, s, http.MethodGet, "/analytics"+path, nil, 200)
}

func post(t *testing.T, s *httptest.Server, input map[string]any) c.TradeDetail {
	t.Helper()
	result := api[c.TradeSaveResult](t, s, http.MethodPost, "/intraday/trades", input, 201)
	if len(result.Trades) != 1 {
		t.Fatalf("Expected one trade; got %d", len(result.Trades))
	}
	return result.Trades[0]
}

func verifyDecimal(t *testing.T, field string, d *c.Decimal, want string) {
	t.Helper()
	if d == nil || d.String() != want {
		t.Errorf("%s: got %v, want %s", field, d, want)
	}
}

func quick(book, symbol, dir, at, net, r, grade, style string) map[string]any {
	m := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": symbol, "direction": dir, "opened_at": at, "net_pnl": net, "grade": grade, "trade_style": style}
	if r != "" {
		m["realized_r"] = r
	}
	return m
}

const book = "wb_default_live"

func TestOverviewCalendarAndDeepAnalyticsLoopbackGolden(t *testing.T) {
	s, d := openAnalytics(t)
	inputs := []map[string]any{
		quick(book, "MES", "LONG", "2026-11-09T09:30:00-05:00", "200", "2", "A", "SWING"),
		quick(book, "MES", "SHORT", "2026-11-09T11:00:00-05:00", "-100", "-1", "F", "SWING"),
		quick(book, "NQ", "LONG", "2026-11-10T13:30:00-05:00", "0", "0", "A", "SWING"),
		quick(book, "NQ", "SHORT", "2026-11-10T16:00:00-05:00", "-300", "-2", "C", "SCALP"),
		quick(book, "MES", "LONG", "2026-11-11T10:00:00-05:00", "-7", "", "F", "SWING"),
		quick(book, "MES", "LONG", "2026-11-12T10:00:00-05:00", "50", "0.5", "B", "SWING"),
	}
	inputs[0]["avg_entry_price"], inputs[0]["total_qty"], inputs[0]["initial_stop_price"], inputs[0]["mae_price"], inputs[0]["mfe_price"] = "100", "2", "90", "98", "125"
	inputs[0]["market_cycle"], inputs[1]["market_cycle"], inputs[2]["market_cycle"], inputs[3]["market_cycle"] = "Trend", "Range", "Trend", "Range"
	inputs[0]["setup_tags"] = []string{"First", "Trend", "First"}
	inputs[1]["setup_tags"] = []string{"First"}
	var trades []c.TradeDetail
	for _, in := range inputs {
		trades = append(trades, post(t, s, in))
	}
	open := post(t, s, map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "execution_legs": []map[string]string{
		{"executed_at": "2026-11-12T11:00:00-05:00", "action": "BUY", "qty": "2", "price": "7000", "fee": "50"},
	}})
	if open.ClosedAt != nil {
		t.Fatalf("Open tail: %+v", open)
	}
	if _, err := d.ExecContext(t.Context(), `INSERT INTO daily_reviews(workbook_id,trading_day,daily_grade) VALUES (?, '2026-11-09', 'B')`, book); err != nil {
		t.Fatal(err)
	}
	r := get[c.Overview](t, s, "/overview?unit=R")
	k := r.KPIs
	if r.Unit != c.UnitR || k.TradeCount != 6 || k.ValidRCount != 5 || k.MissingRCount != 1 || k.Wins != 2 || k.Losses != 2 || k.BreakEven != 1 {
		t.Fatalf("KPI counts: %+v", k)
	}
	for name, dc := range map[string]struct {
		v    *c.Decimal
		want string
	}{
		"net": {&k.NetPnL, "-0.5"}, "drawdown": {&k.MaxDrawdown, "-3"}, "missing net": {&k.MissingRNetPnL, "-7"}, "win rate": {k.WinRate, "50"},
		"daily win rate": {k.DailyWinRate, "66.666666666666666666666667"}, "daily payoff": {k.DailyPayoffRatio, "0.375"}, "avg win": {k.AvgWin, "1.25"}, "avg loss": {k.AvgLoss, "-1.5"},
		"profit factor": {k.ProfitFactor, "0.833333333333333333333333"}, "payoff": {k.PayoffRatio, "0.833333333333333333333333"}, "expectancy": {k.Expectancy, "-0.1"},
	} {
		verifyDecimal(t, name, dc.v, dc.want)
	}
	if len(r.Equity) != 5 || len(r.DailyPnL) != 3 {
		t.Fatalf("Series sizes: %+v", r)
	}
	for j, w := range []struct {
		actual, filtered, dd, value string
		excluded                    bool
	}{
		{"2", "2", "0", "2", false}, {"1", "2", "-1", "-1", true}, {"1", "2", "-1", "0", false}, {"-1", "2", "-3", "-2", true}, {"-0.5", "2.5", "-2.5", "0.5", false},
	} {
		p := r.Equity[j]
		if p.Excluded != w.excluded || p.FilteredDrawdown.String() != "0" {
			t.Errorf("equity point %d: %+v", j, p)
		}
		verifyDecimal(t, "actual", &p.Actual, w.actual)
		verifyDecimal(t, "filtered", &p.Filtered, w.filtered)
		verifyDecimal(t, "drawdown", &p.Drawdown, w.dd)
		verifyDecimal(t, "trade value", &p.TradeValue, w.value)
	}
	if day := r.DailyPnL[0]; day.TradingDay != "2026-11-09" || day.Value.String() != "1" || day.Filtered.String() != "2" || day.TradeCount != 2 {
		t.Fatalf("Daily P&L: %+v", day)
	}
	usd := get[c.Overview](t, s, "/overview")
	if usd.Unit != c.UnitUSD || len(usd.Equity) != 6 || len(usd.DailyPnL) != 4 {
		t.Fatalf("USD overview: %+v", usd)
	}
	verifyDecimal(t, "dollars", &usd.KPIs.NetPnL, "-157")
	f := get[c.Overview](t, s, "/overview?symbol=mes&direction=LONG&date_from=2026-11-11&date_to=2026-11-12")
	if f.KPIs.TradeCount != 2 || f.KPIs.NetPnL.String() != "43" {
		t.Fatalf("Analytics filters: %+v", f.KPIs)
	}
	cal := get[c.CalendarMonth](t, s, "/calendar?month=2026-11")
	days := make(map[string]c.CalendarDay)
	for _, w := range cal.Weeks {
		for _, day := range w.Days {
			days[day.TradingDay] = day
		}
		if w.WeekStart == "2026-11-09" {
			verifyDecimal(t, "week net", &w.NetPnL, "-157")
			verifyDecimal(t, "week R", w.RealizedR, "-0.5")
			if w.TradeCount != 6 {
				t.Errorf("Week count: %d", w.TradeCount)
			}
		}
	}
	if len(days) != 30 || len(cal.Weeks) != 6 || days["2026-11-09"].Grade != c.GradeB || days["2026-11-11"].Grade != c.GradeF || days["2026-11-11"].RealizedR != nil || cal.DisciplinedDays != 3 || cal.ViolatedDays != 1 || cal.ViolatedR != nil {
		t.Fatalf("Calendar: %+v", cal)
	}
	verifyDecimal(t, "disciplined net", &cal.DisciplinedNetPnL, "-150")
	verifyDecimal(t, "disciplined R", cal.DisciplinedR, "-0.5")
	verifyDecimal(t, "violated net", &cal.ViolatedNetPnL, "-7")
	m := get[c.CrossMatrix2D](t, s, "/cross-matrix?x=session&y=market_cycle&unit=R")
	if len(m.XLabels) != 4 || fmt.Sprint(m.XLabels) != "[OPEN MIDDAY CLOSE ETH]" || len(m.Cells) != 5 {
		t.Fatalf("Matrix axes/cells: %+v", m)
	}
	cell := get[c.CrossMatrix2D](t, s, "/cross-matrix?x=setup&y=trade_style&unit=R&date_to=2026-11-09")
	if len(cell.Cells) != 2 || cell.Cells[0].X != "First" || cell.Cells[0].TradeCount != 2 {
		t.Fatalf("Multi-tag and style: %+v", cell)
	}
	verifyDecimal(t, "First hit rate", cell.Cells[0].WinRate, "50")
	verifyDecimal(t, "First profit factor", cell.Cells[0].ProfitFactor, "2")
	points := get[[]c.MAEMFEScatterPoint](t, s, "/mae-mfe")
	if len(points) != 1 || points[0].TradeID != trades[0].ID || points[0].MAER.String() != "0.2" || points[0].MFER.String() != "2.5" {
		t.Fatalf("MAE/MFE: %+v", points)
	}
	tilt := get[c.TiltSummary](t, s, "/tilt")
	if tilt.OnPlanTradeCount != 4 || tilt.OffPlanTradeCount != 2 || tilt.UnratedTradeCount != 0 {
		t.Fatalf("Tilt categories: %+v", tilt)
	}
	verifyDecimal(t, "tilt cost", &tilt.TiltCost, "107")
	verifyDecimal(t, "off-plan net", &tilt.OffPlanPnL, "-107")
	verifyDecimal(t, "on-plan net", &tilt.OnPlanPnL, "-50")
}

func TestAnalyticsWorkbookScopeAndMergedCalendarGrade(t *testing.T) {
	s, d := openAnalytics(t)
	if _, err := d.ExecContext(t.Context(), `INSERT INTO workbooks(id,name,kind,include_in_stats,is_archived) VALUES
		('live2','Live 2','LIVE',1,0),('sim','Sim','SIM',1,0),('archived','Archived','LIVE',1,1),('excluded','Excluded','LIVE',0,0)`); err != nil {
		t.Fatal(err)
	}
	for _, b := range []string{book, "live2", "sim", "archived", "excluded"} {
		grade := "A"
		if b == "live2" {
			grade = "F"
		}
		post(t, s, quick(b, "MES", "LONG", "2026-11-09T12:00:00Z", "30", "1", grade, "SWING"))
	}
	if _, err := d.ExecContext(t.Context(), `INSERT INTO daily_reviews(workbook_id,trading_day,daily_grade) VALUES
		(?, '2026-11-09', 'A'),('archived','2026-11-10','F')`, book); err != nil {
		t.Fatal(err)
	}
	merged := get[c.Overview](t, s, "/overview")
	individual := get[c.Overview](t, s, "/overview?workbook_id=sim")
	cal := get[c.CalendarMonth](t, s, "/calendar?month=2026-11")
	if merged.KPIs.TradeCount != 2 || individual.KPIs.TradeCount != 1 || cal.ViolatedDays != 1 || cal.DisciplinedDays != 0 || cal.ViolatedNetPnL.String() != "60" {
		t.Fatalf("Merged scope: %+v; %+v; %+v", merged.KPIs, individual.KPIs, cal)
	}
	for _, path := range []string{"/overview?unit=bogus", "/overview?date_from=2026-11-31", "/overview?date_from=2026-11-15&date_to=2026-11-09", "/last-r?limit=-1", "/calendar?month=2026-13", "/cross-matrix?x=SESSION&y=BOGUS"} {
		err := api[c.ErrorResponse](t, s, http.MethodGet, "/analytics"+path, nil, 400)
		if err.Error.Code != c.CodeInvalidRequest {
			t.Errorf("%s: %+v", path, err)
		}
	}
}

func TestLastRRollingWindowAndDisplayLimitsGolden(t *testing.T) {
	s, _ := openAnalytics(t)
	start := time.Date(2026, 11, 9, 15, 0, 0, 0, time.UTC)
	var expected []string
	for i := 0; i < 105; i++ {
		net, r, grade := "20", "2", "A"
		switch i {
		case 86:
			net, r, grade = "-100", "-1", "F"
		case 87:
			net, r = "0", "0"
		}
		out := post(t, s, quick(book, "MES", "LONG", start.Add(time.Duration(i)*time.Second).Format(time.RFC3339), net, r, grade, "SWING"))
		expected = append(expected, out.ID)
	}
	post(t, s, quick(book, "MES", "LONG", start.Add(106*time.Second).Format(time.RFC3339), "999", "", "A", "SWING"))
	last := get[[]c.Last100RBar](t, s, "/last-r")
	all := get[[]c.Last100RBar](t, s, "/last-r?limit=0&unit=%24")
	short := get[[]c.Last100RBar](t, s, "/last-r?limit=2")
	if len(last) != 100 || len(all) != 105 || len(short) != 2 || last[0].TradeID != expected[5] || short[0].TradeID != expected[103] || short[1].TradeID != expected[104] {
		t.Fatalf("Recent limits %d / %d / %d", len(last), len(all), len(short))
	}
	if last[81].Grade != c.GradeF || last[81].NetPnL.String() != "-100" || last[81].Symbol != "MES" {
		t.Fatalf("Bar metadata: %+v", last[81])
	}
	for _, bar := range short {
		verifyDecimal(t, "rolling expectancy", bar.RollingExpectancy, "1.75")
		verifyDecimal(t, "rolling win rate (excluding flat)", bar.RollingWinRate, "94.736842105263157894736842")
	}
}
