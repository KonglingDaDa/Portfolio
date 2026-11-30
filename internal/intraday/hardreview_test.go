package intraday_test

import (
	"net/http"
	"slices"
	"testing"

	c "portfolio/internal/contracts"
)

func TestQuickAmountAndFeeAuthority(t *testing.T) {
	s, database := harness(t)
	if _, err := database.ExecContext(t.Context(), `UPDATE instruments SET default_fee_per_unit = '2.50' WHERE symbol = 'MES'`); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name                    string
		prices                  bool
		fee, net, manualR       string
		wantFee, wantNet, wantR string
	}{
		{"derived", true, "", "", "", "5", "45", "1.8"},
		{"explicit zero fee", true, "0", "", "", "0", "50", "2"},
		{"explicit net with derived R", true, "", "43.21", "", "5", "43.21", "1.7284"},
		{"explicit zero net", true, "1.5", "0", "", "1.5", "0", "0"},
		{"manual R with derived net", true, "", "", "3.25", "5", "45", "3.25"},
		{"no prices", false, "", "43.21", "", "0", "43.21", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "direction": "LONG", "opened_at": "2026-05-05T14:00:00Z", "total_qty": "1"}
			if tc.prices {
				in["avg_entry_price"], in["avg_exit_price"], in["initial_stop_price"] = "100", "110", "95"
			}
			if tc.fee != "" {
				in["total_fees"] = tc.fee
			}
			if tc.net != "" {
				in["net_pnl"] = tc.net
			}
			if tc.manualR != "" {
				in["realized_r"] = tc.manualR
			}
			out := trade(t, s, in)
			equalDecimal(t, "fees", &out.TotalFees, tc.wantFee)
			equalDecimal(t, "net", &out.NetPnL, tc.wantNet)
			if tc.prices {
				equalDecimal(t, "gross", out.GrossPnL, "50")
			}
			if tc.wantR != "" {
				equalDecimal(t, "R", out.RealizedR, tc.wantR)
			} else if out.RealizedR != nil {
				t.Fatalf("unexpected R: %s", out.RealizedR)
			}
		})
	}
	bad := request[c.ErrorResponse](t, s, http.MethodPost, "/trades", map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "direction": "LONG", "opened_at": "2026-05-05T14:00:00Z", "total_qty": "1", "avg_entry_price": "100"}, 400)
	if bad.Error.Code != c.CodeInvalidRequest {
		t.Fatalf("unexpected error: %+v", bad)
	}
}

func TestHistoryPnLSortExactBeforePagination(t *testing.T) {
	s, _ := harness(t)
	add := func(pnl, at, day string) string {
		return trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "direction": "LONG", "net_pnl": pnl, "opened_at": at, "trading_day": day}).ID
	}
	upper := add("9007199254740993", "2026-06-01T18:01:00Z", "2026-06-01")
	lower := add("9007199254740992", "2026-06-02T18:01:00Z", "2026-06-02")
	tieOlder := add("9007199254740993", "2026-06-01T18:00:00Z", "2026-06-01")
	tieNewDay := add("9007199254740993", "2026-05-31T18:00:00Z", "2026-06-03")
	idTie := add("9007199254740993", "2026-06-01T18:01:00Z", "2026-06-01")
	tieLater := add("9007199254740993", "2026-06-01T18:01:00.000000001Z", "2026-06-01")
	near := add("9007199254740993.00000000001", "2026-05-30T18:00:00Z", "2026-05-30")
	base := "/trades?symbol=MES&sort="
	for _, tc := range []struct {
		query string
		want  []string
	}{
		{"NET_PNL_ASC&limit=6", []string{lower, tieNewDay, tieLater, max(upper, idTie), min(upper, idTie), tieOlder}},
		{"NET_PNL_DESC&offset=1&limit=5", []string{tieNewDay, tieLater, max(upper, idTie), min(upper, idTie), tieOlder}},
		{"OPENED_ASC&limit=1", []string{near}},
		{"NET_PNL_DESC&offset=999999", nil},
		{"NET_PNL_DESC&limit=0", nil},
	} {
		out := request[c.HistoryResult](t, s, http.MethodGet, base+tc.query, nil, 200)
		var ids []string
		for _, trade := range out.Trades {
			ids = append(ids, trade.ID)
		}
		if out.Total != 7 || !slices.Equal(ids, tc.want) {
			t.Errorf("%s: total=%d got %v, want %v", tc.query, out.Total, ids, tc.want)
		}
	}
}
