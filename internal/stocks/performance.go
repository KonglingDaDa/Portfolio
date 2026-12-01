package stocks

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type balance struct {
	net, unrealized                                                      *c.Decimal
	realized, external, dividends, tradeFees, otherFees, taxes, interest decimal.Decimal
	contributions                                                        map[string]c.StockContribution
}

func balances(l *ledger, a appraisal) balance {
	b := balance{net: a.net, unrealized: a.unrealized, realized: l.realized, external: l.external, dividends: l.dividends, tradeFees: l.tradeFees, otherFees: l.otherFees, taxes: l.taxes, interest: l.interest, contributions: map[string]c.StockContribution{}}
	for key, p := range l.positions {
		row := b.contributions[key.symbol]
		row.Symbol = key.symbol
		row.RealizedPnL = dec(row.RealizedPnL.Add(p.realized))
		row.NetDividends = dec(row.NetDividends.Add(p.dividends))
		row.TaxWithheld = dec(row.TaxWithheld.Add(p.taxWithheld))
		b.contributions[key.symbol] = row
	}
	for sym, row := range b.contributions {
		if gain, ok := a.gains[sym]; ok {
			row.UnrealizedPnL = gain
		} else {
			row.UnrealizedPnL = ptr(zero())
		}
		b.contributions[sym] = row
	}
	return b
}

type performanceReport struct {
	start, end               balance
	current                  *ledger
	mark                     appraisal
	equity                   c.List[c.StockEquityPoint]
	months                   c.List[c.StockMonthlyReturn]
	dividends                c.List[c.StockMonthlyDividend]
	peak                     decimal.Decimal
	maxDrawdown, dayPnL, twr *c.Decimal
	flows                    []datedFlow
	dayDate, dayBase         *string
	riskSamples              [3]riskSeries
}
type datedFlow struct {
	date   string
	amount decimal.Decimal
}

// returnChain time-weights subperiods by geometric linking, breaking at
// every external flow. There is no intraday quote feed: flow marks use only
// the last observed local price known at that instant. Daily closes become
// available only after that day's activity has been applied.
type returnChain struct {
	factor            decimal.Decimal
	previous          *c.Decimal
	observed, invalid bool
}

func newChain(start *c.Decimal) returnChain {
	return returnChain{factor: one, previous: start, invalid: start == nil || start.IsNegative()}
}
func (c *returnChain) mark(end *c.Decimal) {
	if c.invalid {
		return
	}
	if end == nil || end.IsNegative() {
		c.invalid = true
		return
	}
	if c.previous != nil && c.previous.IsPositive() {
		c.factor = c.factor.Mul(div(end.Decimal, c.previous.Decimal)).Round(24)
		c.observed = true
	}
	c.previous = end
}
func (c *returnChain) flow(before *c.Decimal, amount decimal.Decimal) {
	c.mark(before)
	if before != nil {
		after := before.Add(amount)
		if after.IsNegative() {
			c.invalid = true
		}
		c.previous = ptr(after)
	}
}
func (c returnChain) value() *c.Decimal {
	if c.invalid || !c.observed {
		return nil
	}
	return ptr(c.factor.Sub(one).Mul(hundred))
}

