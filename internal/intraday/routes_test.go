package intraday_test

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

const prefix = c.APIPrefix + "/intraday"
const book = "wb_default_live"

func harness(t *testing.T) (*httptest.Server, *sql.DB) {
	t.Helper()
	dir := t.TempDir()
	sqlDB, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := sqlDB.Close(); err != nil {
			t.Error(err)
		}
	})
	router, closeRouter, err := server.NewRouterWithCleanup(sqlDB, dir)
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
	return s, sqlDB
}

func request[T any](t *testing.T, s *httptest.Server, method, path string, input any, want int) T {
	t.Helper()
	var body io.Reader
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(b)
	}
	r, err := http.NewRequestWithContext(t.Context(), method, s.URL+prefix+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	res, err := s.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != want {
		t.Fatalf("%s %s: got HTTP %d, want %d: %s", method, path, res.StatusCode, want, data)
	}
	var out T
	if want != http.StatusNoContent {
		if err := json.Unmarshal(data, &out); err != nil {
			t.Fatalf("decode %s: %v", data, err)
		}
	}
	return out
}

func trade(t *testing.T, s *httptest.Server, in map[string]any) c.TradeDetail {
	t.Helper()
	out := request[c.TradeSaveResult](t, s, http.MethodPost, "/trades", in, http.StatusCreated)
	if len(out.Trades) != 1 {
		t.Fatalf("Expected one trade, got %d", len(out.Trades))
	}
	return out.Trades[0]
}

func equalDecimal(t *testing.T, what string, got *c.Decimal, want string) {
	t.Helper()
	if got == nil || got.String() != want {
		t.Errorf("%s: got %v, want %s", what, got, want)
	}
}

