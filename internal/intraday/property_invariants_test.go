package intraday_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/shopspring/decimal"
	"pgregory.net/rapid"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

// Every generated ledger crosses the public JSON/router/storage boundary. The
// oracle uses cash notionals and the first fill, never the production calculator.
func TestPropertyIntradayAccounting(t *testing.T) {
	root := t.TempDir()
	rapid.Check(t, func(rt *rapid.T) {
		state, err := os.MkdirTemp(root, "ledger-")
		if err != nil {
			rt.Fatal(err)
		}
		defer os.RemoveAll(state)
		database, err := db.Open(state)
		if err != nil {
			rt.Fatal(err)
		}
		defer database.Close()
		router, cleanup, err := server.NewRouterWithCleanup(database, state)
		if err != nil {
			rt.Fatal(err)
		}
		defer cleanup()
		call := func(method, path string, in, out any, status int) {
			rt.Helper()
			payload, err := json.Marshal(in)
			if err != nil {
				rt.Fatal(err)
			}
			req := httptest.NewRequest(method, "http://127.0.0.1/api/v1"+path, bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != status {
				rt.Fatalf("%s %s: %d, want %d: %s", method, path, w.Code, status, w.Body.String())
			}
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				rt.Fatal(err)
			}
		}
		draw := func(label string, min, max int) decimal.Decimal {
			return decimal.NewFromInt(int64(rapid.IntRange(min, max).Draw(rt, label)))
		}
		multiplier := draw("multiplier-quarters", 1, 400).Div(decimal.NewFromInt(4))
		fee := draw("fee-cents", 0, 199).Shift(-2)
		var instrument c.Instrument
		call("POST", "/settings/instruments", map[string]any{"symbol": "PROP", "name": "Property contract", "asset_class": "FUTURES", "root_symbol": "PROP", "multiplier": multiplier.String(), "tick_size": "0.25", "default_fee_per_unit": fee.String(), "currency": "USD", "is_active": true}, &instrument, 201)
		total := decimal.Zero
		count := 0
		groups := rapid.IntRange(2, 7).Draw(rt, "groups")
		for i := 0; i < groups; i++ {
			qty := draw("first-qty", 2, 8)
			entry := draw("entry-ticks", 400, 2000).Div(decimal.NewFromInt(4))
			distance := draw("stop-ticks", 1, 30).Div(decimal.NewFromInt(4))
			move := draw("exit-ticks", -20, 30).Div(decimal.NewFromInt(4))
			short := rapid.Bool().Draw(rt, "short")
			sign, direction, openSide, closeSide := decimal.NewFromInt(1), "LONG", "BUY", "SELL"
			if short {
				sign, direction, openSide, closeSide = decimal.NewFromInt(-1), "SHORT", "SELL", "BUY"
			}
			stop := entry.Sub(distance.Mul(sign))
			// Include both DST folds and preserve nonzero nanoseconds through a notes edit.
			timestamp := rapid.SampledFrom([]string{"2026-11-01T01:30:00.123456789-04:00", "2026-11-01T01:30:00.123456789-05:00", "2026-03-08T03:00:00.000000001-04:00"}).Draw(rt, "timestamp")
			base, err := time.Parse(time.RFC3339Nano, timestamp)
			if err != nil {
				rt.Fatal(err)
			}
			in := map[string]any{"workbook_id": book, "symbol": "PROP", "direction": direction, "initial_stop_price": stop.String(), "notes_md": "original"}
			var wants, risks []decimal.Decimal
			quickMode := i == 0 || (i > 1 && rapid.Bool().Draw(rt, "quick"))
			if quickMode {
				in["mode"], in["opened_at"], in["total_qty"], in["avg_entry_price"], in["avg_exit_price"] = "QUICK", timestamp, qty.String(), entry.String(), entry.Add(move).String()
				want := move.Mul(sign).Mul(qty).Mul(multiplier).Sub(qty.Mul(decimal.NewFromInt(2)).Mul(fee))
				if rapid.Bool().Draw(rt, "manual-net") {
					want = draw("manual-cents", -50000, 50000).Shift(-2)
					in["net_pnl"] = want.String()
				}
				wants = []decimal.Decimal{want}
				risks = []decimal.Decimal{distance.Mul(qty).Mul(multiplier)}
			} else {
				add := draw("added-qty", 1, 12)
				cut := draw("early-exit-qty", 1, int(qty.IntPart())-1)
				again := draw("reopen-qty", 1, 5)
				leg := func(n int, side string, q, p decimal.Decimal) map[string]string {
					return map[string]string{"executed_at": base.Add(time.Duration(n) * time.Minute).Format(time.RFC3339Nano), "action": side, "qty": q.String(), "price": p.String()}
				}
				// Scale out, scale in, flatten, reopen the opposite direction, flatten.
				exit := entry.Add(move)
				addedPrice := entry.Add(sign)
				in["mode"] = "EXECUTIONS"
				in["execution_legs"] = []map[string]string{leg(0, openSide, qty, entry), leg(1, closeSide, cut, exit), leg(2, openSide, add, addedPrice), leg(3, closeSide, qty.Sub(cut).Add(add), exit), leg(4, closeSide, again, entry), leg(5, openSide, again, exit)}
				gross := exit.Mul(qty.Add(add)).Sub(entry.Mul(qty)).Sub(addedPrice.Mul(add)).Mul(sign).Mul(multiplier)
				wants = []decimal.Decimal{gross.Sub(qty.Add(add).Mul(decimal.NewFromInt(2)).Mul(fee)), move.Mul(sign.Neg()).Mul(again).Mul(multiplier).Sub(again.Mul(decimal.NewFromInt(2)).Mul(fee))}
				risks = []decimal.Decimal{distance.Mul(qty).Mul(multiplier), distance.Mul(again).Mul(multiplier)}
			}
			var saved c.TradeSaveResult
			call("POST", "/intraday/trades", in, &saved, 201)
			if len(saved.Trades) != len(wants) {
				rt.Fatalf("flat-to-flat count=%d want %d", len(saved.Trades), len(wants))
			}
			for j, tr := range saved.Trades {
				if tr.ClosedAt == nil || tr.InitialRisk1R == nil || !tr.InitialRisk1R.Equal(risks[j]) || !tr.NetPnL.Equal(wants[j]) {
					rt.Fatalf("trade %d: net=%s risk=%v want net=%s risk=%s", j, tr.NetPnL.String(), tr.InitialRisk1R, wants[j], risks[j])
				}
				if quickMode && !tr.TotalFees.Equal(qty.Mul(decimal.NewFromInt(2)).Mul(fee)) {
					rt.Fatalf("default round-trip fee: %s", tr.TotalFees.String())
				}
				// Full PUT, like the historical editor: retain raw precision and trading day.
				edit := map[string]any{"mode": in["mode"], "workbook_id": book, "symbol": "PROP", "direction": tr.Direction, "opened_at": tr.OpenedAt, "closed_at": tr.ClosedAt, "trading_day": tr.TradingDay, "initial_stop_price": tr.InitialStopPrice, "notes_md": fmt.Sprintf("edited %d/%d", i, j)}
				if quickMode {
					edit["total_qty"], edit["avg_entry_price"], edit["avg_exit_price"] = tr.TotalQty, tr.AvgEntryPrice, tr.AvgExitPrice
					if net, ok := in["net_pnl"]; ok {
						edit["net_pnl"] = net
					}
				} else {
					legs := make([]c.ExecutionLeg, 0, len(tr.Executions))
					for _, fill := range tr.Executions {
						legs = append(legs, c.ExecutionLeg{ExecutedAt: fill.ExecutedAt, Action: fill.Action, Qty: fill.Qty, Price: fill.Price, Fee: &fill.Fee})
					}
					edit["execution_legs"] = legs
				}
				var updated c.TradeSaveResult
				call(http.MethodPut, "/intraday/trades/"+tr.ID, edit, &updated, 200)
				if len(updated.Trades) != 1 {
					rt.Fatal("notes edit split trade")
				}
				after := updated.Trades[0]
				beforeJSON, _ := json.Marshal([]any{tr.OpenedAt, tr.TradingDay, tr.NetPnL, tr.RealizedR, tr.InitialRisk1R})
				afterJSON, _ := json.Marshal([]any{after.OpenedAt, after.TradingDay, after.NetPnL, after.RealizedR, after.InitialRisk1R})
				if !bytes.Equal(beforeJSON, afterJSON) || after.NotesMD != edit["notes_md"] {
					rt.Fatalf("notes edit changed accounting/time: %s -> %s", beforeJSON, afterJSON)
				}
				total = total.Add(wants[j])
				count++
			}
			var overview c.Overview
			call("GET", "/analytics/overview", nil, &overview, 200)
			if overview.KPIs.TradeCount != count || !overview.KPIs.NetPnL.Equal(total) {
				rt.Fatalf("ledger total %s/%d != overview %s/%d", total, count, overview.KPIs.NetPnL.String(), overview.KPIs.TradeCount)
			}
		}
	})
}
