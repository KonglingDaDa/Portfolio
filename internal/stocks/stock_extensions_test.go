package stocks

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestBackfillRestoresRawBeforeSplit(t *testing.T) {
	now := at("2026-06-15")
	var usedPeriod atomic.Bool
	p := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		usedPeriod.Store(q.Get("period1") != "" && q.Get("period2") != "" && q.Get("interval") == "1d" && q.Get("events") == "split")
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"currency":"USD","gmtoffset":-14400,"currentTradingPeriod":{"regular":{"end":%d}}},"timestamp":[%d,%d,%d,%d],"indicators":{"quote":[{"close":[100,100,101,999]}]},"events":{"splits":{"1":{"date":%d,"numerator":10,"denominator":1}}}}]}}`,
			now.Add(6*time.Hour).Unix(), at("2026-06-09").Unix(), at("2026-06-10").Unix(), at("2026-06-11").Unix(), now.Unix(), at("2026-06-10").Unix())
	}))
	defer p.Close()
	m := stockAPI(t, publicProvider{client: p.Client(), yahoo: p.URL + "/", now: func() time.Time { return now }}, now)
	add(t, m, testActivity("DEPOSIT", "2026-06-09", "2000"))
	add(t, m, trade("BUY", "2026-06-09", "NVDA", "1", "1000", "-1000", "0"))
	add(t, m, demoSplit("NVDA", "2026-06-10", "10"))
	// Duplicate ledger actions across accounts still represent one split.
	account := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Another"}, 201)
	dup := demoSplit("NVDA", "2026-06-10", "10")
	dup.AccountID = account.ID
	add(t, m, dup)
	putPrice(t, m, "NVDA", "2026-06-11", "102")
	out := req[[]c.QuoteBackfillItem](t, m, "POST", "/quotes/backfill", c.QuoteBackfillRequest{Symbols: []string{"NVDA"}, DateFrom: "2026-06-09"}, 200)
	if !usedPeriod.Load() || len(out) != 1 || out[0].Error != nil || out[0].Inserted != 2 || out[0].KeptManual != 1 || out[0].SplitsApplied != 1 || *out[0].FirstDate != "2026-06-09" || *out[0].LastDate != "2026-06-11" {
		t.Fatalf("backfill = %+v", out)
	}
	prices := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=nvda&date_to=2026-06-09&adjust=splits", nil, 200)
	if len(prices) != 1 {
		t.Fatalf("date filtering returned %d prices", len(prices))
	}
	eq(t, "raw before split", prices[0].ClosePrice, "1000")
	eq(t, "current share basis", prices[0].AdjustedClose, "100")
	report := req[c.StockOverview](t, m, "GET", "/overview?date_to=2026-06-11", nil, 200)
	eq(t, "NAV before split", report.Equity[0].NetWorth, "2000")
	eq(t, "NAV after split", report.Equity[1].NetWorth, "2000")
	eq(t, "latest day P&L", report.DayPnL, "20")
	if report.DayPnLDate == nil || *report.DayPnLDate != "2026-06-11" || report.DayPnLBaseDate == nil || *report.DayPnLBaseDate != "2026-06-10" {
		t.Fatalf("missing date detail: %+v", report)
	}
	eq(t, "opening plus external flows", report.Equity[2].InvestedCapital, "2000")
	holdings := req[[]c.HoldingPosition](t, m, "GET", "/holdings", nil, 200)
	eq(t, "previous close", holdings[0].PrevClose, "100")
	eq(t, "holding day P&L", holdings[0].DayPnL, "20")
	eq(t, "holding day change", holdings[0].DayChangePct, "2")
	eq(t, "NAV weight", holdings[0].PortfolioWeightPct, "50.495049504950495049504950")
	if open, last := holdings[0].FirstOpenedAt, holdings[0].LastActivityAt; open == nil || last == nil || !open.Equal(at("2026-06-09")) || !last.Equal(at("2026-06-10")) {
		t.Fatalf("bad holding timestamps: %+v", holdings[0])
	}
	req[c.ErrorResponse](t, m, "POST", "/quotes/backfill", c.QuoteBackfillRequest{Symbols: []string{"NVDA"}, DateFrom: "2020-06-01"}, 400)
}

func demoSplit(symbol, day, ratio string) *c.StockActivityInput {
	a := testActivity("SPLIT", day, "0")
	r := d(ratio)
	a.Symbol, a.SplitRatio = &symbol, &r
	return a
}

func TestStooqBackfillUsesLedgerSplitAndImportKeepsManual(t *testing.T) {
	now := at("2026-07-03")
	p := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/yahoo") {
			w.WriteHeader(429)
			return
		}
		fmt.Fprint(w, "Date,Close\n2026-07-01,8\n2026-07-02,9\n")
	}))
	defer p.Close()
	m := stockAPI(t, publicProvider{client: p.Client(), yahoo: p.URL + "/yahoo/", stooq: p.URL + "/csv", now: func() time.Time { return now }}, now)
	add(t, m, demoSplit("NVDA", "2026-07-02", "2"))
	archived := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Archived"}, 201)
	split := demoSplit("NVDA", "2026-07-02", "3")
	split.AccountID = archived.ID
	add(t, m, split)
	req[c.StockAccount](t, m, "PUT", "/accounts/"+archived.ID, c.StockAccountInput{Name: "Archived", IsArchived: true}, 200)
	out := req[[]c.QuoteBackfillItem](t, m, "POST", "/quotes/backfill", c.QuoteBackfillRequest{Symbols: []string{"NVDA", "AAPL"}, DateFrom: "2026-07-01"}, 200)
	if len(out) != 2 || out[0].Inserted != 2 || out[0].SplitsApplied != 1 || out[1].SplitsApplied != 0 {
		t.Fatalf("backfill = %+v", out)
	}
	prices := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=NVDA&adjust=splits", nil, 200)
	eq(t, "raw Stooq", prices[0].ClosePrice, "16")
	eq(t, "current share basis", prices[0].AdjustedClose, "8")
	putPrice(t, m, "NVDA", "2026-07-01", "20")
	csv := "date,symbol,close,currency\n2026-07-01,NVDA,3,USD\n2026-07-02,ZXY,5,USD\n2027-01-01,AMZN,2,USD\n2026-07-01,AAPL,2,CAD\n2026-07-01,GC,2,USD\n2026-07-03,MSFT,0,USD\n"
	// GC is seeded as a futures instrument, so importing it reports a row issue.
	imp := req[c.QuoteImportResult](t, m, "POST", "/quotes/import", c.QuoteImportInput{Filename: "fixture.csv", CSV: csv}, 200)
	if imp.Rows != 6 || imp.Upserted != 1 || imp.KeptManual != 1 || len(imp.Issues) != 4 {
		t.Fatalf("import result: %+v", imp)
	}
	prices = req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=NVDA,ZXY&date_to=2026-07-02", nil, 200)
	if len(prices) != 3 || prices[0].Source != c.QuoteSourceManual || prices[2].Source != c.QuoteSourceImport {
		t.Fatalf("stored quotes: %+v", prices)
	}
	eq(t, "manual quote unchanged", prices[0].ClosePrice, "20")
	req[c.ErrorResponse](t, m, "GET", "/quotes?date_from=2026-07-03&date_to=2026-07-01", nil, 400)
}

func TestRefreshPersistsEveryCompletedClose(t *testing.T) {
	now := at("2026-06-15")
	var stamps, prices []string
	for i := 10; i >= 0; i-- {
		stamps = append(stamps, fmt.Sprint(now.AddDate(0, 0, -i).Unix()))
		prices = append(prices, "12.5")
	}
	p := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"currency":"USD","gmtoffset":-14400,"currentTradingPeriod":{"regular":{"end":%d}}},"timestamp":[%s],"indicators":{"quote":[{"close":[%s]}]}}]}}`, now.Add(time.Hour).Unix(), strings.Join(stamps, ","), strings.Join(prices, ","))
	}))
	defer p.Close()
	m := stockAPI(t, publicProvider{client: p.Client(), yahoo: p.URL + "/", now: func() time.Time { return now }}, now)
	req[c.QuoteRefresh](t, m, "POST", "/quotes/refresh", c.QuoteRefreshRequest{Symbols: []string{"SPY"}}, 200)
	points := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=SPY", nil, 200)
	if len(points) != 10 || points[0].QuoteDate != "2026-06-05" || points[9].QuoteDate != "2026-06-14" {
		t.Fatalf("refresh points = %+v", points)
	}
}