func evaluate(s snapshot, f filter) (performanceReport, error) {
	var out performanceReport
	l := newLedger()
	out.current = l
	quotes := map[string]*c.StockQuote{}
	first := f.from
	if first == "" {
		first = f.to
		for _, a := range s.activities {
			if d := dayOf(a.OccurredAt); d <= f.to {
				first = d
				break
			}
		}
	}
	// Activities and closes before the range seed the opening valuation.
	i, j := 0, 0
	lastObserved := ""
	for i < len(s.activities) && dayOf(s.activities[i].OccurredAt) < first {
		if err := apply(l, s.activities[i]); err != nil {
			return out, err
		}
		lastObserved = dayOf(s.activities[i].OccurredAt)
		i++
	}
	for j < len(s.quotes) && s.quotes[j].QuoteDate < first {
		q := &s.quotes[j]
		quotes[q.Symbol] = q
		j++
	}
	for k := range l.open {
		if q := quotes[k.symbol]; q != nil {
			lastObserved = max(lastObserved, q.QuoteDate)
		}
	}
	mark := appraise(l, quotes)
	out.start = balances(l, mark)
	if mark.net != nil && mark.net.IsPositive() {
		prev, err := parseDay(first)
		if err != nil {
			return out, err
		}
		out.flows = append(out.flows, datedFlow{dayOf(prev.AddDate(0, 0, -1)), mark.net.Neg()})
		if lastObserved != "" {
			out.riskSamples[0].add(lastObserved, one)
		}
	}
	global := newChain(mark.net)
	month := newMonth(first[:7], mark.net, l, quotes)
	base := benchmarkCloses(quotes)
	for i, sym := range benchmarkSymbols {
		if q := quotes[sym]; q != nil {
			out.riskSamples[i+1].add(q.QuoteDate, benchmarkClose(q, s.benchmarkSplits[sym]))
		}
	}
	out.peak = one
	lastDate := ""
	for lastDate != f.to {
		day := f.to
		if i < len(s.activities) {
			day = min(day, dayOf(s.activities[i].OccurredAt))
		}
		if j < len(s.quotes) {
			day = min(day, s.quotes[j].QuoteDate)
		}
		if month.key != day[:7] {
			if lastDate != "" {
				out.addMonth(month, l, mark.net, quotes, first, f.to, s.benchmarkSplits)
			}
			month = newMonth(day[:7], mark.net, l, quotes)
		}
		previous := mark.net
		dayFlows := zero()
		hadActivity := false
		for i < len(s.activities) && dayOf(s.activities[i].OccurredAt) == day {
			hadActivity = true
			a := s.activities[i]
			i++
			if external(a) {
				before := appraise(l, quotes).net
				amount := a.NetAmount.Decimal
				global.flow(before, amount)
				month.chain.flow(before, amount)
				dayFlows = dayFlows.Add(amount)
				out.flows = append(out.flows, datedFlow{day, amount.Neg()})
			}
			if err := apply(l, a); err != nil {
				return out, err
			}
		}
		firstClose := j
		for j < len(s.quotes) && s.quotes[j].QuoteDate == day {
			q := &s.quotes[j]
			quotes[q.Symbol] = q
			j++
		}
		endMark := appraise(l, quotes)
		hadClose := out.observeCloses(s.quotes[firstClose:j], mark, endMark, &base, &month, s.benchmarkSplits)
		mark = endMark
		global.mark(mark.net)
		// Carrying a prior close to the range endpoint is a valuation, not a
		// new monthly observation. Benchmark-only closes also do not count.
		if hadActivity || hadClose {
			month.observed = true
			month.chain.mark(mark.net)
		}
		if hadClose && !global.invalid && mark.net != nil && (global.observed || mark.net.IsPositive()) {
			out.riskSamples[0].add(day, global.factor)
		}
		if hadActivity || hadClose {
			out.dayPnL, out.dayDate, out.dayBase = nil, nil, nil
			if mark.net != nil && previous != nil {
				out.dayPnL = ptr(mark.net.Sub(previous.Decimal).Sub(dayFlows))
				out.dayDate = &day
				if lastObserved != "" {
					previousDate := lastObserved
					out.dayBase = &previousDate
				}
			}
			lastObserved = day
		}
		point := c.StockEquityPoint{Date: day, NetWorth: mark.net, PortfolioReturnPct: global.value()}
		if out.start.net != nil {
			point.InvestedCapital = ptr(out.start.net.Add(l.external.Sub(out.start.external)))
		}
		point.SPYReturnPct = benchmark(quotes["SPY"], base[0], s.benchmarkSplits["SPY"])
		point.QQQReturnPct = benchmark(quotes["QQQ"], base[1], s.benchmarkSplits["QQQ"])
		if point.PortfolioReturnPct != nil {
			out.peak = decimal.Max(out.peak, global.factor)
			point.DrawdownPct = pct(global.factor.Sub(out.peak), out.peak)
			drawdown := point.DrawdownPct.Abs()
			if out.maxDrawdown == nil || drawdown.GreaterThan(out.maxDrawdown.Decimal) {
				out.maxDrawdown = ptr(drawdown)
			}
		}
		out.equity = append(out.equity, point)
		lastDate = day
	}
	out.addMonth(month, l, mark.net, quotes, first, f.to, s.benchmarkSplits)
	out.mark, out.twr, out.end = mark, global.value(), balances(l, mark)
	if global.invalid {
		out.riskSamples[0] = nil
	}
	if mark.net != nil && mark.net.IsPositive() {
		out.flows = append(out.flows, datedFlow{f.to, mark.net.Decimal})
	}
	return out, nil
}

