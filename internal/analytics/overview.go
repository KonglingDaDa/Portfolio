package analytics

import (
	"slices"
	"strings"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const divisionPlaces = 24

func number(d decimal.Decimal) c.Decimal    { return c.Decimal{Decimal: d} }
func optional(d decimal.Decimal) *c.Decimal { v := number(d); return &v }
func divide(a, b decimal.Decimal) *c.Decimal {
	if b.IsZero() {
		return nil
	}
	return optional(a.DivRound(b, divisionPlaces))
}
func count(n int) decimal.Decimal { return decimal.NewFromInt(int64(n)) }

// stats tracks count, signed P&L and the separate win/loss sums needed for
// expectancy, profit factor and payoff ratio. Unknown samples are never pushed.
type stats struct {
	wins, losses, flat                            int
	winSum, lossSum, total, grossGains, grossPain decimal.Decimal
}

func (s *stats) addTrade(v decimal.Decimal, outcome c.CloseOutcome) {
	s.total = s.total.Add(v)
	if v.IsPositive() {
		s.grossGains = s.grossGains.Add(v)
	}
	if v.IsNegative() {
		s.grossPain = s.grossPain.Add(v)
	}
	switch c.ClassifyCloseOutcome(outcome, v.Sign()) {
	case 1:
		s.wins++
		s.winSum = s.winSum.Add(v)
	case -1:
		s.losses++
		s.lossSum = s.lossSum.Add(v)
	default:
		s.flat++
	}
}
func (s *stats) removeTrade(v decimal.Decimal, outcome c.CloseOutcome) {
	s.total = s.total.Sub(v)
	if v.IsPositive() {
		s.grossGains = s.grossGains.Sub(v)
	}
	if v.IsNegative() {
		s.grossPain = s.grossPain.Sub(v)
	}
	switch c.ClassifyCloseOutcome(outcome, v.Sign()) {
	case 1:
		s.wins--
		s.winSum = s.winSum.Sub(v)
	case -1:
		s.losses--
		s.lossSum = s.lossSum.Sub(v)
	default:
		s.flat--
	}
}
func (s stats) net() decimal.Decimal { return s.total }
func (s stats) size() int            { return s.wins + s.flat + s.losses }
func (s stats) winRate() *c.Decimal {
	return divide(count(s.wins).Mul(count(100)), count(s.wins+s.losses))
}
func (s stats) profitFactor() *c.Decimal { return divide(s.grossGains, s.grossPain.Abs()) }
func (s stats) payoff() *c.Decimal {
	if s.wins == 0 || s.losses == 0 || !s.winSum.IsPositive() || !s.lossSum.IsNegative() {
		return nil
	}
	return divide(s.winSum.Mul(count(s.losses)), s.lossSum.Abs().Mul(count(s.wins)))
}
func (s stats) expectancy() *c.Decimal { return divide(s.net(), count(s.size())) }

type curve struct{ cumulative, peak decimal.Decimal }

func (v *curve) add(pnl decimal.Decimal) decimal.Decimal {
	v.cumulative = v.cumulative.Add(pnl)
	if v.cumulative.GreaterThan(v.peak) {
		v.peak = v.cumulative
	}
	return v.cumulative.Sub(v.peak)
}

func overview(trades []trade, unit c.Unit) c.Overview {
	out := c.Overview{Unit: unit}
	var actual, filtered curve
	var maxDrop, missingNet decimal.Decimal
	var all, daily stats
	byDay := make(map[string]c.DailyPnLPoint)
	for _, t := range trades {
		if t.r == nil {
			out.KPIs.MissingRCount++
			missingNet = missingNet.Add(t.net)
		} else {
			out.KPIs.ValidRCount++
		}
		v, ok := t.metric(unit)
		if !ok {
			continue
		}
		all.addTrade(v, t.outcome)
		drop := actual.add(v)
		if drop.LessThan(maxDrop) {
			maxDrop = drop
		}
		excluded := t.grade == c.GradeF || t.style == c.TradeStyleScalp
		filteredPnl := v
		if excluded {
			filteredPnl = decimal.Zero
		}
		filteredDrop := filtered.add(filteredPnl)
		closed := t.closed
		out.Equity = append(out.Equity, c.EquityPoint{TradeID: t.id, TradingDay: t.day, ClosedAt: &closed, TradeValue: number(v),
			Actual: number(actual.cumulative), Filtered: number(filtered.cumulative), Drawdown: number(drop), FilteredDrawdown: number(filteredDrop), Excluded: excluded})
		day := byDay[t.day]
		day.TradingDay = t.day
		day.TradeCount++
		day.Value.Decimal = day.Value.Add(v)
		day.Filtered.Decimal = day.Filtered.Add(filteredPnl)
		byDay[t.day] = day
	}
	for _, v := range byDay {
		daily.addTrade(v.Value.Decimal, c.CloseOutcomeUnset)
		out.DailyPnL = append(out.DailyPnL, v)
	}
	slices.SortFunc(out.DailyPnL, func(a, b c.DailyPnLPoint) int { return strings.Compare(a.TradingDay, b.TradingDay) })
	k := &out.KPIs
	k.TradeCount = len(trades)
	k.Wins, k.Losses, k.BreakEven = all.wins, all.losses, all.flat
	k.MissingRNetPnL = number(missingNet)
	k.NetPnL, k.MaxDrawdown = number(all.net()), number(maxDrop)
	k.WinRate, k.DailyWinRate = all.winRate(), daily.winRate()
	k.PayoffRatio, k.ProfitFactor, k.DailyPayoffRatio = all.payoff(), all.profitFactor(), daily.payoff()
	k.AvgWin, k.AvgLoss = divide(all.winSum, count(all.wins)), divide(all.lossSum, count(all.losses))
	k.Expectancy = all.expectancy()
	return out
}

func lastR(trades []trade, limit int) c.List[c.Last100RBar] {
	var valid []trade
	for _, t := range trades {
		if t.r != nil {
			valid = append(valid, t)
		}
	}
	start := 0
	if limit > 0 && limit < len(valid) {
		start = len(valid) - limit
	}
	const window = 20
	// Warm the first rendered point from prior eligible trades, even when
	// display limits hide some of the rolling window.
	var rolling stats
	warm := max(0, start-window+1)
	for j := warm; j < start; j++ {
		rolling.addTrade(*valid[j].r, valid[j].outcome)
	}
	out := make(c.List[c.Last100RBar], 0, len(valid)-start)
	for j := start; j < len(valid); j++ {
		if j > start && j >= window {
			rolling.removeTrade(*valid[j-window].r, valid[j-window].outcome)
		}
		t := valid[j]
		rolling.addTrade(*t.r, t.outcome)
		out = append(out, c.Last100RBar{TradeID: t.id, CloseOutcome: t.outcome, Symbol: t.symbol, TradingDay: t.day, NetPnL: number(t.net), RealizedR: number(*t.r), Grade: t.grade, RollingWinRate: rolling.winRate(), RollingExpectancy: rolling.expectancy()})
	}
	return out
}