func TestDryRunFIFOAndFilterFacets(t *testing.T) {
	m := stockAPI(t, nil, at("2026-06-20"))
	add(t, m, testActivity("DEPOSIT", "2026-06-01", "1000"))
	buy := trade("BUY", "2026-06-02", "NVDA", "2", "100", "-201", "1")
	buy.NotesMD = "Opening Alpha"
	first := add(t, m, buy)
	second := add(t, m, trade("BUY", "2026-06-04", "NVDA", "4", "130", "-521", "1"))
	fee := testActivity("FEE", "2026-06-09", "-3")
	fee.NotesMD = "Alpha data subscription"
	add(t, m, fee)
	sell := trade("SELL", "2026-06-05", "NVDA", "3", "150", "449", "1")
	dry := func(key *string, in *c.StockActivityInput) c.StockActivityImpact {
		return req[c.StockActivityImpact](t, m, "POST", "/activities/dry-run", c.StockActivityDryRunInput{ActivityID: key, Input: *in}, 200)
	}
	out := dry(nil, sell)
	if out.Error != nil || len(out.LotsConsumed) != 2 || out.LotsConsumed[0].LotID != first.ID || out.LotsConsumed[1].LotID != second.ID {
		t.Fatalf("lots = %+v", out)
	}
	eq(t, "first lot basis", out.LotsConsumed[0].CostBasis, "201")
	eq(t, "partial lot basis", out.LotsConsumed[1].CostBasis, "130.25")
	eq(t, "cash at candidate timestamp", out.CashBefore, "278")
	eq(t, "cash after candidate", out.CashAfter, "727")
	eq(t, "original qty", out.QtyBefore, "6")
	eq(t, "qty after", out.QtyAfter, "3")
	eq(t, "average remaining basis", out.AvgCostAfter, "130.25")
	eq(t, "estimated realized", out.RealizedPnL, "117.75")
	oversell := trade("SELL", "2026-06-05", "NVDA", "7", "150", "1049", "1")
	bad := dry(nil, oversell)
	real := req[c.ErrorResponse](t, m, "POST", "/activities", oversell, 400)
	if bad.Error == nil || *bad.Error != real.Error {
		t.Fatalf("dry-run/commit error mismatch: %+v vs %+v", bad.Error, real.Error)
	}
	page := req[c.StockActivityPage](t, m, "GET", "/activities?activity_types=BUY,FEE&q=ALPHA&limit=1", nil, 200)
	if page.Total != 2 || len(page.Activities) != 1 || len(page.TypeTotals) != 2 || len(page.SymbolCounts) != 1 || page.SymbolCounts[0].Count != 1 {
		t.Fatalf("filter page = %+v", page)
	}
	page = req[c.StockActivityPage](t, m, "GET", "/activities?activity_types=BUY,SELL&q=nvda&limit=1&offset=1", nil, 200)
	if page.Total != 2 || len(page.Activities) != 1 || page.Activities[0].ID != first.ID || len(page.TypeTotals) != 1 || page.TypeTotals[0].Count != 2 {
		t.Fatalf("paged totals = %+v", page)
	}
	eq(t, "unpaged type net", page.TypeTotals[0].NetAmount, "-722")
	eq(t, "unpaged fees", page.TypeTotals[0].Fee, "2")
	page = req[c.StockActivityPage](t, m, "GET", "/activities?activity_types=BUY&q=alpha", nil, 200)
	if page.Total != 1 || len(page.TypeTotals) != 2 || page.TypeTotals[1].ActivityType != c.StockActivityTypeFee {
		t.Fatalf("facets exclude other types: %+v", page)
	}
	unknown := trade("BUY", "2026-06-10", "ZXYZ", "1", "50", "-50", "0")
	if got := dry(nil, unknown); got.Error != nil {
		t.Fatalf("unknown instrument preview failed: %+v", got)
	}
	r := httptest.NewRequest("GET", c.APIPrefix+"/settings/instruments", nil)
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("list instruments: %d %s", w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "ZXYZ") {
		t.Fatal("preview created an instrument")
	}
	added := add(t, m, sell)
	if got := dry(&added.ID, sell); got.Error != nil || len(got.LotsConsumed) != 2 {
		t.Fatalf("edit duplicated existing activity: %+v", got)
	}
	if got := dry(&second.ID, trade("BUY", "2026-06-04", "NVDA", "0.5", "130", "-66", "1")); got.Error == nil || !strings.Contains(got.Error.Message, "only 2.5") {
		t.Fatalf("later inventory not verified: %+v", got)
	}

	// Include all monetary components, an opening unrealized balance, and a
	// partially consumed FIFO lot so both attribution identities are exact.
	div := testActivity("DIVIDEND", "2026-06-06", "10")
	sym := "NVDA"
	div.Symbol = &sym
	add(t, m, div)
	add(t, m, testActivity("TAX", "2026-06-06", "-1"))
	add(t, m, testActivity("INTEREST", "2026-06-08", "2"))
	putPrice(t, m, "NVDA", "2026-06-04", "140")
	putPrice(t, m, "NVDA", "2026-06-10", "160")
	perf := req[c.StockPerformance](t, m, "GET", "/performance?date_from=2026-06-05&date_to=2026-06-10", nil, 200)
	x := perf.Attribution
	eq(t, "start", x.StartValue, "1118")
	eq(t, "end", x.EndValue, "1215")
	eq(t, "trade fees", x.TradingFees, "1")
	eq(t, "other fees", x.OtherFees, "3")
	delta := x.EndValue.Sub(x.StartValue.Decimal).Sub(x.NetDeposits.Decimal)
	got := x.RealizedPnL.Add(x.UnrealizedChange.Decimal).Add(x.NetDividends.Decimal).Add(x.Interest.Decimal).Sub(x.OtherFees.Decimal).Sub(x.Taxes.Decimal)
	if !got.Equal(delta) || !x.CapitalGains.Equal(x.RealizedPnL.Add(x.UnrealizedChange.Decimal).Add(x.TradingFees.Decimal)) || !x.Fees.Equal(x.OtherFees.Add(x.TradingFees.Decimal)) {
		t.Fatalf("attribution residual: %+v", x)
	}
	if len(perf.MonthlyReturns) != 1 || !perf.MonthlyReturns[0].Partial {
		t.Fatalf("not flagged partial: %+v", perf.MonthlyReturns)
	}
	eq(t, "monthly P&L", perf.MonthlyReturns[0].PnL, "97")
	overview := req[c.StockOverview](t, m, "GET", "/overview?date_from=2026-06-05&date_to=2026-06-10", nil, 200)
	eq(t, "cost basis", overview.CostBasis, "390.75")
	eq(t, "income", overview.Income, "12")
	eq(t, "costs", overview.Costs, "4")
	eq(t, "overview P&L", overview.TotalPnL, "97")
}