var benchmarkSymbols = [2]string{"SPY", "QQQ"}

func benchmarkCloses(q map[string]*c.StockQuote) [2]*c.StockQuote {
	return [2]*c.StockQuote{q["SPY"], q["QQQ"]}
}

func benchmarkClose(q *c.StockQuote, splits []closeSplit) decimal.Decimal {
	factor := splitFactor(splits, q.QuoteDate)
	if factor.Equal(one) {
		return q.ClosePrice.Decimal
	}
	return div(q.ClosePrice.Decimal, factor)
}

func benchmark(q, base *c.StockQuote, splits []closeSplit) *c.Decimal {
	if q == nil || base == nil {
		return nil
	}
	start, end := benchmarkClose(base, splits), benchmarkClose(q, splits)
	return pct(end.Sub(start), start)
}

type monthBalance struct {
	observed                     bool
	key                          string
	chain                        returnChain
	startNet                     *c.Decimal
	external, dividend, interest decimal.Decimal
	base                         [2]*c.StockQuote
}

func newMonth(key string, start *c.Decimal, l *ledger, quotes map[string]*c.StockQuote) monthBalance {
	return monthBalance{key: key, chain: newChain(start), startNet: start, external: l.external, dividend: l.dividends, interest: l.interest, base: benchmarkCloses(quotes)}
}

func (p *performanceReport) observeCloses(closes []c.StockQuote, before, after appraisal, base *[2]*c.StockQuote, month *monthBalance, splits map[string][]closeSplit) bool {
	portfolioClose := false
	for i := range closes {
		q := &closes[i]
		_, heldBefore := before.bySymbol[q.Symbol]
		_, heldAfter := after.bySymbol[q.Symbol]
		portfolioClose = portfolioClose || heldBefore || heldAfter
		for j, sym := range benchmarkSymbols {
			if sym != q.Symbol {
				continue
			}
			if base[j] == nil {
				base[j] = q
			}
			if month.base[j] == nil {
				month.base[j] = q
			}
			p.riskSamples[j+1].add(q.QuoteDate, benchmarkClose(q, splits[sym]))
		}
	}
	return portfolioClose
}

func (p *performanceReport) addMonth(m monthBalance, l *ledger, net *c.Decimal, quotes map[string]*c.StockQuote, first, last string, splits map[string][]closeSplit) {
	row := c.StockMonthlyReturn{Month: m.key, Partial: partialMonth(m.key, first, last)}
	if m.observed {
		row.ReturnPct = m.chain.value()
		if m.startNet != nil && net != nil {
			row.PnL = ptr(net.Sub(m.startNet.Decimal).Sub(l.external.Sub(m.external)))
		}
	}
	// A stale carried-forward benchmark is not an observed return for this month.
	returns := [2]*c.Decimal{}
	for i, sym := range benchmarkSymbols {
		if end := quotes[sym]; m.base[i] != nil && end != nil && end.QuoteDate[:7] == m.key && end.QuoteDate > m.base[i].QuoteDate {
			returns[i] = benchmark(end, m.base[i], splits[sym])
		}
	}
	row.SPYReturnPct, row.QQQReturnPct = returns[0], returns[1]
	p.months = append(p.months, row)
	p.dividends = append(p.dividends, c.StockMonthlyDividend{Month: m.key, NetDividends: dec(l.dividends.Sub(m.dividend)), Interest: dec(l.interest.Sub(m.interest))})
}