func TestQuickTradeGoldenAndCRUD(t *testing.T) {
	s, database := harness(t)
	for _, sample := range []struct{ symbol, dir, qty, entry, exit, stop, fees, mult, gross, net, risk, r string }{
		{"MESZ6", "LONG", "4", "7002", "7012", "6990", "5", "5", "200", "195", "240", "0.8125"},
		{"NQH26", "SHORT", "2.5", "18001.25", "17991.25", "18006.25", "0.25", "20", "500", "499.75", "250", "1.999"},
		{"GCM5", "LONG", "1.25", "2654.35", "2655.15", "2654.15", "1.25", "100", "100", "98.75", "25", "3.95"},
	} {
		t.Run(sample.symbol, func(t *testing.T) {
			in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": sample.symbol, "opened_at": "2026-05-12T18:01:00-04:00", "direction": sample.dir,
				"total_qty": sample.qty, "avg_entry_price": sample.entry, "avg_exit_price": sample.exit, "initial_stop_price": sample.stop, "total_fees": sample.fees, "is_manual_r": false, "realized_r": "999"}
			out := trade(t, s, in)
			equalDecimal(t, "multiplier", &out.MultiplierSnapshot, sample.mult)
			equalDecimal(t, "gross", out.GrossPnL, sample.gross)
			equalDecimal(t, "net", &out.NetPnL, sample.net)
			equalDecimal(t, "risk", out.InitialRisk1R, sample.risk)
			equalDecimal(t, "R", out.RealizedR, sample.r)
			if out.IsManualR || out.TradingDay != "2026-05-13" || out.Weekday != 3 || out.OpenedAt.Format(time.RFC3339) != "2026-05-12T22:01:00Z" || out.RawSymbol != sample.symbol || out.ClosedAt == nil {
				t.Fatalf("Trade metadata: %+v", out)
			}
			got := request[c.TradeDetail](t, s, http.MethodGet, "/trades/"+out.ID, nil, 200)
			if got.ID != out.ID || got.RealizedR == nil || got.RealizedR.String() != sample.r || len(got.Executions) != 0 {
				t.Fatalf("Read trade: %+v", got)
			}
		})
	}
	in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MESZ6", "opened_at": "2026-05-19T18:05:00-04:00", "trading_day": "2026-06-07", "direction": "LONG", "grade": "F", "trade_style": "SCALP", "notes_md": "Retest 100%",
		"total_qty": "2", "avg_entry_price": "100", "avg_exit_price": "120", "initial_stop_price": "90", "target_price": "115", "mae_price": "97", "mfe_price": "118", "net_pnl": "47.13", "is_manual_r": true, "realized_r": "2.5", "setup_tags": []string{"Reversal"}}
	manual := trade(t, s, in)
	if !manual.IsManualR || manual.InitialRisk1R != nil || manual.TradingDay != "2026-06-07" || manual.Weekday != 0 {
		t.Fatalf("Manual lock: %+v", manual)
	}
	equalDecimal(t, "manual amount", &manual.NetPnL, "47.13")
	equalDecimal(t, "manual R", manual.RealizedR, "2.5")
	equalDecimal(t, "planned R", manual.PlannedR, "1.5")
	equalDecimal(t, "MAE", manual.MAER, "0.3")
	equalDecimal(t, "MFE", manual.MFER, "1.8")
	const history = "/trades?workbook_id=" + book + "&date_from=2026-06-07&date_to=2026-06-07&symbol=MES&direction=LONG&grade=F&trade_style=SCALP&setup_tag=Reversal&q="
	list := request[c.HistoryResult](t, s, http.MethodGet, history+url.QueryEscape("RETEST 100%"), nil, 200)
	if list.Total != 1 || len(list.Trades) != 1 || list.Trades[0].ID != manual.ID {
		t.Fatalf("Filter: %+v", list)
	}
	page := request[c.HistoryResult](t, s, http.MethodGet, "/trades?limit=1&offset=1", nil, 200)
	if page.Total != 4 || len(page.Trades) != 1 || page.Trades[0].ID == manual.ID {
		t.Fatalf("Page: %+v", page)
	}
	if _, err := database.ExecContext(t.Context(), `UPDATE instruments SET multiplier = '99' WHERE symbol = 'MES'`); err != nil {
		t.Fatal(err)
	}
	in["net_pnl"], in["realized_r"] = "35", "0"
	updated := request[c.TradeSaveResult](t, s, http.MethodPut, "/trades/"+manual.ID, in, 200).Trades[0]
	if updated.ID != manual.ID {
		t.Fatal("PUT changed identity")
	}
	equalDecimal(t, "snapshot after update", &updated.MultiplierSnapshot, "5")
	equalDecimal(t, "manual zero R", updated.RealizedR, "0")
	request[any](t, s, http.MethodDelete, "/trades/"+manual.ID, nil, 204)
	request[c.ErrorResponse](t, s, http.MethodGet, "/trades/"+manual.ID, nil, 404)
	request[c.ErrorResponse](t, s, http.MethodDelete, "/trades/"+manual.ID, nil, 404)
	delete(in, "realized_r")
	request[c.ErrorResponse](t, s, http.MethodPost, "/trades", in, 400)
}

func TestTradingDayWinterSummer(t *testing.T) {
	s, _ := harness(t)
	for _, tc := range []struct {
		at, symbol, day string
		weekday         int
	}{
		{"2026-01-12T22:59:59.999999999Z", "MES", "2026-01-12", 1},
		{"2026-01-12T23:00:00Z", "MES", "2026-01-13", 2},
		{"2026-07-12T21:59:59.999999999Z", "MES", "2026-07-12", 0},
		{"2026-07-12T22:00:00Z", "MES", "2026-07-13", 1},
		{"2026-07-12T22:00:00Z", "AAPL", "2026-07-12", 0},
		{"2026-07-13T04:00:00Z", "SPY", "2026-07-13", 1},
	} {
		out := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": tc.symbol, "opened_at": tc.at, "direction": "LONG", "net_pnl": "0"})
		if out.TradingDay != tc.day || out.Weekday != tc.weekday || out.RealizedR != nil {
			t.Errorf("%s %s: got %s weekday %d; want %s weekday %d, missing R", tc.symbol, tc.at, out.TradingDay, out.Weekday, tc.day, tc.weekday)
		}
	}
}

