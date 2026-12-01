package stocks

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/settings"
)

type asset struct {
	name string
	kind c.AssetClass
}
type snapshot struct {
	activities      []c.StockActivity
	quotes          []c.StockQuote
	assets          map[string]asset
	plans           map[positionKey]*c.StockPositionPlan
	prefs           c.StockPrefs
	benchmarkSplits map[string][]closeSplit
}

func (s service) snapshot(ctx context.Context, f filter, withPlans bool) (snapshot, error) {
	var out snapshot
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if f.account != "" {
		if _, err := getAccount(ctx, tx, f.account); err != nil {
			return out, err
		}
	}
	out.activities, err = readActivities(ctx, tx, f.account, true)
	if err != nil {
		return out, err
	}
	out.assets, err = readAssets(ctx, tx)
	if err != nil {
		return out, err
	}
	out.quotes, err = readQuotes(ctx, tx, out.activities, f.to)
	if err != nil {
		return out, err
	}
	if withPlans {
		out.plans, err = readPlans(ctx, tx, f.account)
		if err != nil {
			return out, err
		}
	} else {
		out.prefs, err = settings.ReadStockPrefs(ctx, tx)
		if err != nil {
			return out, err
		}
		out.benchmarkSplits = make(map[string][]closeSplit, 2)
		for _, sym := range []string{"SPY", "QQQ"} {
			out.benchmarkSplits[sym], err = ledgerSplits(ctx, tx, sym, f.to)
			if err != nil {
				return out, err
			}
		}
	}
	return out, tx.Commit()
}
func readAssets(ctx context.Context, q queryer) (map[string]asset, error) {
	rows, err := q.QueryContext(ctx, `SELECT symbol,name,asset_class FROM instruments WHERE asset_class IN ('STOCK','ETF') AND currency='USD'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]asset{}
	for rows.Next() {
		var symbol string
		var v asset
		if err := rows.Scan(&symbol, &v.name, &v.kind); err != nil {
			return nil, err
		}
		out[symbol] = v
	}
	return out, rows.Err()
}
func readPlans(ctx context.Context, q queryer, account string) (map[positionKey]*c.StockPositionPlan, error) {
	stmt := `SELECT account_id,symbol,stop_price,target_price,notes_md,updated_at FROM stock_position_plans`
	var args []any
	if account != "" {
		stmt += " WHERE account_id=?"
		args = append(args, account)
	}
	rows, err := q.QueryContext(ctx, stmt, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[positionKey]*c.StockPositionPlan{}
	for rows.Next() {
		v := new(c.StockPositionPlan)
		var t string
		if err := rows.Scan(&v.AccountID, &v.Symbol, &v.StopPrice, &v.TargetPrice, &v.NotesMD, &t); err != nil {
			return nil, err
		}
		v.UpdatedAt, err = time.Parse(time.RFC3339Nano, t)
		if err != nil {
			return nil, err
		}
		out[positionKey{v.AccountID, v.Symbol}] = v
	}
	return out, rows.Err()
}
func readQuotes(ctx context.Context, q queryer, activities []c.StockActivity, to string) ([]c.StockQuote, error) {
	needed := map[string]bool{"SPY": true, "QQQ": true}
	for _, a := range activities {
		if a.Symbol != nil {
			needed[*a.Symbol] = true
		}
	}
	rows, err := q.QueryContext(ctx, "SELECT "+quoteCols+" FROM stock_quotes WHERE quote_date<=? ORDER BY quote_date, symbol", to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []c.StockQuote
	for rows.Next() {
		v, err := scanQuote(rows)
		if err != nil {
			return nil, err
		}
		if needed[v.Symbol] && v.Currency == "USD" {
			if _, err := parseDay(v.QuoteDate); err != nil || !v.ClosePrice.IsPositive() {
				return nil, fmt.Errorf("invalid stored close for %s", v.Symbol)
			}
			out = append(out, v)
		}
	}
	return out, rows.Err()
}
func (s service) holdings(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	status := c.HoldingStatus(q.Get("status"))
	if status == "" {
		status = c.HoldingStatusOpen
	}
	if status != c.HoldingStatusOpen && status != c.HoldingStatusClosed {
		fail(w, r, invalid("status must be OPEN or CLOSED"))
		return
	}
	today := dayOf(s.now())
	snap, err := s.snapshot(r.Context(), filter{account: q.Get("account_id"), to: today}, true)
	if err != nil {
		fail(w, r, err)
		return
	}
	ledger := newLedger()
	for _, a := range snap.activities {
		if dayOf(a.OccurredAt) > today {
			break
		}
		if err := ledger.apply(a); err != nil {
			fail(w, r, err)
			return
		}
	}
	quotes, previous := map[string]*c.StockQuote{}, map[string]*c.StockQuote{}
	for i := range snap.quotes {
		v := &snap.quotes[i]
		previous[v.Symbol], quotes[v.Symbol] = quotes[v.Symbol], v
	}
	out := make(c.List[c.HoldingPosition], 0, len(ledger.positions))
	market := zero()
	allPriced := true
	for key, p := range ledger.positions {
		if !p.traded {
			continue
		}
		v := p.holding(key, snap.assets[key.symbol], quotes[key.symbol], ledger.fills[key.symbol], snap.plans[key])
		if v.Status != status {
			continue
		}
		if v.Status == c.HoldingStatusOpen {
			if prev := previous[key.symbol]; prev != nil && v.Quote != nil {
				v.PrevClose = p.price(prev, fill{})
				change := v.LatestPrice.Sub(v.PrevClose.Decimal)
				v.DayChangePct = pct(change, v.PrevClose.Decimal)
				v.DayPnL = ptr(v.Qty.Mul(change))
			}
			if v.MarketValue == nil {
				allPriced = false
			} else {
				market = market.Add(v.MarketValue.Decimal)
			}
		}
		out = append(out, v)
	}
	if allPriced {
		nav := market.Add(ledger.cash)
		for i := range out {
			if out[i].MarketValue != nil {
				out[i].WeightPct = pct(out[i].MarketValue.Decimal, market)
				if nav.IsPositive() {
					out[i].PortfolioWeightPct = pct(out[i].MarketValue.Decimal, nav)
				}
			}
		}
	}
	slices.SortFunc(out, func(a, b c.HoldingPosition) int {
		if a.MarketValue != nil && b.MarketValue != nil {
			if n := b.MarketValue.Cmp(a.MarketValue.Decimal); n != 0 {
				return n
			}
		} else if (a.MarketValue == nil) != (b.MarketValue == nil) {
			if a.MarketValue == nil {
				return 1
			}
			return -1
		}
		if n := cmp.Compare(a.Symbol, b.Symbol); n != 0 {
			return n
		}
		return cmp.Compare(a.AccountID, b.AccountID)
	})
	c.WriteJSON(w, 200, out)
}

type appraisal struct {
	market, net, unrealized *c.Decimal
	bySymbol                map[string]decimal.Decimal
	gains                   map[string]*c.Decimal
	missing                 []string
}

func appraise(l *ledger, quotes map[string]*c.StockQuote) appraisal {
	out := appraisal{bySymbol: map[string]decimal.Decimal{}, gains: map[string]*c.Decimal{}}
	total, u := zero(), zero()
	missing := map[string]bool{}
	for k, p := range l.open {
		price := p.price(quotes[k.symbol], l.fills[k.symbol])
		if price == nil {
			missing[k.symbol] = true
			continue
		}
		v := p.qty.Mul(price.Decimal)
		g := v.Sub(p.basis)
		total = total.Add(v)
		u = u.Add(g)
		out.bySymbol[k.symbol] = out.bySymbol[k.symbol].Add(v)
		if previous := out.gains[k.symbol]; previous != nil {
			g = g.Add(previous.Decimal)
		}
		out.gains[k.symbol] = ptr(g)
	}
	for sym := range missing {
		out.missing = append(out.missing, sym)
		out.gains[sym] = nil
	}
	slices.Sort(out.missing)
	if len(missing) == 0 {
		out.market, out.net, out.unrealized = ptr(total), ptr(total.Add(l.cash)), ptr(u)
	}
	return out
}

// Count observed US close sessions, not calendar days, so a weekend or a
// holiday does not by itself turn a quote stale.
func quoteFreshness(l *ledger, quotes []c.StockQuote) (*string, c.List[string]) {
	open := map[string]int{}
	for k := range l.open {
		open[k.symbol] = 0
	}
	if len(open) == 0 {
		return nil, nil
	}
	session := 0
	latest := ""
	for _, q := range quotes {
		_, held := open[q.Symbol]
		if !held && q.Symbol != "SPY" && q.Symbol != "QQQ" {
			continue
		}
		if latest != q.QuoteDate {
			session++
			latest = q.QuoteDate
		}
		if held {
			open[q.Symbol] = session
		}
	}
	var stale c.List[string]
	for sym, last := range open {
		if last == 0 || session-last >= 2 {
			stale = append(stale, sym)
		}
	}
	slices.Sort(stale)
	if latest == "" {
		return nil, stale
	}
	return &latest, stale
}

func allocations(mark appraisal, assets map[string]asset, prefs c.StockPrefs) (c.List[c.StockAllocation], c.List[c.ConcentrationWarning]) {
	var all c.List[c.StockAllocation]
	var warnings c.List[c.ConcentrationWarning]
	if mark.net == nil || !mark.net.IsPositive() {
		return all, warnings
	}
	// Each denominator is total net worth. Include cash as its own asset class.
	amounts := map[string]decimal.Decimal{"CASH": mark.net.Sub(mark.market.Decimal)}
	for sym, v := range mark.bySymbol {
		name := assets[sym].name
		if name == "" {
			name = sym
		}
		weight := *pct(v, mark.net.Decimal)
		all = append(all, c.StockAllocation{Dimension: "SYMBOL", Key: sym, Label: name, MarketValue: dec(v), WeightPct: weight})
		cls := string(assets[sym].kind)
		if cls == "" {
			cls = "STOCK"
		}
		amounts[cls] = amounts[cls].Add(v)
		limit := prefs.ConcentrationPct
		if cls == string(c.AssetClassEtf) {
			limit = prefs.ETFConcentrationPct
		}
		if limit != nil && weight.GreaterThan(limit.Decimal) {
			warnings = append(warnings, c.ConcentrationWarning{Symbol: sym, WeightPct: weight, ThresholdPct: *limit})
		}
	}
	for cls, v := range amounts {
		all = append(all, c.StockAllocation{Dimension: "ASSET_CLASS", Key: cls, Label: cls, MarketValue: dec(v), WeightPct: *pct(v, mark.net.Decimal)})
	}
	slices.SortFunc(all, func(a, b c.StockAllocation) int {
		if n := cmp.Compare(a.Dimension, b.Dimension); n != 0 {
			return n
		}
		return cmp.Compare(a.Key, b.Key)
	})
	slices.SortFunc(warnings, func(a, b c.ConcentrationWarning) int {
		if n := b.WeightPct.Cmp(a.WeightPct.Decimal); n != 0 {
			return n
		}
		return cmp.Compare(a.Symbol, b.Symbol)
	})
	return all, warnings
}

func (s service) analytics(w http.ResponseWriter, r *http.Request) (snapshot, filter, bool) {
	q := r.URL.Query()
	f, err := dateFilter(q.Get("account_id"), q.Get("date_from"), q.Get("date_to"))
	if err != nil {
		fail(w, r, err)
		return snapshot{}, f, false
	}
	today := dayOf(s.now())
	if f.to == "" || f.to > today {
		f.to = today
	}
	if f.from > f.to {
		fail(w, r, invalid("date_from is after the valuation date"))
		return snapshot{}, f, false
	}
	snap, err := s.snapshot(r.Context(), f, false)
	if err != nil {
		fail(w, r, err)
		return snap, f, false
	}
	return snap, f, true
}
func (s service) overview(w http.ResponseWriter, r *http.Request) {
	snap, f, ok := s.analytics(w, r)
	if !ok {
		return
	}
	report, err := evaluate(snap, f)
	if err != nil {
		fail(w, r, err)
		return
	}
	end := report.current
	a := report.mark
	alloc, warn := allocations(a, snap.assets, snap.prefs)
	v := c.StockOverview{Currency: "USD", NetWorth: a.net, MarketValue: a.market, Cash: dec(end.cash), RealizedPnL: dec(end.realized.Sub(report.start.realized)), UnrealizedPnL: a.unrealized, DayPnL: report.dayPnL, Equity: report.equity, Allocations: alloc, Warnings: warn, MissingQuoteSymbols: a.missing}
	x := report.attribution()
	basis := zero()
	for _, p := range end.open {
		basis = basis.Add(p.basis)
	}
	v.CostBasis, v.NetDeposits, v.UnrealizedChange = ptr(basis), x.NetDeposits, x.UnrealizedChange
	v.Income = dec(x.NetDividends.Add(x.Interest.Decimal))
	v.Costs = dec(x.OtherFees.Add(x.Taxes.Decimal))
	v.TWR, v.MaxDrawdownPct = report.twr, report.maxDrawdown
	v.DayPnLDate, v.DayPnLBaseDate = report.dayDate, report.dayBase
	v.QuoteAsOf, v.StaleQuoteSymbols = quoteFreshness(end, snap.quotes)
	if a.net != nil {
		v.CashPct = pct(end.cash, a.net.Decimal)
	}
	if a.net != nil && report.start.net != nil {
		v.TotalPnL = ptr(a.net.Sub(report.start.net.Decimal).Sub(end.external.Sub(report.start.external)))
	}
	c.WriteJSON(w, 200, v)
}
func (s service) performance(w http.ResponseWriter, r *http.Request) {
	bench := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("benchmark")))
	if bench != "" && bench != "SPY" && bench != "QQQ" {
		fail(w, r, invalid("benchmark must be SPY or QQQ"))
		return
	}
	snap, f, ok := s.analytics(w, r)
	if !ok {
		return
	}
	if bench != "" {
		snap.prefs.Benchmark = bench
	}
	report, err := evaluate(snap, f)
	if err != nil {
		fail(w, r, err)
		return
	}
	out := report.performance(r.Context(), snap.prefs)
	c.WriteJSON(w, 200, out)
}

func apply(l *ledger, a c.StockActivity) error {
	if err := l.apply(a); err != nil {
		return fmt.Errorf("activity %s: %w", a.ID, err)
	}
	return nil
}
