package stocks

import (
	"math"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const (
	tradingDaysPerYear = 252
	maxSessionGapDays  = 5 // covers weekends and exchange holiday long weekends
)

type riskPoint struct {
	date  string
	level float64
}
type riskSeries []riskPoint

func (s *riskSeries) add(date string, level decimal.Decimal) {
	v := level.InexactFloat64()
	if !math.IsInf(v, 0) && !math.IsNaN(v) {
		*s = append(*s, riskPoint{date, v})
	}
}

type returnInterval struct{ start, end string }
type riskReturn struct {
	period returnInterval
	value  float64
}

// dailyReturns emits only genuine session-to-session returns (1..5 calendar days)
// and reports whether the series had uninterrupted daily quote coverage.
func (s riskSeries) dailyReturns() (out []riskReturn, complete bool) {
	if len(s) < 2 {
		return nil, false
	}
	complete = true
	for i := 1; i < len(s); i++ {
		start, end := s[i-1], s[i]
		d0, err0 := parseDay(start.date)
		d1, err1 := parseDay(end.date)
		if err0 != nil || err1 != nil || start.level <= 0 {
			complete = false
			continue
		}
		gapDays := int(math.Round(d1.Sub(d0).Hours() / 24))
		if gapDays < 1 || gapDays > maxSessionGapDays {
			complete = false
			continue
		}
		out = append(out, riskReturn{returnInterval{start.date, end.date}, end.level/start.level - 1})
	}
	return out, complete && len(out) == len(s)-1
}

func number(v float64) *c.Decimal {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return ptr(decimal.NewFromFloat(v).Round(10))
}

func (p performanceReport) risk(prefs c.StockPrefs) c.List[c.StockRiskMetrics] {
	ids := [3]string{"PORTFOLIO", "SPY", "QQQ"}
	rf := math.Pow(1+prefs.RiskFreePct.InexactFloat64()/100, 1.0/tradingDaysPerYear) - 1
	out := make(c.List[c.StockRiskMetrics], len(ids))
	var daily [3][]riskReturn
	var complete [3]bool
	for i, id := range ids {
		series := p.riskSamples[i]
		daily[i], complete[i] = series.dailyReturns()
		row := riskStats{c.StockRiskMetrics{Series: id, ObservedDays: len(daily[i])}}
		row.dailyMetrics(series, daily[i], complete[i], rf)
		drawdown := series
		if i == 0 && p.maxDrawdown != nil {
			// The portfolio's published drawdown includes valuations triggered by
			// ledger events, even on dates without a new closing price.
			drawdown = nil
			if len(p.equity) > 0 {
				drawdown.add(p.equity[0].Date, one)
			}
			for _, pt := range p.equity {
				if pt.PortfolioReturnPct != nil {
					drawdown.add(pt.Date, one.Add(pt.PortfolioReturnPct.Shift(-2)))
				}
			}
		}
		row.drawdown(drawdown)
		if i == 0 {
			row.MaxDrawdownPct = p.maxDrawdown
		}
		if row.CAGRPct != nil && row.MaxDrawdownPct != nil && row.MaxDrawdownPct.IsPositive() {
			row.Calmar = number(row.CAGRPct.InexactFloat64() / row.MaxDrawdownPct.InexactFloat64())
		}
		row.monthlyMetrics(p.months, i)
		out[i] = row.StockRiskMetrics
	}
	main := 1
	if prefs.Benchmark == "QQQ" {
		main = 2
	}
	if complete[0] && complete[main] {
		primary := riskStats{out[0]}
		primary.relative(daily[0], daily[main])
		out[0] = primary.StockRiskMetrics
	}
	return out
}

type riskStats struct{ c.StockRiskMetrics }

func (o *riskStats) dailyMetrics(s riskSeries, returns []riskReturn, complete bool, rf float64) {
	if len(s) >= 2 {
		start, err0 := parseDay(s[0].date)
		end, err1 := parseDay(s[len(s)-1].date)
		elapsedDays := end.Sub(start).Hours() / 24
		if err0 == nil && err1 == nil && elapsedDays >= 60 && s[0].level > 0 && s[len(s)-1].level > 0 {
			o.CAGRPct = number(100 * (math.Pow(s[len(s)-1].level/s[0].level, 365.0/elapsedDays) - 1))
		}
	}
	if len(returns) == 0 {
		return
	}
	best, worst := returns[0].value, returns[0].value
	var sum, downside float64
	for _, r := range returns {
		sum += r.value
		shortfall := min(r.value-rf, 0)
		downside += shortfall * shortfall
		best, worst = max(best, r.value), min(worst, r.value)
	}
	o.BestDayPct, o.WorstDayPct = number(100*best), number(100*worst)
	if !complete || len(returns) < 2 {
		return
	}
	n := float64(len(returns))
	avg := sum / n
	var variance float64
	for _, r := range returns {
		delta := r.value - avg
		variance += delta * delta
	}
	vol := math.Sqrt(variance / (n - 1) * tradingDaysPerYear)
	o.VolatilityPct = number(100 * vol)
	if vol > 0 {
		o.Sharpe = number((avg - rf) * tradingDaysPerYear / vol)
	}
	if downside > 0 {
		o.Sortino = number((avg - rf) * math.Sqrt(tradingDaysPerYear*n/downside))
	}
}

func (o *riskStats) drawdown(s riskSeries) {
	if len(s) < 2 || s[0].level <= 0 {
		return
	}
	peak, record := s[0], 0.0
	o.MaxDrawdownPct = ptr(zero())
	var deepestPeak float64
	for _, p := range s[1:] {
		drop := 1 - p.level/peak.level
		if drop > record {
			record = drop
			start, low := peak.date, p.date
			o.DrawdownPeak, o.DrawdownTrough, o.DrawdownRecovery = &start, &low, nil
			deepestPeak = peak.level
		} else if o.DrawdownTrough != nil && o.DrawdownRecovery == nil && p.level >= deepestPeak {
			recovery := p.date
			o.DrawdownRecovery = &recovery
		}
		if p.level >= peak.level {
			peak = p
		}
	}
	o.MaxDrawdownPct = number(100 * record)
}

func (o *riskStats) monthlyMetrics(months c.List[c.StockMonthlyReturn], series int) {
	for _, m := range months {
		v := [3]*c.Decimal{m.ReturnPct, m.SPYReturnPct, m.QQQReturnPct}[series]
		if v == nil {
			continue
		}
		o.TotalMonths++
		if v.IsPositive() {
			o.PositiveMonths++
		}
		if o.BestMonthPct == nil || v.GreaterThan(o.BestMonthPct.Decimal) {
			o.BestMonthPct = v
		}
		if o.WorstMonthPct == nil || v.LessThan(o.WorstMonthPct.Decimal) {
			o.WorstMonthPct = v
		}
	}
}

// Only compare returns from identical close-to-close intervals. A gap in one
// series cannot be compared against a single day of the other. Capture ratios
// use geometrically linked returns on benchmark up/down observations.
func (o *riskStats) relative(portfolio, benchmark []riskReturn) {
	baselines := make(map[returnInterval]float64, len(benchmark))
	for _, b := range benchmark {
		baselines[b.period] = b.value
	}
	type pair struct{ p, b float64 }
	var pairs []pair
	var ps, bs float64
	var up, down capture
	for _, r := range portfolio {
		b, ok := baselines[r.period]
		if !ok {
			continue
		}
		pairs = append(pairs, pair{r.value, b})
		ps += r.value
		bs += b
		if b > 0 {
			up.add(r.value, b)
		} else if b < 0 {
			down.add(r.value, b)
		}
	}
	o.UpCapturePct, o.DownCapturePct = up.ratio(), down.ratio()
	if len(pairs) < 2 {
		return
	}
	n := float64(len(pairs))
	pa, ba := ps/n, bs/n
	var pv, bv, cov, tracking float64
	for _, r := range pairs {
		p, b := r.p-pa, r.b-ba
		pv += p * p
		bv += b * b
		cov += p * b
		tracking += (p - b) * (p - b)
	}
	if bv > 0 {
		o.Beta = number(cov / bv)
	}
	if bv > 0 && pv > 0 {
		o.Correlation = number(max(-1, min(1, cov/math.Sqrt(pv*bv))))
	}
	te := math.Sqrt(tracking / (n - 1) * tradingDaysPerYear)
	o.TrackingErrorPct = number(100 * te)
	if te > 0 {
		o.InformationRatio = number((pa - ba) * tradingDaysPerYear / te)
	}
}

type capture struct {
	p, b  float64
	count int
}

func (c *capture) add(p, b float64) {
	c.p += math.Log1p(p)
	c.b += math.Log1p(b)
	c.count++
}

func (c capture) ratio() *c.Decimal {
	if c.count == 0 {
		return nil
	}
	n := float64(c.count)
	return number(100 * math.Expm1(c.p/n) / math.Expm1(c.b/n))
}
