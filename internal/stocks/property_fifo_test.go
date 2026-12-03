package stocks_test

import (
	"bytes"
	"encoding/json"
	"fmt"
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

func TestPropertyFIFOConservationAndNotesEdits(t *testing.T) {
	root := t.TempDir()
	rapid.Check(t, func(rt *rapid.T) {
		state, err := os.MkdirTemp(root, "stocks-")
		if err != nil {
			rt.Fatal(err)
		}
		defer os.RemoveAll(state)
		database, err := db.Open(state)
		if err != nil {
			rt.Fatal(err)
		}
		defer database.Close()
		router, closeRouter, err := server.NewRouterWithCleanup(database, state)
		if err != nil {
			rt.Fatal(err)
		}
		defer closeRouter()
		call := func(method, path string, in, out any, status int) {
			rt.Helper()
			data, err := json.Marshal(in)
			if err != nil {
				rt.Fatal(err)
			}
			req := httptest.NewRequest(method, "http://127.0.0.1/api/v1/stocks"+path, bytes.NewReader(data))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != status {
				rt.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body.String())
			}
			if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
				rt.Fatal(err)
			}
		}
		readHoldings := func() []c.HoldingPosition {
			var open, closed []c.HoldingPosition
			call("GET", "/holdings?status=OPEN", nil, &open, 200)
			call("GET", "/holdings?status=CLOSED", nil, &closed, 200)
			return append(open, closed...)
		}
		number := func(label string, min, max int) decimal.Decimal {
			return decimal.NewFromInt(int64(rapid.IntRange(min, max).Draw(rt, label)))
		}
		type balance struct{ shares, cash, dividends decimal.Decimal }
		model := map[string]*balance{"AAA": {}, "BBB": {}}
		cash, external := decimal.Zero, decimal.Zero
		var saved []c.StockActivity
		// Two distinct lots on each side of the DST fold, plus adjacent nanoseconds.
		start, _ := time.Parse(time.RFC3339Nano, "2026-11-01T01:30:00.123456789-04:00")
		tick := 0
		appendActivity := func(kind, symbol string, qty, price, net, ratio decimal.Decimal) c.StockActivity {
			rt.Helper()
			timestamp := start.Add(time.Duration(tick) * time.Nanosecond)
			if tick >= 3 {
				timestamp = start.Add(time.Hour + time.Duration(tick)*time.Nanosecond)
			}
			tick++
			input := map[string]any{"account_id": "acc_us_main", "activity_type": kind, "occurred_at": timestamp.Format(time.RFC3339Nano), "net_amount": net.String(), "fee": "0", "notes_md": "original"}
			if symbol != "" {
				input["symbol"] = symbol
			}
			if kind == "BUY" || kind == "SELL" {
				input["qty"], input["price"] = qty.String(), price.String()
			}
			if kind == "SPLIT" {
				input["split_ratio"] = ratio.String()
			}
			var out c.StockActivity
			call("POST", "/activities", input, &out, 201)
			saved = append(saved, out)
			cash = cash.Add(net)
			switch kind {
			case "DEPOSIT", "WITHDRAWAL":
				external = external.Add(net)
			case "BUY":
				model[symbol].shares = model[symbol].shares.Add(qty)
				model[symbol].cash = model[symbol].cash.Add(net)
			case "SELL":
				model[symbol].shares = model[symbol].shares.Sub(qty)
				model[symbol].cash = model[symbol].cash.Add(net)
			case "SPLIT":
				model[symbol].shares = model[symbol].shares.Mul(ratio)
			case "DIVIDEND":
				model[symbol].dividends = model[symbol].dividends.Add(net)
			}
			return out
		}
		zero := decimal.Zero
		appendActivity("DEPOSIT", "", zero, zero, number("deposit", 10000, 30000), zero)
		for _, symbol := range []string{"AAA", "AAA", "BBB"} {
			q := number("initial-shares", 2, 8)
			p := number("initial-price-cents", 100, 15000).Shift(-2)
			appendActivity("BUY", symbol, q, p, q.Mul(p).Add(decimal.RequireFromString("0.01")).Neg(), zero)
		}
		// Exercise every event kind in every generated ledger, then vary subsequent order.
		operations := []string{"SPLIT", "SELL", "DIVIDEND", "WITHDRAWAL"}
		for n := rapid.IntRange(6, 16).Draw(rt, "random-events"); n > 0; n-- {
			operations = append(operations, rapid.SampledFrom([]string{"DEPOSIT", "WITHDRAWAL", "BUY", "SELL", "SPLIT", "DIVIDEND"}).Draw(rt, "event"))
		}
		for _, kind := range operations {
			sym := rapid.SampledFrom([]string{"AAA", "BBB"}).Draw(rt, "symbol")
			price := number("price-cents", 100, 20000).Shift(-2)
			qty := number("buy-shares", 1, 8)
			net, ratio := zero, zero
			switch kind {
			case "BUY":
				net = qty.Mul(price).Add(number("broker-fee-cents", 0, 9).Shift(-2)).Neg()
			case "SELL":
				if model[sym].shares.IsZero() {
					kind = "BUY"
					net = qty.Mul(price).Neg()
				} else {
					qty = model[sym].shares
					if rapid.Bool().Draw(rt, "partial-sale") {
						qty = qty.Div(decimal.NewFromInt(2))
					}
					gross := qty.Mul(price)
					fee := decimal.RequireFromString("0.01")
					if gross.GreaterThanOrEqual(fee) {
						net = gross.Sub(fee)
					} else {
						net = gross
					}
				}
			case "SPLIT":
				ratio = decimal.RequireFromString(rapid.SampledFrom([]string{"2", "0.5"}).Draw(rt, "split-ratio"))
			case "DIVIDEND":
				net = number("dividend-cents", 1, 1000).Shift(-2)
			case "DEPOSIT":
				sym = ""
				net = number("deposit-cents", 1, 10000).Shift(-2)
			case "WITHDRAWAL":
				sym = ""
				net = number("withdrawal-cents", 1, 10000).Shift(-2).Neg()
			}
			appendActivity(kind, sym, qty, price, net, ratio)
			for _, ticker := range []string{"AAA", "BBB"} {
				var quote c.StockQuote
				call("PUT", "/quotes/"+ticker, map[string]any{"quote_date": "2026-11-02", "close_price": "123.45", "currency": "USD"}, &quote, 200)
			}
			holdings := readHoldings()
			if len(holdings) != 2 {
				rt.Fatalf("holding count=%d", len(holdings))
			}
			totalGain := decimal.Zero
			for _, holding := range holdings {
				m := model[holding.Symbol]
				if m == nil || !holding.Qty.Equal(m.shares) {
					rt.Fatalf("invalid holding %+v", holding)
				}
				market := m.shares.Mul(decimal.RequireFromString("123.45"))
				gain := holding.RealizedPnL.Decimal
				if m.shares.IsZero() {
					if holding.Status != c.HoldingStatusClosed || holding.UnrealizedPnL != nil || holding.MarketValue != nil {
						rt.Fatal("closed holding valuation must be null")
					}
				} else {
					if holding.UnrealizedPnL == nil || holding.MarketValue == nil || !holding.MarketValue.Equal(market) {
						rt.Fatal("open holding valuation mismatch")
					}
					gain = gain.Add(holding.UnrealizedPnL.Decimal)
				}
				if !gain.Equal(market.Add(m.cash)) || !holding.NetDividends.Equal(m.dividends) {
					rt.Fatalf("cash/share conservation %s: %+v, model=%+v", holding.Symbol, holding, m)
				}
				lotQty, lotBasis := decimal.Zero, decimal.Zero
				for _, lot := range holding.Lots {
					lotQty = lotQty.Add(lot.RemainingQty.Decimal)
					lotBasis = lotBasis.Add(lot.CostBasis.Decimal)
				}
				if !lotQty.Equal(m.shares) || !lotBasis.Equal(holding.CostBasis.Decimal) {
					rt.Fatal("FIFO lot totals do not reconcile")
				}
				totalGain = totalGain.Add(gain).Add(m.dividends)
			}
			var overview c.StockOverview
			call("GET", "/overview", nil, &overview, 200)
			if !overview.Cash.Equal(cash) {
				rt.Fatalf("cash=%s want %s", overview.Cash.String(), cash)
			}
			market := model["AAA"].shares.Add(model["BBB"].shares).Mul(decimal.RequireFromString("123.45"))
			if !cash.Add(market).Sub(external).Equal(totalGain) {
				rt.Fatal("external flows/dividends leaked into capital gains")
			}
			// A rejected oversell must leave both ledger rows and the full holdings intact.
			before, _ := json.Marshal(holdings)
			var page c.StockActivityPage
			call("GET", "/activities?limit=500", nil, &page, 200)
			ledgerBefore, _ := json.Marshal(page)
			var invalid c.ErrorResponse
			call("POST", "/activities", map[string]any{"account_id": "acc_us_main", "activity_type": "SELL", "symbol": "AAA", "occurred_at": "2026-11-02T10:00:00-05:00", "qty": model["AAA"].shares.Add(number("oversell", 1, 9)).String(), "price": "100", "fee": "0", "net_amount": "100"}, &invalid, 400)
			if model["AAA"].shares.IsPositive() {
				call("POST", "/activities", map[string]any{"account_id": "acc_us_main", "activity_type": "SELL", "symbol": "AAA", "occurred_at": "2026-11-02T10:00:01-05:00", "qty": model["AAA"].shares.String(), "price": "1", "fee": "999999", "net_amount": "-0.01"}, &invalid, 400)
			}
			call("GET", "/activities?limit=500", nil, &page, 200)
			ledgerAfter, _ := json.Marshal(page)
			holdings = readHoldings()
			after, _ := json.Marshal(holdings)
			if !bytes.Equal(before, after) || !bytes.Equal(ledgerBefore, ledgerAfter) {
				rt.Fatal("rejected oversell polluted state")
			}
			// Save an arbitrary historical event without rounding its event timestamp.
			index := rapid.IntRange(0, len(saved)-1).Draw(rt, "edited-index")
			old := saved[index]
			edit := old.StockActivityInput
			edit.NotesMD = fmt.Sprintf("notes edit %d", tick)
			var changed c.StockActivity
			call("PUT", "/activities/"+old.ID, edit, &changed, 200)
			if changed.OccurredAt.Format(time.RFC3339Nano) != old.OccurredAt.Format(time.RFC3339Nano) || changed.NotesMD != edit.NotesMD {
				rt.Fatal("notes/timestamp edit mismatch")
			}
			saved[index] = changed
			holdings = readHoldings()
			after, _ = json.Marshal(holdings)
			if !bytes.Equal(before, after) {
				rt.Fatalf("notes edit changed FIFO lots, basis or realized P&L: %s -> %s", before, after)
			}
		}
	})
}
