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

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/settings"
)

const seedAccount = "acc_us_main"

func stockAPI(t *testing.T, provider quoteProvider, now time.Time) *http.ServeMux {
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
	if provider == nil {
		provider = publicQuotes()
	}
	// Distinct creation instants establish stable ordering for tied event times.
	var counter atomic.Int64
	s := service{db: d, provider: provider, now: func() time.Time { return now.Add(time.Duration(counter.Add(1))) }}
	mux := http.NewServeMux()
	s.register(mux)
	settings.RegisterRoutes(mux, d, dir)
	return mux
}
func req[T any](t *testing.T, mux http.Handler, method, path string, in any, code int) T {
	t.Helper()
	var body string
	if in != nil {
		switch v := in.(type) {
		case string:
			body = v
		default:
			encoded, err := json.Marshal(in)
			if err != nil {
				t.Fatal(err)
			}
			body = string(encoded)
		}
	}
	r := httptest.NewRequest(method, prefix+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != code {
		t.Fatalf("%s %s: %d, want %d: %s", method, path, w.Code, code, w.Body.String())
	}
	var out T
	if code != 204 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return out
}
func d(v string) c.Decimal { return dec(decimal.RequireFromString(v)) }
func eq(t *testing.T, label string, got any, want string) {
	t.Helper()
	switch v := got.(type) {
	case c.Decimal:
		if v.Equal(d(want).Decimal) {
			return
		}
	case *c.Decimal:
		if v != nil && v.Equal(d(want).Decimal) {
			return
		}
	}
	t.Errorf("%s = %v, want %s", label, got, want)
}
func at(v string) time.Time {
	tt, err := time.Parse(time.DateOnly, v)
	if err != nil {
		panic(err)
	}
	return tt.Add(14 * time.Hour)
}
func testActivity(kind, day, net string) *c.StockActivityInput {
	return &c.StockActivityInput{AccountID: seedAccount, ActivityType: c.StockActivityType(kind), OccurredAt: at(day), NetAmount: d(net)}
}
func trade(kind, day, ticker, qty, price, net, fee string) *c.StockActivityInput {
	a := testActivity(kind, day, net)
	a.Symbol = &ticker
	q, p := d(qty), d(price)
	a.Qty, a.Price = &q, &p
	a.Fee = d(fee)
	return a
}
func add(t *testing.T, m http.Handler, a *c.StockActivityInput) c.StockActivity {
	return req[c.StockActivity](t, m, "POST", "/activities", a, 201)
}
func putPrice(t *testing.T, m http.Handler, sym, date, price string) c.StockQuote {
	return req[c.StockQuote](t, m, "PUT", "/quotes/"+sym, c.StockQuoteInput{QuoteDate: date, ClosePrice: d(price), Currency: "USD"}, 200)
}

func TestPortfolioCashFIFOAndReturns(t *testing.T) {
	mux := stockAPI(t, nil, at("2026-01-08"))
	add(t, mux, testActivity("DEPOSIT", "2026-01-01", "10000"))
	first := add(t, mux, trade("BUY", "2026-01-02", "TEST", "10", "200", "-2005", "5"))
	putPrice(t, mux, "TEST", "2026-01-02", "200")
	s := testActivity("SPLIT", "2026-01-03", "0")
	symbol := "TEST"
	ratio := d("2")
	s.Symbol, s.SplitRatio = &symbol, &ratio
	add(t, mux, s)
	cut := req[[]c.HoldingPosition](t, mux, "GET", "/holdings", nil, 200)[0]
	eq(t, "split qty", cut.Qty, "20")
	eq(t, "split basis", cut.CostBasis, "2005")
	eq(t, "split quote", cut.LatestPrice, "100")
	eq(t, "split cost", cut.AvgCost, "100.25")
	second := add(t, mux, trade("BUY", "2026-01-04", "TEST", "5", "110", "-551.01", "1"))
	sale := add(t, mux, trade("SELL", "2026-01-05", "TEST", "22", "120", "2638.99", "1"))
	dividend := testActivity("DIVIDEND", "2026-01-06", "20")
	dividend.Symbol = &symbol
	add(t, mux, dividend)
	putPrice(t, mux, "TEST", "2026-01-07", "125")
	putPrice(t, mux, "SPY", "2026-01-01", "100")
	putPrice(t, mux, "SPY", "2026-01-07", "110")
	putPrice(t, mux, "QQQ", "2026-01-01", "200")
	putPrice(t, mux, "QQQ", "2026-01-07", "220")
	req[c.StockPositionPlan](t, mux, "PUT", "/accounts/"+seedAccount+"/position-plans/TEST", `{"stop_price":"100","target_price":"150","notes_md":"size small"}`, 200)
	open := req[[]c.HoldingPosition](t, mux, "GET", "/holdings?status=OPEN", nil, 200)
	if len(open) != 1 || len(open[0].Lots) != 1 || open[0].Lots[0].OpenActivityID != second.ID || open[0].Quote == nil || open[0].Quote.Source != c.QuoteSourceManual || open[0].Plan == nil {
		t.Fatalf("holdings: %+v", open)
	}
	h := open[0]
	eq(t, "qty", h.Qty, "3")
	eq(t, "remaining cost", h.CostBasis, "330.606")
	eq(t, "unit cost", h.AvgCost, "110.202")
	eq(t, "realized", h.RealizedPnL, "413.586")
	eq(t, "market", h.MarketValue, "375")
	eq(t, "unrealized", h.UnrealizedPnL, "44.394")
	eq(t, "net dividends", h.NetDividends, "20")
	eq(t, "stop distance", h.StopDistancePct, "20")
	eq(t, "target distance", h.TargetDistancePct, "20")
	req[c.ErrorResponse](t, mux, "POST", "/activities", trade("SELL", "2026-01-06", "TEST", "4", "120", "480", "0"), 400)
	req[c.ErrorResponse](t, mux, "DELETE", "/activities/"+first.ID, nil, 400)
	overview := req[c.StockOverview](t, mux, "GET", "/overview", nil, 200)
	eq(t, "cash", overview.Cash, "10102.98")
	eq(t, "net worth", overview.NetWorth, "10477.98")
	eq(t, "total return $", overview.TotalPnL, "477.98")
	eq(t, "last observed day P&L", overview.DayPnL, "75")
	eq(t, "SPY", overview.Equity[len(overview.Equity)-1].SPYReturnPct, "10")
	eq(t, "QQQ", overview.Equity[len(overview.Equity)-1].QQQReturnPct, "10")
	if len(overview.Allocations) != 3 || len(overview.Warnings) != 0 {
		t.Fatalf("allocations: %+v", overview)
	}
	perf := req[c.StockPerformance](t, mux, "GET", "/performance", nil, 200)
	if perf.TWR == nil || perf.TWR.Round(8).String() != "4.7798" || perf.IRR == nil || perf.MaxDrawdownPct == nil || len(perf.MonthlyDividends) != 1 || len(perf.Contributions) != 1 {
		t.Fatalf("performance: %+v", perf)
	}
	eq(t, "net deposits", perf.Attribution.NetDeposits, "10000")
	eq(t, "fee", perf.Attribution.Fees, "7")
	eq(t, "capital gains", perf.Attribution.CapitalGains, "464.98")
	eq(t, "month dividends", perf.MonthlyDividends[0].NetDividends, "20")
	page := req[c.StockActivityPage](t, mux, "GET", "/activities?activity_type=SELL&limit=1", nil, 200)
	if page.Total != 1 || page.Activities[0].ID != sale.ID {
		t.Fatalf("sales: %+v", page)
	}
	add(t, mux, trade("SELL", "2026-01-08", "TEST", "3", "125", "375", "0"))
	closed := req[[]c.HoldingPosition](t, mux, "GET", "/holdings?status=CLOSED", nil, 200)
	if len(closed) != 1 || closed[0].Symbol != "TEST" || closed[0].Status != c.HoldingStatusClosed || len(closed[0].Lots) != 2 {
		t.Fatalf("closed: %+v", closed)
	}
	eq(t, "closed realized", closed[0].RealizedPnL, "457.98")
}

func TestPortfolioExternalFlowsAndIRR(t *testing.T) {
	mux := stockAPI(t, nil, at("2026-12-31"))
	add(t, mux, testActivity("DEPOSIT", "2026-01-01", "1000"))
	add(t, mux, trade("BUY", "2026-01-01", "AAPL", "10", "100", "-1000", "0"))
	putPrice(t, mux, "AAPL", "2026-01-01", "100")
	putPrice(t, mux, "AAPL", "2026-02-01", "120")
	add(t, mux, testActivity("DEPOSIT", "2026-02-02", "1200"))
	putPrice(t, mux, "AAPL", "2026-02-02", "96")
	add(t, mux, testActivity("WITHDRAWAL", "2026-03-01", "-1200"))
	putPrice(t, mux, "AAPL", "2026-03-02", "120")
	perf := req[c.StockPerformance](t, mux, "GET", "/performance?date_to=2026-03-02", nil, 200)
	// +20%, then -10% on $2400; withdraw $1200 and gain +25% on $960.
	eq(t, "time weighted", perf.TWR, "35")
	eq(t, "max drawdown", perf.MaxDrawdownPct, "10")
	eq(t, "opening", perf.Attribution.StartValue, "0")
	eq(t, "ending", perf.Attribution.EndValue, "1200")
	eq(t, "flows", perf.Attribution.NetDeposits, "1000")
	if len(perf.MonthlyReturns) != 3 || perf.IRR == nil || perf.IRR.String() == "35" {
		t.Fatalf("performance: %+v", perf)
	}
	eq(t, "February return", perf.MonthlyReturns[1].ReturnPct, "8")
	f := []datedFlow{{"2025-01-01", d("-1000").Decimal}, {"2026-01-01", d("1100").Decimal}}
	eq(t, "annualized 365-day IRR", xirr(t.Context(), f), "10")
	f = []datedFlow{{"2026-01-01", d("-100").Decimal}, {"2026-01-02", d("105").Decimal}}
	want := powDays(d("1.05").Decimal, 365).Sub(one).Mul(hundred).Round(8)
	got := xirr(t.Context(), f)
	if got == nil || !got.Equal(want) {
		t.Fatalf("one-day annualized IRR = %v, want %s", got, want)
	}
	ambiguous := []datedFlow{{"2026-01-01", d("-0.9999").Decimal}, {"2026-01-02", d("2").Decimal}, {"2026-01-03", d("-1").Decimal}}
	if got := xirr(t.Context(), ambiguous); got != nil {
		t.Fatalf("ambiguous IRR selected a root: %s", got)
	}
}

func TestActivityEditsAndReinvestedDividend(t *testing.T) {
	mux := stockAPI(t, nil, at("2026-01-08"))
	add(t, mux, testActivity("DEPOSIT", "2026-01-01", "100"))
	add(t, mux, trade("BUY", "2026-01-02", "QQQ", "3", "3.33", "-10", "0"))
	add(t, mux, trade("DRIP", "2026-01-03", "QQQ", "1", "4", "0", "0"))
	add(t, mux, trade("SELL", "2026-01-04", "QQQ", "1", "4", "4", "0"))
	add(t, mux, trade("SELL", "2026-01-04", "QQQ", "1", "4", "4", "0"))
	add(t, mux, trade("SELL", "2026-01-04", "QQQ", "1", "4", "4", "0"))
	tax := add(t, mux, testActivity("TAX", "2026-01-05", "-1.15"))
	add(t, mux, testActivity("INTEREST", "2026-01-06", "0.25"))
	fee := add(t, mux, testActivity("FEE", "2026-01-07", "-1"))
	req[c.StockActivity](t, mux, "PUT", "/activities/"+fee.ID, testActivity("FEE", "2026-01-07", "-0.50"), 200)
	req[c.ErrorResponse](t, mux, "POST", "/activities", `{"account_id":"acc_us_main","activity_type":"SPLIT","symbol":"QQQ","occurred_at":"2026-01-07T10:00:00Z","split_ratio":"2"}`, 400)
	h := req[[]c.HoldingPosition](t, mux, "GET", "/holdings", nil, 200)[0]
	eq(t, "FIFO realized without tail drift", h.RealizedPnL, "2")
	eq(t, "DRIP basis", h.CostBasis, "4")
	eq(t, "DRIP dividend", h.NetDividends, "4")
	perf := req[c.StockPerformance](t, mux, "GET", "/performance", nil, 200)
	eq(t, "waterfall end", perf.Attribution.EndValue, "104.60")
	eq(t, "waterfall tax", perf.Attribution.Taxes, "1.15")
	eq(t, "waterfall fee", perf.Attribution.Fees, "0.50")
	eq(t, "waterfall interest", perf.Attribution.Interest, "0.25")
	eq(t, "waterfall capital gains", perf.Attribution.CapitalGains, "2")
	req[struct{}](t, mux, "DELETE", "/activities/"+tax.ID, nil, 204)
	overview := req[c.StockOverview](t, mux, "GET", "/overview", nil, 200)
	eq(t, "edited exact cash", overview.Cash, "101.75")
}

func TestCSVPreviewCommitAndRollback(t *testing.T) {
	mux := stockAPI(t, nil, at("2026-01-08"))
	account := req[c.StockAccount](t, mux, "POST", "/accounts", `{"name":"Broker","currency":"USD"}`, 201)
	req[c.StockAccount](t, mux, "PUT", "/accounts/"+account.ID, `{"name":"Renamed","currency":"USD"}`, 200)
	accounts := req[[]c.StockAccount](t, mux, "GET", "/accounts", nil, 200)
	if len(accounts) != 2 {
		t.Fatal(accounts)
	}
	csv := c.StockCSVImportInput{AccountID: account.ID, Filename: "fixture.csv", SourceFormat: c.CSVSourceFormatCustom, CSV: "Type,Date,Ticker,Quantity,Close,Net,Ratio\nDEPOSIT,2026-01-01,,,,100,\nBUY,2026-01-02,XYZ,3,33.33,-99.99,\nSPLIT,2026-01-03,XYZ,,,0,0.5\nSELL,2026-01-04,XYZ,-0.5,70,35,\n", ColumnMapping: map[string]string{"price": "Close"}}
	preview := req[c.StockCSVImportPreview](t, mux, "POST", "/imports/preview", csv, 200)
	if len(preview.Activities) != 4 || len(preview.Issues) != 0 || preview.RowCount != 4 {
		t.Fatalf("preview: %+v", preview)
	}
	eq(t, "preview net", preview.NetAmount, "35.01")
	page := req[c.StockActivityPage](t, mux, "GET", "/activities?account_id="+account.ID, nil, 200)
	if page.Total != 0 {
		t.Fatal("preview persisted activities")
	}
	batch := req[c.StockCSVImportCommit](t, mux, "POST", "/imports/commit", csv, 201)
	if batch.ActivityCount != 4 || batch.Duplicate || batch.Batch.Domain != c.ImportDomainStock {
		t.Fatal(batch)
	}
	dup := req[c.StockCSVImportCommit](t, mux, "POST", "/imports/commit", csv, 200)
	if !dup.Duplicate || dup.Batch.ID != batch.Batch.ID {
		t.Fatal(dup)
	}
	h := req[[]c.HoldingPosition](t, mux, "GET", "/holdings?account_id="+account.ID, nil, 200)[0]
	eq(t, "reversed split quantity", h.Qty, "1")
	eq(t, "remaining cost", h.CostBasis, "66.66")
	eq(t, "fallback close", h.LatestPrice, "70")
	bad := csv
	bad.CSV = strings.Replace(csv.CSV, "-0.5,70", "-20,70", 1)
	p := req[c.StockCSVImportPreview](t, mux, "POST", "/imports/preview", bad, 200)
	if len(p.Issues) != 1 || p.Issues[0].Row != 5 || p.Issues[0].Code != "INSUFFICIENT_INVENTORY" {
		t.Fatalf("bad import: %+v", p)
	}
	req[c.ErrorResponse](t, mux, "POST", "/imports/commit", bad, 400)
	batches := req[[]c.ImportBatch](t, mux, "GET", "/import-batches", nil, 200)
	if len(batches) != 1 {
		t.Fatal(batches)
	}
	deleted := req[c.StockCSVImportRollback](t, mux, "DELETE", "/import-batches/"+batch.Batch.ID, nil, 200)
	if deleted.DeletedActivities != 4 {
		t.Fatal(deleted)
	}
	page = req[c.StockActivityPage](t, mux, "GET", "/activities?account_id="+account.ID, nil, 200)
	if page.Total != 0 {
		t.Fatal(page)
	}
}

func TestPublicQuoteRefreshAndOfflineCache(t *testing.T) {
	var offline atomic.Bool
	var yahoo, stooq atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/yahoo/") {
			yahoo.Add(1)
			if offline.Load() || strings.HasSuffix(r.URL.Path, "/QQQ") {
				http.Error(w, "rate limited", 429)
				return
			}
			at := at("2026-01-06").Unix()
			fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"currency":"USD","gmtoffset":-18000},"timestamp":[%d,%d],"indicators":{"quote":[{"close":[101.23,null]}]}}]}}`, at, at+86400)
			return
		}
		stooq.Add(1)
		if offline.Load() {
			http.Error(w, "unavailable", 503)
			return
		}
		if r.URL.Query().Get("s") != "qqq.us" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, "Date,Open,High,Low,Close,Volume\n2026-01-06,200,201,199,200.01,123\n2026-01-07,210,211,209,210.02,456\n")
	}))
	defer provider.Close()
	now := at("2026-01-08")
	p := publicProvider{client: provider.Client(), yahoo: provider.URL + "/yahoo/", stooq: provider.URL + "/stooq", now: func() time.Time { return now }}
	mux := stockAPI(t, p, now)
	ask := c.QuoteRefreshRequest{Symbols: []string{"spy", "QQQ", "SPY"}}
	result := req[c.QuoteRefresh](t, mux, "POST", "/quotes/refresh", ask, 200).Results
	if len(result) != 2 || result[0].Quote.Source != c.QuoteSourceYahoo || result[1].Quote.Source != c.QuoteSourceStooq || result[0].UsedCache || result[1].UsedCache || yahoo.Load() != 2 || stooq.Load() != 1 {
		t.Fatalf("refresh: %+v", result)
	}
	eq(t, "Yahoo close", result[0].Quote.ClosePrice, "101.23")
	eq(t, "Stooq close", result[1].Quote.ClosePrice, "210.02")
	putPrice(t, mux, "SPY", "2026-01-06", "99.75")
	kept := req[c.QuoteRefresh](t, mux, "POST", "/quotes/refresh", c.QuoteRefreshRequest{Symbols: []string{"SPY"}}, 200).Results[0]
	if !kept.UsedCache || kept.Quote.Source != c.QuoteSourceManual {
		t.Fatalf("refresh overwrote manual quote: %+v", kept)
	}
	offline.Store(true)
	provider.Close()
	offlineResult := req[c.QuoteRefresh](t, mux, "POST", "/quotes/refresh", c.QuoteRefreshRequest{Symbols: []string{"SPY", "NVDA"}}, 200).Results
	if !offlineResult[0].UsedCache || offlineResult[0].Quote.Source != c.QuoteSourceManual || offlineResult[0].Error == nil || offlineResult[1].UsedCache || offlineResult[1].Error == nil || offlineResult[1].Quote != nil {
		t.Fatalf("offline: %+v", offlineResult)
	}
	eq(t, "offline stored price", offlineResult[0].Quote.ClosePrice, "99.75")
}
