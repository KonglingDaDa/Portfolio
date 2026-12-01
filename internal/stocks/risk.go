package stocks

import (
	"math"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const tradingDaysPerYear = 252

func easterSunday(year int) time.Time {
	a := year % 19
	b, cRem := year/100, year%100
	d, e := b/4, b%4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i, k := cRem/4, cRem%4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	month := (h + l - 7*m + 114) / 31
	day := ((h + l - 7*m + 114) % 31) + 1
	return time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
}

func observedHoliday(year int, month time.Month, day int) time.Time {
	d := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	switch d.Weekday() {
	case time.Saturday:
		return d.AddDate(0, 0, -1)
	case time.Sunday:
		return d.AddDate(0, 0, 1)
	default:
		return d
	}
}

// Historical unscheduled full-day NYSE closures (presidential days of mourning, weather, emergencies).
var nyseSpecialClosures = map[string]bool{
	"2025-01-09": true, // National Day of Mourning (Jimmy Carter)
	"2018-12-05": true, // National Day of Mourning (George H.W. Bush)
	"2012-10-29": true, // Hurricane Sandy
	"2012-10-30": true, // Hurricane Sandy
	"2007-01-02": true, // National Day of Mourning (Gerald R. Ford)
	"2004-06-11": true, // National Day of Mourning (Ronald Reagan)
	"2001-09-11": true,
	"2001-09-12": true,
	"2001-09-13": true,
	"2001-09-14": true,
}

func isNYSEMarketOpen(d time.Time) bool {
	wd := d.Weekday()
	if wd == time.Saturday || wd == time.Sunday {
		return false
	}
	if nyseSpecialClosures[d.Format(time.DateOnly)] {
		return false
	}
	y, m, day := d.Date()
	// New Year's Day (NYSE does not close Dec 31 when Jan 1 is Saturday; Sunday Jan 1 is observed Jan 2)
	if m == time.January && (day == 1 || (day == 2 && wd == time.Monday)) {
		return false
	}
	if (m == time.January || m == time.February) && wd == time.Monday && day >= 15 && day <= 21 {
		return false // MLK Jr. Day & Presidents' Day
	}
	if m == time.May && wd == time.Monday && day >= 25 {
		return false // Memorial Day
	}
	if y >= 2022 && d.Equal(observedHoliday(y, time.June, 19)) {
		return false // Juneteenth
	}
	if d.Equal(observedHoliday(y, time.July, 4)) {
		return false // Independence Day
	}
	if m == time.September && wd == time.Monday && day <= 7 {
		return false // Labor Day
	}
	if m == time.November && wd == time.Thursday && day >= 22 && day <= 28 {
		return false // Thanksgiving Day
	}
	if d.Equal(observedHoliday(y, time.December, 25)) {
		return false // Christmas Day
	}
	goodFriday := easterSunday(y).AddDate(0, 0, -2)
	return !d.Equal(goodFriday)
}

func consecutiveSessions(d0, d1 time.Time) bool {
	if !d1.After(d0) || d1.Sub(d0) > 6*24*time.Hour {
		return false
	}
	for mid := d0.AddDate(0, 0, 1); mid.Before(d1); mid = mid.AddDate(0, 0, 1) {
		if isNYSEMarketOpen(mid) {
			return false
		}
	}
	return true
}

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
		if !consecutiveSessions(d0, d1) {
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