func TestHoldingsAndQuoteFreshnessUseClosingSessions(t *testing.T) {
	m := stockAPI(t, nil, at("2026-07-06"))
	add(t, m, testActivity("DEPOSIT", "2026-06-29", "2000"))
	add(t, m, trade("BUY", "2026-06-29", "NVDA", "1", "1000", "-1000", "0"))
	add(t, m, trade("BUY", "2026-06-29", "AAPL", "2", "100", "-200", "0"))
	add(t, m, demoSplit("NVDA", "2026-06-30", "10"))
	putPrice(t, m, "NVDA", "2026-06-29", "1010")
	putPrice(t, m, "NVDA", "2026-06-30", "102")
	putPrice(t, m, "AAPL", "2026-06-29", "100")
	putPrice(t, m, "SPY", "2026-07-01", "500")
	putPrice(t, m, "SPY", "2026-07-02", "505")
	rows := req[[]c.HoldingPosition](t, m, "GET", "/holdings", nil, 200)
	if len(rows) != 2 || rows[0].Symbol != "NVDA" || rows[1].DayPnL != nil {
		t.Fatalf("holdings: %+v", rows)
	}
	eq(t, "split-adjusted previous close", rows[0].PrevClose, "101")
	eq(t, "split-day position change", rows[0].DayPnL, "10")
	eq(t, "share of market value", rows[0].WeightPct, "83.606557377049180327868852")
	eq(t, "share of total NAV", rows[0].PortfolioWeightPct, "50.495049504950495049504950")
	report := req[c.StockOverview](t, m, "GET", "/overview", nil, 200)
	if report.QuoteAsOf == nil || *report.QuoteAsOf != "2026-07-02" || report.DayPnLDate == nil || *report.DayPnLDate != "2026-06-30" || strings.Join(report.StaleQuoteSymbols, ",") != "AAPL,NVDA" {
		t.Fatalf("quote and P&L sessions mixed: %+v", report)
	}
}