func TestExecutionGoldenAndPositionFlip(t *testing.T) {
	s, database := harness(t)
	leg := func(h, side, qty, price, fee string) map[string]string {
		l := map[string]string{"executed_at": "2026-11-09T" + h + ":00-05:00", "action": side, "qty": qty, "price": price}
		if fee != "" {
			l["fee"] = fee
		}
		return l
	}
	in := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "initial_stop_price": "6990", "target_price": "7015", "execution_legs": []map[string]string{
		leg("11:00", "SELL", "4", "7012", "2"), leg("10:30", "BUY", "2", "7004", "2"), leg("10:00", "BUY", "2", "7000", "1"),
	}}
	out := trade(t, s, in)
	equalDecimal(t, "MES average entry", out.AvgEntryPrice, "7002")
	equalDecimal(t, "gross", out.GrossPnL, "200")
	equalDecimal(t, "net", &out.NetPnL, "195")
	equalDecimal(t, "risk", out.InitialRisk1R, "100")
	equalDecimal(t, "R", out.RealizedR, "1.95")
	equalDecimal(t, "planned R", out.PlannedR, "1.5")
	got := request[c.TradeDetail](t, s, http.MethodGet, "/trades/"+out.ID, nil, 200)
	if len(got.Executions) != 3 || got.Executions[0].Price.String() != "7000" || got.Executions[1].SortOrder != 1 || got.Executions[2].TradeID != out.ID {
		t.Fatalf("Execution order/identity: %+v", got.Executions)
	}
	var stored string
	if err := database.QueryRowContext(t.Context(), `SELECT executed_at FROM trade_executions WHERE id = ?`, got.Executions[0].ID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(stored, "Z") {
		t.Fatalf("Stored time is not UTC: %s", stored)
	}
	// An edit with both an early scale-out and a later scale-in must still use the first fill.
	in["execution_legs"] = []map[string]string{leg("10:00", "BUY", "2", "7000", "1"), leg("10:15", "SELL", "1", "7007", "1"), leg("10:30", "BUY", "2", "7004", "1"), leg("11:00", "SELL", "3", "7011", "2")}
	updated := request[c.TradeSaveResult](t, s, http.MethodPut, "/trades/"+out.ID, in, 200).Trades[0]
	equalDecimal(t, "edited net", &updated.NetPnL, "155")
	equalDecimal(t, "edited risk", updated.InitialRisk1R, "100")
	equalDecimal(t, "edited R", updated.RealizedR, "1.55")
	in["initial_stop_price"] = "7020"
	in["execution_legs"] = []map[string]string{leg("10:00", "BUY", "2", "7000", "1"), leg("11:00", "SELL", "5", "7010", "5"), leg("11:00", "BUY", "3", "7005", "")}
	result := request[c.TradeSaveResult](t, s, http.MethodPost, "/trades", in, 201)
	if len(result.Trades) != 2 {
		t.Fatalf("Flip generated %d trades", len(result.Trades))
	}
	long, short := result.Trades[0], result.Trades[1]
	if long.Direction != c.DirectionLong || short.Direction != c.DirectionShort || long.ClosedAt == nil || short.ClosedAt == nil || !long.ClosedAt.Equal(short.OpenedAt) || len(long.Executions) != 2 || len(short.Executions) != 2 {
		t.Fatalf("Flip shape: %+v", result)
	}
	equalDecimal(t, "long flip qty", &long.Executions[1].Qty, "2")
	equalDecimal(t, "short flip qty", &short.Executions[0].Qty, "3")
	equalDecimal(t, "long split fee", &long.Executions[1].Fee, "2")
	equalDecimal(t, "short split fee", &short.Executions[0].Fee, "3")
	equalDecimal(t, "default fee", &short.Executions[1].Fee, "2.55")
	equalDecimal(t, "long net", &long.NetPnL, "97")
	equalDecimal(t, "short net", &short.NetPnL, "69.45")
	equalDecimal(t, "flipped short risk (3, not 5)", short.InitialRisk1R, "150")
	equalDecimal(t, "flipped short R", short.RealizedR, "0.463")
	equalDecimal(t, "flipped short planned R", short.PlannedR, "0.5")
	// Entry average is repeating, but the closed gross must not inherit its rounding error.
	in["execution_legs"] = []map[string]string{leg("10:00", "BUY", "1", "1", "0"), leg("10:00", "BUY", "2", "2", "0"), leg("11:00", "SELL", "3", "2", "0")}
	exact := trade(t, s, in)
	equalDecimal(t, "gross using exact notionals", exact.GrossPnL, "5")
	in["execution_legs"] = []map[string]string{leg("10:00", "BUY", "0", "1", "0")}
	request[c.ErrorResponse](t, s, http.MethodPost, "/trades", in, 400)
}