// Weekend range boundaries still cover the full month if every weekday fits.
func partialMonth(month, first, last string) bool {
	start, _ := parseDay(month + "-01")
	end := start.AddDate(0, 1, -1)
	for start.Weekday() == time.Saturday || start.Weekday() == time.Sunday {
		start = start.AddDate(0, 0, 1)
	}
	for end.Weekday() == time.Saturday || end.Weekday() == time.Sunday {
		end = end.AddDate(0, 0, -1)
	}
	return first > dayOf(start) || last < dayOf(end)
}

func (p performanceReport) attribution() c.StockAttribution {
	a, b := p.start, p.end
	tradeFees, otherFees := b.tradeFees.Sub(a.tradeFees), b.otherFees.Sub(a.otherFees)
	x := c.StockAttribution{StartValue: a.net, EndValue: b.net, NetDeposits: dec(b.external.Sub(a.external)),
		NetDividends: dec(b.dividends.Sub(a.dividends)), Taxes: dec(b.taxes.Sub(a.taxes)), Interest: dec(b.interest.Sub(a.interest)),
		RealizedPnL: dec(b.realized.Sub(a.realized)), TradingFees: dec(tradeFees), OtherFees: dec(otherFees), Fees: dec(tradeFees.Add(otherFees))}
	if a.unrealized != nil && b.unrealized != nil {
		x.UnrealizedChange = ptr(b.unrealized.Sub(a.unrealized.Decimal))
		x.CapitalGains = ptr(x.RealizedPnL.Add(x.UnrealizedChange.Decimal).Add(tradeFees))
	}
	return x
}

func (p performanceReport) performance(ctx context.Context, prefs c.StockPrefs) c.StockPerformance {
	a, b := p.start, p.end
	x := p.attribution()
	var contributions c.List[c.StockContribution]
	for sym, end := range b.contributions {
		start, ok := a.contributions[sym]
		end.RealizedPnL = dec(end.RealizedPnL.Sub(start.RealizedPnL.Decimal))
		end.NetDividends = dec(end.NetDividends.Sub(start.NetDividends.Decimal))
		end.TaxWithheld = dec(end.TaxWithheld.Sub(start.TaxWithheld.Decimal))
		if ok && start.UnrealizedPnL == nil {
			end.UnrealizedPnL = nil
		} else if ok && end.UnrealizedPnL != nil {
			end.UnrealizedPnL = ptr(end.UnrealizedPnL.Sub(start.UnrealizedPnL.Decimal))
		}
		contributions = append(contributions, end)
	}
	slices.SortFunc(contributions, func(a, b c.StockContribution) int { return cmp.Compare(a.Symbol, b.Symbol) })
	out := c.StockPerformance{Currency: "USD", TWR: p.twr, MaxDrawdownPct: p.maxDrawdown, Equity: p.equity, MonthlyReturns: p.months, MonthlyDividends: p.dividends, Attribution: x, Contributions: contributions, Risk: p.risk(prefs), RiskFreePct: prefs.RiskFreePct}
	if a.net != nil && b.net != nil && !a.net.IsNegative() && !b.net.IsNegative() {
		out.IRR = xirr(ctx, p.flows)
	}
	return out
}

type irrFlow struct {
	days   int
	amount decimal.Decimal
}