func TestRiskAndAssetClassThresholdsFollowStockPrefs(t *testing.T) {
	// 1. Sparse monthly quotes: CAGR uses actual ACT/365 elapsed days (~107.78%),
	// while daily-dispersion/relative metrics refuse to annualize 30-day jumps.
	sparseAPI := stockAPI(t, nil, at("2026-04-10"))
	add(t, sparseAPI, testActivity("DEPOSIT", "2026-01-01", "10000"))
	add(t, sparseAPI, trade("BUY", "2026-01-01", "SPY", "6", "1000", "-6000", "0"))
	for i, day := range []string{"2026-01-01", "2026-01-02", "2026-02-02", "2026-03-02", "2026-04-02"} {
		putPrice(t, sparseAPI, "SPY", day, []string{"1000", "1100", "900", "1000", "1200"}[i])
	}
	sparse := req[c.StockPerformance](t, sparseAPI, "GET", "/performance", nil, 200)
	if sparse.Risk[1].CAGRPct == nil {
		t.Fatalf("expected sparse SPY CAGR: %+v", sparse.Risk[1])
	}
	if cagr := sparse.Risk[1].CAGRPct.InexactFloat64(); cagr < 107.0 || cagr > 108.5 {
		t.Fatalf("sparse SPY CAGR = %v, want ~107.78%% (ACT/365)", cagr)
	}
	if sparse.Risk[0].VolatilityPct != nil || sparse.Risk[0].Sharpe != nil || sparse.Risk[0].Beta != nil {
		t.Fatalf("sparse quotes must not fabricate daily vol/sharpe/beta: %+v", sparse.Risk[0])
	}

	// 1b. Every-other-weekday quotes (Mon/Wed/Fri 100/110/99, skipping open Tue/Thu):
	// gapDays is 2, yet open sessions were missed, so daily dispersion/BestDay must stay nil.
	mwfAPI := stockAPI(t, nil, at("2026-06-08"))
	add(t, mwfAPI, testActivity("DEPOSIT", "2026-06-01", "2000"))
	add(t, mwfAPI, trade("BUY", "2026-06-01", "SPY", "10", "100", "-1000", "0"))
	for i, day := range []string{"2026-06-01", "2026-06-03", "2026-06-05"} {
		putPrice(t, mwfAPI, "SPY", day, []string{"100", "110", "99"}[i])
	}
	mwf := req[c.StockPerformance](t, mwfAPI, "GET", "/performance", nil, 200)
	if mwf.Risk[0].ObservedDays != 0 || mwf.Risk[0].VolatilityPct != nil || mwf.Risk[0].BestDayPct != nil {
		t.Fatalf("Mon/Wed/Fri skipped open Tue/Thu but fabricated daily risk: %+v", mwf.Risk[0])
	}

	// 1c. Unscheduled NYSE closure on 2025-01-09 (National Day of Mourning) + MLK Jr. Day on 2025-01-20
	// + Presidents' Day on 2025-02-17: real daily series omitting those closed days stays continuous.
	mourningAPI := stockAPI(t, nil, at("2025-03-15"))
	add(t, mourningAPI, testActivity("DEPOSIT", "2025-01-02", "5000"))
	add(t, mourningAPI, trade("BUY", "2025-01-02", "SPY", "5", "580", "-2900", "0"))
	idx := 0
	for d := at("2025-01-02"); !d.After(at("2025-03-10")); d = d.AddDate(0, 0, 1) {
		if !isNYSEMarketOpen(d) {
			continue
		}
		day := d.Format(time.DateOnly)
		putPrice(t, mourningAPI, "SPY", day, fmt.Sprint(580+idx%7))
		putPrice(t, mourningAPI, "QQQ", day, fmt.Sprint(500+idx%5))
		idx++
	}
	mourningPerf := req[c.StockPerformance](t, mourningAPI, "GET", "/performance", nil, 200)
	if mourningPerf.Risk[0].VolatilityPct == nil || mourningPerf.Risk[0].Sharpe == nil || mourningPerf.Risk[0].Beta == nil {
		t.Fatalf("2025-01-09 NYSE special closure broke daily continuity: %+v", mourningPerf.Risk[0])
	}
	if sparse.Risk[1].DrawdownRecovery == nil || *sparse.Risk[1].DrawdownRecovery != "2026-04-02" {
		t.Fatalf("expected drawdown recovery on 2026-04-02: %+v", sparse.Risk[1])
	}

	// 2. Complete daily weekday quotes: full risk & benchmark metrics + stock_prefs thresholds.
	m := stockAPI(t, nil, at("2026-04-10"))
	add(t, m, testActivity("DEPOSIT", "2026-01-02", "10000"))
	add(t, m, trade("BUY", "2026-01-02", "SPY", "6", "1000", "-6000", "0"))
	add(t, m, trade("BUY", "2026-01-02", "NVDA", "2", "1000", "-2000", "0"))
	step := 0
	for d := at("2026-01-02"); !d.After(at("2026-04-03")); d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		day := d.Format(time.DateOnly)
		spy := 1000 + step*3 - (step%5)*8
		nvda := 1000 + step*6 - (step%4)*15
		qqq := 1000 + step*4 - (step%3)*11
		putPrice(t, m, "SPY", day, fmt.Sprint(spy))
		putPrice(t, m, "NVDA", day, fmt.Sprint(nvda))
		putPrice(t, m, "QQQ", day, fmt.Sprint(qqq))
		step++
	}
	out := req[c.StockOverview](t, m, "GET", "/overview", nil, 200)
	if len(out.Warnings) != 2 || out.Warnings[0].Symbol != "SPY" || out.Warnings[1].Symbol != "NVDA" {
		t.Fatalf("default warnings = %+v", out.Warnings)
	}
	short := req[c.StockPerformance](t, m, "GET", "/performance?date_to=2026-02-02", nil, 200)
	if len(short.Risk) != 3 || short.Risk[0].CAGRPct != nil || short.Risk[0].Calmar != nil || short.Risk[1].MaxDrawdownPct == nil {
		t.Fatalf("short interval risk = %+v", short.Risk)
	}
	normal := req[c.StockPerformance](t, m, "GET", "/performance", nil, 200)
	if normal.Risk[0].CAGRPct == nil || normal.Risk[0].Calmar == nil || normal.Risk[0].VolatilityPct == nil || normal.Risk[0].Sharpe == nil || normal.Risk[0].Beta == nil {
		t.Fatalf("complete daily risk = %+v", normal.Risk[0])
	}
	qqqOverride := req[c.StockPerformance](t, m, "GET", "/performance?benchmark=QQQ", nil, 200)
	if qqqOverride.Risk[0].Beta == nil || normal.Risk[0].Beta.Equal(qqqOverride.Risk[0].Beta.Decimal) {
		t.Fatalf("query benchmark=QQQ did not recompute relative beta: spy=%v qqq=%v", normal.Risk[0].Beta, qqqOverride.Risk[0].Beta)
	}
	req[c.ErrorResponse](t, m, "GET", "/performance?benchmark=DIA", nil, 400)
	const payload = `{"concentration_pct":"18","etf_concentration_pct":null,"stop_alert_pct":"5","target_alert_pct":"3","cash_band_low_pct":"10","cash_band_high_pct":"25","benchmark":"QQQ","risk_free_pct":"5"}`
	addr := c.APIPrefix + "/settings/stock-prefs"
	r := httptest.NewRequest("PUT", addr, strings.NewReader(payload))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	m.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("settings update: %d %s", w.Code, w.Body)
	}
	var persisted c.StockPrefs
	if err := json.Unmarshal(w.Body.Bytes(), &persisted); err != nil {
		t.Fatal(err)
	}
	if persisted.ETFConcentrationPct != nil || persisted.Benchmark != "QQQ" {
		t.Fatalf("settings: %+v", persisted)
	}
	out = req[c.StockOverview](t, m, "GET", "/overview", nil, 200)
	if len(out.Warnings) != 1 || out.Warnings[0].Symbol != "NVDA" {
		t.Fatalf("configured warnings = %+v", out.Warnings)
	}
	changed := req[c.StockPerformance](t, m, "GET", "/performance", nil, 200)
	eq(t, "configured risk-free percentage", changed.RiskFreePct, "5")
	if changed.Risk[0].Beta == nil || normal.Risk[0].Beta.Equal(changed.Risk[0].Beta.Decimal) {
		t.Fatalf("benchmark choice did not change beta: %+v", changed.Risk[0])
	}
}

