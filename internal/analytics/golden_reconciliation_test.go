package analytics_test

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

func TestGoldenLedgerQuarterMonthsDisciplineAndDimensions(t *testing.T) {
	state := t.TempDir()
	database, err := db.Open(state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := database.Close(); err != nil {
			t.Error(err)
		}
	})
	router, closeRouter, err := server.NewRouterWithCleanup(database, state)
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
	live := api[c.Workbook](t, s, "POST", "/journal/workbooks", c.WorkbookInput{Name: "Golden LIVE", Kind: c.WorkbookKindLive, IncludeInStats: true}, 201)
	sim := api[c.Workbook](t, s, "POST", "/journal/workbooks", c.WorkbookInput{Name: "Golden SIM", Kind: c.WorkbookKindSim, IncludeInStats: false}, 201)
	type row struct{ symbol, at, net, r, grade, style, setup string }
	ledger := []row{
		{"MES", "2026-10-30T09:30:00.123456789-04:00", "100.125", "1.25", "A", "SWING", "Pullback"},
		{"NQ", "2026-10-30T13:00:00.123456790-04:00", "-400.25", "-2", "F", "SWING", "Reversal"},
		{"MES", "2026-10-31T10:00:00-04:00", "25.125", "", "A", "SWING", ""},
		{"MES", "2026-11-01T01:30:00.123456789-04:00", "40", "0.5", "A", "SWING", "Pullback"},
		{"NQ", "2026-11-01T01:30:00.123456789-05:00", "-600", "-3", "F", "SWING", "Reversal"},
		{"MES", "2026-11-02T15:30:00-05:00", "90", "1.5", "A", "SCALP", "Pullback"},
		{"NQ", "2026-11-03T13:00:00-05:00", "-5", "", "A", "SWING", ""},
		{"MES", "2026-11-04T10:00:00-05:00", "0", "0", "A", "SWING", "Pullback"},
	}
	excludedUSD, excludedR := decimal.Zero, decimal.Zero
	var previousFold c.TradeDetail
	for i, row := range ledger {
		in := quick(live.ID, row.symbol, "LONG", row.at, row.net, row.r, row.grade, row.style)
		// One setup per trade makes this a partition. Multi-tag setup attribution is
		// intentionally overlapping and is tested separately in routes_test.go.
		if row.setup != "" {
			in["setup_tags"] = []string{row.setup}
		}
		tr := post(t, s, in)
		if row.r == "" && (tr.RealizedR != nil || tr.InitialStopPrice != nil) {
			t.Fatal("missing R became zero or acquired a stop")
		}
		if i == 3 {
			previousFold = tr
		}
		if i == 4 && tr.OpenedAt.Sub(previousFold.OpenedAt).Hours() != 1 {
			t.Fatal("DST fold timestamps collapsed")
		}
		if row.grade == "F" || row.style == "SCALP" {
			excludedUSD = excludedUSD.Add(decimal.RequireFromString(row.net))
			if row.r != "" {
				excludedR = excludedR.Add(decimal.RequireFromString(row.r))
			}
		}
		in["workbook_id"], in["net_pnl"], in["realized_r"] = sim.ID, "999999.123456789", "9999"
		post(t, s, in)
	}
	// Both F days are backed by computed red-line breaches, not merely labels.
	for _, day := range []string{"2026-10-30", "2026-11-01"} {
		daily := api[c.DailyReview](t, s, "GET", "/journal/workbooks/"+live.ID+"/days/"+day, nil, 200)
		breached := false
		for _, line := range daily.Discipline.RedLines {
			if line.Key == c.RedLineKeymaxsingleloss && line.Status == c.DisciplineStatusBreached {
				breached = true
			}
		}
		if daily.Discipline.SuggestedGrade != c.GradeF || !breached {
			t.Fatalf("%s did not trigger single-loss red line: %+v", day, daily.Discipline)
		}
	}
	for _, tc := range []struct {
		unit, total, oct, nov, mean string
		excluded                    decimal.Decimal
		count                       int
	}{
		{"%24", "-750", "-275", "-475", "-93.75", excludedUSD, 8},
		{"R", "-1.75", "-0.75", "-1", "-0.291666666666666666666667", excludedR, 6},
	} {
		t.Run(tc.unit, func(t *testing.T) {
			quarter := get[c.Overview](t, s, "/overview?date_from=2026-10-01&date_to=2026-12-31&unit="+tc.unit)
			october := get[c.Overview](t, s, "/overview?date_from=2026-10-01&date_to=2026-10-31&unit="+tc.unit)
			november := get[c.Overview](t, s, "/overview?date_from=2026-11-01&date_to=2026-11-30&unit="+tc.unit)
			if quarter.KPIs.TradeCount != 8 || quarter.KPIs.ValidRCount != 6 || quarter.KPIs.MissingRCount != 2 {
				t.Fatalf("quarter sample denominator: %+v", quarter.KPIs)
			}
			verifyDecimal(t, "quarter", &quarter.KPIs.NetPnL, tc.total)
			verifyDecimal(t, "October", &october.KPIs.NetPnL, tc.oct)
			verifyDecimal(t, "November", &november.KPIs.NetPnL, tc.nov)
			verifyDecimal(t, "mean (null excluded)", quarter.KPIs.Expectancy, tc.mean)
			if !october.KPIs.NetPnL.Add(november.KPIs.NetPnL.Decimal).Equal(quarter.KPIs.NetPnL.Decimal) {
				t.Fatal("quarter != sum of months")
			}
			if october.KPIs.ValidRCount+november.KPIs.ValidRCount != quarter.KPIs.ValidRCount {
				t.Fatal("valid R denominators do not add")
			}
			verifyDecimal(t, "missing-R money", &quarter.KPIs.MissingRNetPnL, "20.125")
			if len(quarter.Equity) != tc.count {
				t.Fatalf("equity sample count=%d", len(quarter.Equity))
			}
			running, filtered := decimal.Zero, decimal.Zero
			for _, point := range quarter.Equity {
				running = running.Add(point.TradeValue.Decimal)
				if !point.Excluded {
					filtered = filtered.Add(point.TradeValue.Decimal)
				}
				if !point.Actual.Equal(running) || !point.Filtered.Equal(filtered) {
					t.Fatalf("curve prefix does not reconcile: %+v", point)
				}
			}
			if !running.Sub(filtered).Equal(tc.excluded) {
				t.Fatalf("curve gap %s != excluded trades %s", running.Sub(filtered), tc.excluded)
			}
			for _, dimension := range []string{"SYMBOL", "SETUP", "TRADE_STYLE", "SESSION"} {
				breakdown := get[c.DimensionBreakdown](t, s, "/breakdown?date_from=2026-10-01&date_to=2026-12-31&dimension="+dimension+"&unit="+tc.unit)
				sum, count := decimal.Zero, 0
				for _, bucket := range breakdown.Buckets {
					sum = sum.Add(bucket.NetPnL.Decimal)
					count += bucket.TradeCount
				}
				if count != tc.count || !sum.Equal(quarter.KPIs.NetPnL.Decimal) {
					t.Fatalf("%s attribution: %d/%s want %d/%s", dimension, count, sum, tc.count, quarter.KPIs.NetPnL.String())
				}
			}
			scoped := get[c.Overview](t, s, "/overview?workbook_id="+live.ID+"&unit="+tc.unit)
			a, _ := json.Marshal(quarter)
			b, _ := json.Marshal(scoped)
			if !bytes.Equal(a, b) {
				t.Fatal("SIM rows leaked into default merged LIVE scope")
			}
		})
	}
	var violated int
	violationNet := decimal.Zero
	for _, month := range []string{"2026-10", "2026-11"} {
		calendar := get[c.CalendarMonth](t, s, "/calendar?month="+month)
		violated += calendar.ViolatedDays
		violationNet = violationNet.Add(calendar.ViolatedNetPnL.Decimal)
	}
	if violated != 2 || violationNet.String() != "-860.125" {
		t.Fatalf("calendar F-day reconciliation: %d / %s", violated, violationNet)
	}
	// The SIM ledger really exists, but appears only with an explicit workbook scope.
	simulation := get[c.Overview](t, s, "/overview?workbook_id="+sim.ID)
	if simulation.KPIs.TradeCount != 8 || simulation.KPIs.NetPnL.String() != "7999992.987654312" {
		t.Fatalf("SIM fixture missing: %+v", simulation.KPIs)
	}
}