// xirr is ACT/365 using a daily discount q. The objective is sum(CF*q^days),
// so all money, exponents, root search and annualization remain decimal. A
// same-day-only or unbracketed series has no useful rate and is returned null.
func xirr(ctx context.Context, flows []datedFlow) *c.Decimal {
	if len(flows) < 2 {
		return nil
	}
	first, err := parseDay(flows[0].date)
	if err != nil {
		return nil
	}
	var points []irrFlow
	var signChanges, lastSign int
	for _, f := range flows {
		date, err := parseDay(f.date)
		if err != nil {
			return nil
		}
		days := int((date.Unix() - first.Unix()) / 86400)
		if days < 0 {
			return nil
		}
		if len(points) > 0 && points[len(points)-1].days == days {
			points[len(points)-1].amount = points[len(points)-1].amount.Add(f.amount)
		} else {
			points = append(points, irrFlow{days, f.amount})
		}
	}
	points = slices.DeleteFunc(points, func(f irrFlow) bool { return f.amount.IsZero() })
	for _, p := range points {
		if s := p.amount.Sign(); s != lastSign {
			if lastSign != 0 {
				signChanges++
			}
			lastSign = s
		}
	}
	if signChanges == 0 {
		return nil
	}
	npv := func(q decimal.Decimal) (decimal.Decimal, bool) {
		// Normalize by q^lastDate when q>1. Both branches only raise a
		// number <=1 to a day count, avoiding overflow in long histories.
		discount, increasing := q, true
		last := points[0].days
		if q.GreaterThan(one) {
			discount, increasing = div(one, q), false
			last = points[len(points)-1].days
		}
		out, scale := zero(), one
		for i := range points {
			if ctx.Err() != nil {
				return zero(), false
			}
			p := points[i]
			if !increasing {
				p = points[len(points)-1-i]
			}
			gap := p.days - last
			if gap < 0 {
				gap = -gap
			}
			scale = scale.Mul(powDays(discount, gap)).Round(36)
			out = out.Add(p.amount.Mul(scale))
			last = p.days
		}
		return out, true
	}
	low, high := decimal.New(980, -3), decimal.New(1025, -3)
	var brackets [][2]decimal.Decimal
	if signChanges == 1 {
		// One cash-flow sign change implies a unique positive root; extend
		// the bracket for very short histories with large annualized rates.
		brackets = append(brackets, [2]decimal.Decimal{decimal.New(1, -6), decimal.New(1, 6)})
	} else {
		// Nonconventional cash flows can have multiple positive discount roots.
		// Scan the supported range and never choose between visibly distinct roots.
		steps := 90
		step := div(high.Sub(low), decimal.NewFromInt(int64(steps)))
		x := low
		v, ok := npv(x)
		if !ok {
			return nil
		}
		var exact *decimal.Decimal
		for i := 1; i <= steps; i++ {
			y := low.Add(step.Mul(decimal.NewFromInt(int64(i))))
			w, ok := npv(y)
			if !ok {
				return nil
			}
			if v.Sign()*w.Sign() < 0 {
				brackets = append(brackets, [2]decimal.Decimal{x, y})
			}
			if w.IsZero() {
				if exact != nil {
					return nil
				}
				exact = &y
			}
			x, v = y, w
		}
		if exact != nil {
			if len(brackets) != 0 {
				return nil
			}
			return annualIRR(*exact)
		}
	}
	if len(brackets) != 1 {
		return nil
	}
	low, high = brackets[0][0], brackets[0][1]
	a, ok := npv(low)
	if !ok {
		return nil
	}
	b, ok := npv(high)
	if !ok {
		return nil
	}
	if a.IsZero() {
		return annualIRR(low)
	}
	if b.IsZero() {
		return annualIRR(high)
	}
	if a.Sign() == b.Sign() {
		return nil
	}
	for i := 0; i < 105; i++ {
		mid := div(low.Add(high), decimal.NewFromInt(2))
		v, ok := npv(mid)
		if !ok {
			return nil
		}
		if v.IsZero() {
			return annualIRR(mid)
		}
		if v.Sign() == a.Sign() {
			low = mid
		} else {
			high = mid
		}
	}
	return annualIRR(div(low.Add(high), decimal.NewFromInt(2)))
}
func powDays(q decimal.Decimal, days int) decimal.Decimal {
	out := one
	for days > 0 {
		if days&1 != 0 {
			out = out.Mul(q).Round(36)
		}
		days >>= 1
		if days > 0 {
			q = q.Mul(q).Round(36)
		}
	}
	return out
}
func annualIRR(q decimal.Decimal) *c.Decimal {
	return ptr(powDays(div(one, q), 365).Sub(one).Mul(hundred).Round(8))
}