func TestSplitPersistenceWithoutHoldingsArchiveAndConflicts(t *testing.T) {
	now := at("2026-06-15")
	p := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"currency":"USD","gmtoffset":-14400,"currentTradingPeriod":{"regular":{"end":%d}}},"timestamp":[%d,%d],"indicators":{"quote":[{"close":[100,105]}]},"events":{"splits":{"1":{"date":%d,"numerator":10,"denominator":1}}}}]}}`,
			now.Add(6*time.Hour).Unix(), at("2026-06-09").Unix(), at("2026-06-10").Unix(), at("2026-06-10").Unix())
	}))
	defer p.Close()
	m := stockAPI(t, publicProvider{client: p.Client(), yahoo: p.URL + "/", now: func() time.Time { return now }}, now)

	// 1. Backfill cross-split quotes with ZERO holdings or ledger activities.
	out := req[[]c.QuoteBackfillItem](t, m, "POST", "/quotes/backfill", c.QuoteBackfillRequest{Symbols: []string{"NVDA"}, DateFrom: "2026-06-09"}, 200)
	if len(out) != 1 || out[0].Error != nil || out[0].SplitsApplied != 1 {
		t.Fatalf("backfill without holdings = %+v", out)
	}
	pts := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=NVDA&adjust=splits", nil, 200)
	if len(pts) != 2 {
		t.Fatalf("quotes = %+v", pts)
	}
	eq(t, "raw pre-split", pts[0].ClosePrice, "1000")
	eq(t, "adjusted pre-split without holdings", pts[0].AdjustedClose, "100")

	// 2. Sole account with a ledger split keeps identical AdjustedClose after archival.
	sole := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Sole"}, 201)
	sp := demoSplit("AAPL", "2026-06-10", "4")
	sp.AccountID = sole.ID
	add(t, m, sp)
	putPrice(t, m, "AAPL", "2026-06-09", "400")
	putPrice(t, m, "AAPL", "2026-06-10", "102")
	before := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=AAPL&adjust=splits", nil, 200)
	eq(t, "adjusted before archive", before[0].AdjustedClose, "100")
	req[c.StockAccount](t, m, "PUT", "/accounts/"+sole.ID, c.StockAccountInput{Name: "Sole", IsArchived: true}, 200)
	after := req[[]c.StockQuotePoint](t, m, "GET", "/quotes?symbols=AAPL&adjust=splits", nil, 200)
	eq(t, "adjusted after archive", after[0].AdjustedClose, "100")

	// 3. Conflicting active splits on the same date fail explicitly on quote adjustment/backfill instead of multiplying.
	acc1 := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Active1"}, 201)
	acc2 := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Active2"}, 201)
	s1 := demoSplit("MSFT", "2026-06-10", "2")
	s1.AccountID = acc1.ID
	add(t, m, s1)
	s2 := demoSplit("MSFT", "2026-06-10", "3")
	s2.AccountID = acc2.ID
	add(t, m, s2)
	putPrice(t, m, "MSFT", "2026-06-09", "600")
	req[c.ErrorResponse](t, m, "GET", "/quotes?symbols=MSFT&adjust=splits", nil, 400)
}
