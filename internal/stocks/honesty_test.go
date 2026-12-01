package stocks

import (
	"testing"

	c "portfolio/internal/contracts"
)

func TestMonthlyReturnsRequireCurrentMonthObservation(t *testing.T) {
	m := stockAPI(t, nil, at("2026-12-03"))
	add(t, m, testActivity("DEPOSIT", "2026-11-02", "1000"))
	add(t, m, trade("BUY", "2026-11-02", "AAPL", "2", "100", "-200", "0"))
	putPrice(t, m, "AAPL", "2026-11-30", "110")
	putPrice(t, m, "SPY", "2026-11-30", "500")
	assertUnobserved := func(query string) {
		t.Helper()
		out := req[c.StockPerformance](t, m, "GET", "/performance?date_to=2026-12-01"+query, nil, 200)
		month := out.MonthlyReturns[len(out.MonthlyReturns)-1]
		if month.Month != "2026-12" || month.ReturnPct != nil || month.PnL != nil {
			t.Fatalf("unobserved December %s: %+v", query, month)
		}
		eq(t, "carried valuation remains available", out.Attribution.EndValue, "1020")
		if query == "" {
			eq(t, "November return", out.MonthlyReturns[0].ReturnPct, "2")
			eq(t, "November P&L", out.MonthlyReturns[0].PnL, "20")
		}
	}
	assertUnobserved("")
	assertUnobserved("&date_from=2026-12-01")
	// A benchmark-only close does not observe the portfolio's holdings.
	putPrice(t, m, "SPY", "2026-12-01", "505")
	assertUnobserved("")
	assertUnobserved("&date_from=2026-12-01")
	// An unchanged price really observed in December IS a valid zero return.
	putPrice(t, m, "AAPL", "2026-12-01", "110")
	out := req[c.StockPerformance](t, m, "GET", "/performance?date_to=2026-12-03", nil, 200)
	month := out.MonthlyReturns[len(out.MonthlyReturns)-1]
	eq(t, "observed flat month return", month.ReturnPct, "0")
	eq(t, "observed flat month P&L", month.PnL, "0")
	eq(t, "independent benchmark return", month.SPYReturnPct, "1")
}

func TestMonthlyReturnsObserveActivityWithoutNewClose(t *testing.T) {
	m := stockAPI(t, nil, at("2026-12-03"))
	add(t, m, testActivity("DEPOSIT", "2026-11-30", "1000"))
	add(t, m, trade("BUY", "2026-11-30", "AAPL", "2", "100", "-200", "0"))
	putPrice(t, m, "AAPL", "2026-11-30", "100")
	add(t, m, testActivity("DEPOSIT", "2026-12-01", "500"))
	out := req[c.StockPerformance](t, m, "GET", "/performance?date_from=2026-12-01&date_to=2026-12-01", nil, 200)
	eq(t, "flow-only return", out.MonthlyReturns[0].ReturnPct, "0")
	eq(t, "flow-only P&L", out.MonthlyReturns[0].PnL, "0")
	add(t, m, testActivity("INTEREST", "2026-12-02", "1.5"))
	out = req[c.StockPerformance](t, m, "GET", "/performance?date_from=2026-12-01", nil, 200)
	eq(t, "activity-only return", out.MonthlyReturns[0].ReturnPct, "0.1")
	eq(t, "activity-only P&L", out.MonthlyReturns[0].PnL, "1.5")
}

func TestTaxWithheldByAccountSymbolAndPeriod(t *testing.T) {
	m := stockAPI(t, nil, at("2026-12-03"))
	other := req[c.StockAccount](t, m, "POST", "/accounts", c.StockAccountInput{Name: "Second"}, 201)
	for _, account := range []string{seedAccount, other.ID} {
		deposit := testActivity("DEPOSIT", "2026-11-01", "1000")
		deposit.AccountID = account
		add(t, m, deposit)
		buy := trade("BUY", "2026-11-02", "AAPL", "2", "100", "-200", "0")
		buy.AccountID = account
		add(t, m, buy)
	}
	add(t, m, trade("BUY", "2026-11-02", "MSFT", "1", "100", "-100", "0"))
	income := func(account, symbol, kind, day, amount string) {
		a := testActivity(kind, day, amount)
		a.AccountID, a.Symbol = account, &symbol
		add(t, m, a)
	}
	income(seedAccount, "AAPL", "DIVIDEND", "2026-11-03", "10")
	income(seedAccount, "AAPL", "TAX", "2026-11-03", "-1.25")
	income(seedAccount, "AAPL", "DIVIDEND", "2026-12-01", "20")
	income(seedAccount, "AAPL", "TAX", "2026-12-01", "-2.125")
	income(other.ID, "AAPL", "DIVIDEND", "2026-12-01", "5")
	income(other.ID, "AAPL", "TAX", "2026-12-01", "-0.875")
	add(t, m, trade("DRIP", "2026-12-01", "MSFT", "0.1", "100", "0", "0"))
	income(seedAccount, "MSFT", "TAX", "2026-12-01", "-0.5")
	// A tax on a closed holding still belongs to its symbol; an account-only
	// tax belongs to attribution and must never be allocated to another stock.
	add(t, m, trade("SELL", "2026-12-02", "MSFT", "1.1", "100", "110", "0"))
	income(seedAccount, "MSFT", "TAX", "2026-12-03", "-0.25")
	add(t, m, testActivity("TAX", "2026-12-01", "-3"))
	open := req[[]c.HoldingPosition](t, m, "GET", "/holdings", nil, 200)
	if len(open) != 2 {
		t.Fatalf("open holdings: %+v", open)
	}
	for _, h := range open {
		wantTax, wantIncome := "3.375", "30"
		if h.AccountID == other.ID {
			wantTax, wantIncome = "0.875", "5"
		}
		eq(t, h.AccountID+" withholding", h.TaxWithheld, wantTax)
		eq(t, h.AccountID+" unchanged dividends", h.NetDividends, wantIncome)
	}
	closed := req[[]c.HoldingPosition](t, m, "GET", "/holdings?status=CLOSED", nil, 200)
	if len(closed) != 1 || closed[0].Symbol != "MSFT" {
		t.Fatalf("closed holdings: %+v", closed)
	}
	eq(t, "closed withholding", closed[0].TaxWithheld, "0.75")
	eq(t, "unchanged DRIP dividend", closed[0].NetDividends, "10")
	for _, tc := range []struct{ query, appleTax, dividends, totalTaxes string }{
		{"", "4.25", "45", "8"},
		{"date_from=2026-12-01", "3", "35", "6.75"},
		{"date_from=2026-12-01&account_id=" + seedAccount, "2.125", "30", "5.875"},
	} {
		out := req[c.StockPerformance](t, m, "GET", "/performance?"+tc.query, nil, 200)
		if len(out.Contributions) != 2 || out.Contributions[0].Symbol != "AAPL" || out.Contributions[1].Symbol != "MSFT" {
			t.Fatalf("contributions %s: %+v", tc.query, out.Contributions)
		}
		eq(t, tc.query+" AAPL tax", out.Contributions[0].TaxWithheld, tc.appleTax)
		eq(t, tc.query+" MSFT tax", out.Contributions[1].TaxWithheld, "0.75")
		eq(t, tc.query+" unchanged dividends", out.Attribution.NetDividends, tc.dividends)
		eq(t, tc.query+" unchanged total taxes", out.Attribution.Taxes, tc.totalTaxes)
		for _, row := range out.Contributions {
			if row.Symbol == "MSFT" {
				eq(t, "contribution DRIP", row.NetDividends, "10")
			}
		}
	}
}

func TestLedgerTaxRefundReducesWithholding(t *testing.T) {
	l := newLedger()
	// The existing API accepts withholding charges only. Replay a positive
	// ledger TAX directly to cover refund arithmetic without changing that API.
	for _, sample := range []struct{ symbol, amount string }{{"AAPL", "-1.25"}, {"AAPL", "0.75"}, {"", "-3"}} {
		a := c.StockActivity{StockActivityInput: *testActivity("TAX", "2026-12-01", sample.amount)}
		if sample.symbol != "" {
			a.Symbol = &sample.symbol
		}
		if err := l.apply(a); err != nil {
			t.Fatal(err)
		}
	}
	b := balances(l, appraise(l, nil))
	eq(t, "net symbol withholding", b.contributions["AAPL"].TaxWithheld, "0.5")
	eq(t, "total tax including unallocated", dec(l.taxes), "3.5")
	eq(t, "dividends unchanged", b.contributions["AAPL"].NetDividends, "0")
}
