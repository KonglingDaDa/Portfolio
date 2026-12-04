package paagent

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/marketdata"
)

var intervalSeconds = map[c.KlineInterval]int64{"1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400}
var one = decimal.NewFromInt(1)

func dec(d decimal.Decimal) c.Decimal  { return c.Decimal{Decimal: d} }
func ptr(d decimal.Decimal) *c.Decimal { v := dec(d); return &v }
func number(n int64) decimal.Decimal   { return decimal.NewFromInt(n) }
func ratio(a, b decimal.Decimal) decimal.Decimal {
	if b.IsZero() {
		return decimal.Zero
	}
	return a.DivRound(b, 16)
}
func clamp(d decimal.Decimal) decimal.Decimal { return decimal.Min(one, decimal.Max(decimal.Zero, d)) }

func normalizeRequest(r *c.AgentCreateRunRequest) error {
	r.Symbol = strings.ToUpper(strings.TrimSpace(r.Symbol))
	if r.Symbol == "" || len(r.Symbol) > 64 || strings.ContainsAny(r.Symbol, "\x00\r\n/\\") || strings.ContainsFunc(r.Symbol, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) {
		return invalid("请提供有效品种代码")
	}
	if r.BarCount == 0 {
		r.BarCount = 100
	}
	if r.BarCount < 20 || r.BarCount > 500 {
		return invalid("K 线根数必须在 20..500 之间")
	}
	if intervalSeconds[r.Interval] == 0 {
		return invalid("不支持的 K 线周期")
	}
	if r.DataSource == "" {
		r.DataSource = c.AgentDataSourcePublic
	}
	if r.DataSource != c.AgentDataSourcePublic && r.DataSource != c.AgentDataSourceLocal {
		return invalid("不支持的数据源")
	}
	if r.SubmitMode == "" {
		r.SubmitMode = c.AgentSubmitModeAuto
	}
	if r.SubmitMode != c.AgentSubmitModeAuto && r.SubmitMode != c.AgentSubmitModeFull && r.SubmitMode != c.AgentSubmitModeIncremental {
		return invalid("不支持的提交模式")
	}
	if r.Stance == "" {
		r.Stance = c.AgentStanceBalanced
	}
	switch r.Stance {
	case c.AgentStanceConservative, c.AgentStanceBalanced, c.AgentStanceAggressive, c.AgentStanceExtreme:
	default:
		return invalid("不支持的决策倾向")
	}
	return nil
}
func (e *Engine) snapshot(ctx context.Context, r c.AgentCreateRunRequest, refresh bool) (c.AgentRunDetail, error) {
	var d c.AgentRunDetail
	now := time.Now().UTC()
	if refresh && r.DataSource == c.AgentDataSourcePublic {
		// Allow non-trading periods in the public fetch window; the cache read remains count-bounded.
		from := now.Add(-max(5*24*time.Hour, time.Duration(intervalSeconds[r.Interval]*int64((r.BarCount+51)*4))*time.Second))
		result, err := e.market.Fetch(ctx, c.KlineFetchRequest{Symbol: r.Symbol, Interval: r.Interval, FromTime: &from, ToTime: &now})
		if err != nil {
			d.FetchNotice = "公开行情更新失败，使用本地已缓存数据：" + err.Error()
		} else {
			d.FetchNotice = result.Notice
		}
	}
	series, err := e.market.LatestBars(ctx, r.Symbol, r.Interval, r.BarCount+51)
	if err != nil {
		if marketdata.IsInvalidInput(err) {
			return d, invalid(err.Error())
		}
		return d, err
	}
	d.Symbol, d.ProviderSymbol, d.Interval = series.Symbol, series.ProviderSymbol, r.Interval
	d.DataSource, d.BarCount, d.Stance, d.SubmitMode = r.DataSource, r.BarCount, r.Stance, r.SubmitMode
	d.WorkbookID, d.BypassGate = r.WorkbookID, r.BypassGate
	// Classify after fetch and cache reads, using the public feed's clock when present.
	obsUnix := time.Now().Unix()
	if r.DataSource == c.AgentDataSourcePublic {
		obsUnix, d.DataLagSeconds, d.DataDelayed, err = e.market.FeedObservation(ctx, d.Symbol, r.Interval, obsUnix)
		if err != nil {
			return d, err
		}
	}
	computeFeatures(&d, series.Bars, r.BarCount, obsUnix)
	mainAsOf := obsUnix
	if len(d.Bars) > 0 {
		mainAsOf = d.Bars[len(d.Bars)-1].OpenTime + intervalSeconds[d.Interval]
	}
	d.HTFContext = e.buildHTFContext(ctx, r, d.Symbol, mainAsOf, refresh)
	return d, nil
}

type htfCompanion struct {
	role     c.AgentHTFRole
	interval c.KlineInterval
}

func htfCompanionSpecs(main c.KlineInterval) []htfCompanion {
	trend, background := c.AgentHTFRoleTrend, c.AgentHTFRoleBackground
	switch main {
	case "1m":
		return []htfCompanion{{trend, "15m"}, {background, "4h"}}
	case "5m":
		return []htfCompanion{{trend, "1h"}, {background, "1d"}}
	case "15m":
		return []htfCompanion{{trend, "1h"}, {background, "4h"}}
	case "1h":
		return []htfCompanion{{trend, "4h"}, {background, "1d"}}
	case "4h":
		return []htfCompanion{{background, "1d"}}
	}
	return nil
}

func (e *Engine) buildHTFContext(ctx context.Context, r c.AgentCreateRunRequest, symbol string, mainAsOfUnix int64, refresh bool) c.List[c.AgentHTFSummary] {
	const window, warmup = 40, 50
	out := c.List[c.AgentHTFSummary]{}
	for _, spec := range htfCompanionSpecs(r.Interval) {
		s := c.AgentHTFSummary{Role: spec.role, Interval: spec.interval, Status: c.AgentHTFStatusMissing}
		step := intervalSeconds[spec.interval]
		if refresh && r.DataSource == c.AgentDataSourcePublic {
			to := time.Unix(mainAsOfUnix, 0).UTC()
			from := to.Add(-time.Duration(step*(window+warmup)*4) * time.Second)
			fetched, err := e.market.Fetch(ctx, c.KlineFetchRequest{Symbol: symbol, Interval: spec.interval, FromTime: &from, ToTime: &to})
			if err != nil {
				s.Note = "高周期更新失败：" + err.Error()
			} else {
				s.Note = fetched.Notice
			}
		}
		htfAsOf := mainAsOfUnix
		if r.DataSource == c.AgentDataSourcePublic {
			htfCovered, _, _, obsErr := e.market.FeedObservation(ctx, symbol, spec.interval, mainAsOfUnix)
			if obsErr != nil {
				s.Note = appendNote(s.Note, "高周期观测时间读取失败："+obsErr.Error())
			} else {
				htfAsOf = min(mainAsOfUnix, htfCovered)
			}
		}
		// Include an HTF bar only when the entire interval ends at or before both main close and HTF feed coverage.
		series, err := e.market.LatestBarsBefore(ctx, symbol, spec.interval, htfAsOf-step, window+warmup)
		if err != nil {
			s.Note = appendNote(s.Note, "高周期缓存读取失败："+err.Error())
		} else {
			s = summarizeHTF(s, series.Bars, window, htfAsOf)
		}
		out = append(out, s)
	}
	return out
}

func summarizeHTF(s c.AgentHTFSummary, bars []c.KlineBar, window int, asOf int64) c.AgentHTFSummary {
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: s.Interval}}
	computeFeatures(&d, bars, window, asOf)
	s.ClosedBarCount = len(d.Bars)
	if len(d.Bars) < 5 || len(d.BarGeometry) == 0 {
		s.Note = appendNote(s.Note, "已收盘高周期 K 线不足 5 根")
		return s
	}
	last := d.Bars[len(d.Bars)-1]
	w := d.WindowFeatures
	s.Status = c.AgentHTFStatusReady
	s.LatestClosedOpenTime, s.LatestClose = &last.OpenTime, &last.Close
	s.LatestEMA20, s.LatestATR14 = w.LatestEMA20, w.LatestATR14
	s.SwingStructure, s.Zone = w.SwingStructure, w.Zone
	s.CongestionScore = ptr(w.CongestionScore.Round(2))
	s.EMARelation = d.BarGeometry[len(d.BarGeometry)-1].EMARelation
	if len(w.Supports) > 0 {
		s.NearestSupport = &w.Supports[0]
	}
	if len(w.Resistances) > 0 {
		s.NearestResistance = &w.Resistances[0]
	}
	var recent []string
	for i := len(d.BarGeometry) - 1; i >= max(0, len(d.BarGeometry)-5); i-- {
		g := d.BarGeometry[i]
		recent = append(recent, kref(g.Seq)+":"+g.BarType)
	}
	s.RecentSequence = strings.Join(recent, " ")
	return s
}

func appendNote(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	return a + "。" + b
}

// computeFeatures is deterministic and never includes a forming bar in indicators or geometry.
func computeFeatures(d *c.AgentRunDetail, input []c.KlineBar, count int, now int64) {
	bars := slices.Clone(input)
	slices.SortFunc(bars, func(a, b c.KlineBar) int {
		if a.OpenTime < b.OpenTime {
			return -1
		}
		if a.OpenTime > b.OpenTime {
			return 1
		}
		return 0
	})
	closed := make([]c.KlineBar, 0, len(bars))
	for _, b := range bars {
		if b.OpenTime > now {
			continue
		}
		forming := b.OpenTime+intervalSeconds[d.Interval] > now
		if d.Interval == c.KlineInterval1d && now-b.OpenTime > 30*3600 {
			forming = false
		}
		if forming {
			v := c.AgentSnapshotBar{KlineBar: b, Seq: 0, Closed: false}
			d.FormingBar = &v
			continue
		}
		closed = append(closed, b)
	}
	if len(closed) == 0 {
		return
	}
	// Read one extra bar for a possible forming candle, but warm indicators with exactly 50 predecessors.
	closed = closed[max(0, len(closed)-count-50):]
	start := max(0, len(closed)-count)
	ema := make([]*decimal.Decimal, len(closed))
	atr := make([]*decimal.Decimal, len(closed))
	var closeSum, trSum, emaValue, atrValue decimal.Decimal
	// Multiply before dividing to avoid drift from a pre-rounded alpha=2/21.
	for i, b := range closed {
		closeSum = closeSum.Add(b.Close.Decimal)
		tr := b.High.Sub(b.Low.Decimal)
		if i > 0 {
			tr = decimal.Max(tr, b.High.Sub(closed[i-1].Close.Decimal).Abs(), b.Low.Sub(closed[i-1].Close.Decimal).Abs())
		}
		if i < 14 {
			trSum = trSum.Add(tr)
		}
		if i == 13 {
			atrValue = ratio(trSum, number(14))
		} else if i > 13 {
			atrValue = ratio(atrValue.Mul(number(13)).Add(tr), number(14))
		}
		if i >= 13 {
			v := atrValue
			atr[i] = &v
		}
		if i == 19 {
			emaValue = ratio(closeSum, number(20))
		} else if i > 19 {
			emaValue = ratio(b.Close.Sub(emaValue).Mul(number(2)), number(21)).Add(emaValue).Round(16)
		}
		if i >= 19 {
			v := emaValue
			ema[i] = &v
		}
	}
	gapCount, insideCount := 0, 0
	previousGap := "none"
	geometry := make([]c.AgentBarGeometry, len(closed))
	for i, b := range closed {
		span := b.High.Sub(b.Low.Decimal)
		body := b.Close.Sub(b.Open.Decimal).Abs()
		g := c.AgentBarGeometry{Seq: len(closed) - i, OpenTime: b.OpenTime, BarType: "other", BodyRatio: dec(ratio(body, span)), UpperWickRatio: dec(ratio(b.High.Sub(decimal.Max(b.Open.Decimal, b.Close.Decimal)), span)), LowerWickRatio: dec(ratio(decimal.Min(b.Open.Decimal, b.Close.Decimal).Sub(b.Low.Decimal), span)), ClosePosition: dec(ratio(b.Close.Sub(b.Low.Decimal), span)), EMARelation: "unavailable", GapBar: "none", InsideSeq: "none", BreakoutPrev: "none", FollowThrough: "none", VolumeState: "unavailable"}
		inside, outside := false, false
		if i > 0 {
			p := closed[i-1]
			inside = b.High.LessThanOrEqual(p.High.Decimal) && b.Low.GreaterThanOrEqual(p.Low.Decimal)
			outside = b.High.GreaterThan(p.High.Decimal) && b.Low.LessThan(p.Low.Decimal)
			overlap := decimal.Max(decimal.Zero, decimal.Min(b.High.Decimal, p.High.Decimal).Sub(decimal.Max(b.Low.Decimal, p.Low.Decimal)))
			g.OverlapPrevRatio = ptr(ratio(overlap, span))
			if b.Close.GreaterThan(p.High.Decimal) {
				g.BreakoutPrev = "bullish"
			} else if b.Close.LessThan(p.Low.Decimal) {
				g.BreakoutPrev = "bearish"
			}
			if geometry[i-1].BreakoutPrev == "bullish" {
				if b.Close.GreaterThan(p.Close.Decimal) {
					g.FollowThrough = "bullish"
				} else {
					g.FollowThrough = "failed"
				}
			}
			if geometry[i-1].BreakoutPrev == "bearish" {
				if b.Close.LessThan(p.Close.Decimal) {
					g.FollowThrough = "bearish"
				} else {
					g.FollowThrough = "failed"
				}
			}
		}
		switch {
		case span.IsZero():
			g.BarType = "flat"
		case inside:
			g.BarType = "inside"
		case outside && b.Close.GreaterThanOrEqual(b.Open.Decimal):
			g.BarType = "outside_bull"
		case outside:
			g.BarType = "outside_bear"
		case ratio(body, span).LessThanOrEqual(decimal.RequireFromString("0.2")):
			g.BarType = "doji"
		case ratio(body, span).GreaterThanOrEqual(decimal.RequireFromString("0.6")) && b.Close.GreaterThan(b.Open.Decimal):
			g.BarType = "trend_bull"
		case ratio(body, span).GreaterThanOrEqual(decimal.RequireFromString("0.6")):
			g.BarType = "trend_bear"
		}
		if inside {
			insideCount++
		} else {
			insideCount = 0
		}
		if insideCount >= 3 {
			g.InsideSeq = "iii"
		} else if insideCount == 2 {
			g.InsideSeq = "ii"
		}
		g.IOIPattern = i >= 2 && inside && (geometry[i-1].BarType == "outside_bull" || geometry[i-1].BarType == "outside_bear") && geometry[i-2].BarType == "inside"
		if atr[i] != nil {
			g.RangeATRRatio = ptr(ratio(span, *atr[i]))
		}
		if ema[i] != nil {
			switch {
			case b.Low.GreaterThan(*ema[i]):
				g.EMARelation = "above"
				g.GapBar = "above"
			case b.High.LessThan(*ema[i]):
				g.EMARelation = "below"
				g.GapBar = "below"
			default:
				g.EMARelation = "touching"
			}
		}
		if g.GapBar == "none" {
			gapCount = 0
		} else if g.GapBar == previousGap {
			gapCount++
		} else {
			gapCount = 1
		}
		g.EMAGapCount = gapCount
		previousGap = g.GapBar
		if b.Volume != nil {
			sum := decimal.Zero
			n := 0
			for k := max(0, i-20); k < i; k++ {
				if closed[k].Volume != nil {
					sum = sum.Add(closed[k].Volume.Decimal)
					n++
				}
			}
			if n > 0 && sum.IsPositive() {
				v := ratio(b.Volume.Decimal, ratio(sum, number(int64(n))))
				g.VolumeState = "normal"
				if v.GreaterThan(decimal.RequireFromString("1.5")) {
					g.VolumeState = "high"
				} else if v.LessThan(decimal.RequireFromString("0.5")) {
					g.VolumeState = "low"
				}
			}
		}
		geometry[i] = g
		if i >= start {
			d.Bars = append(d.Bars, c.AgentSnapshotBar{KlineBar: b, Seq: len(closed) - i, Closed: true})
			d.BarGeometry = append(d.BarGeometry, g)
			if ema[i] != nil {
				d.EMA20 = append(d.EMA20, c.EmaPoint{OpenTime: b.OpenTime, Value: dec(*ema[i])})
			}
		}
	}
	d.WindowFeatures = windowFeatures(d.Bars, d.BarGeometry)
	if v := ema[len(ema)-1]; v != nil {
		d.WindowFeatures.LatestEMA20 = ptr(*v)
	}
	if v := atr[len(atr)-1]; v != nil {
		w := &d.WindowFeatures
		w.LatestATR14 = ptr(*v)
		width := w.RangeHigh.Sub(w.RangeLow.Decimal)
		w.RangeWidthATR = ptr(ratio(width, *v))
		if w.PullbackDepthATR != nil {
			w.PullbackDepthATR = ptr(ratio(w.PullbackDepthATR.Decimal, *v))
		}
		compressed := clamp(one.Sub(ratio(width, v.Mul(number(10)))))
		w.CongestionScore = ptr(clamp(w.CongestionScore.Decimal.Add(compressed.Mul(decimal.RequireFromString("0.25")))))
	}
}

type pivot struct {
	index int
	value decimal.Decimal
	high  bool
}

func windowFeatures(bars []c.AgentSnapshotBar, geometry []c.AgentBarGeometry) c.AgentWindowFeatures {
	w := c.AgentWindowFeatures{ClosedBarCount: len(bars), SwingStructure: "MIXED", Zone: "middle", BreakoutQuality: "none"}
	if len(bars) == 0 {
		return w
	}
	last := bars[len(bars)-1]
	high, low := last.High.Decimal, last.Low.Decimal
	for _, b := range bars[max(0, len(bars)-40):] {
		high = decimal.Max(high, b.High.Decimal)
		low = decimal.Min(low, b.Low.Decimal)
	}
	w.RangeHigh, w.RangeLow = ptr(high), ptr(low)
	width := high.Sub(low)
	position := ratio(last.Close.Sub(low), width)
	w.PricePosition = ptr(position)
	if position.LessThan(ratio(one, number(3))) {
		w.Zone = "lower"
	} else if position.GreaterThan(ratio(number(2), number(3))) {
		w.Zone = "upper"
	}
	w.MeasuredMoveUp, w.MeasuredMoveDown = ptr(high.Add(width)), ptr(low.Sub(width))
	overlap := decimal.Zero
	special := 0
	n := 0
	for _, g := range geometry[max(0, len(geometry)-10):] {
		if g.OverlapPrevRatio != nil {
			overlap = overlap.Add(g.OverlapPrevRatio.Decimal)
			n++
		}
		if g.BarType == "inside" || g.BarType == "doji" || g.BarType == "flat" {
			special++
		}
	}
	mean := ratio(overlap, number(int64(n)))
	w.OverlapMean10 = ptr(mean)
	w.CongestionScore = ptr(mean.Mul(decimal.RequireFromString("0.5")).Add(ratio(number(int64(special)), number(int64(min(10, len(geometry))))).Mul(decimal.RequireFromString("0.25"))))
	var highs, lows []pivot
	var pivots []pivot
	// Endpoints have no confirming neighbor and must never be classified as pivots.
	for i := 1; i < len(bars)-1; i++ {
		b := bars[i]
		if b.High.GreaterThan(bars[i-1].High.Decimal) && b.High.GreaterThan(bars[i+1].High.Decimal) {
			p := pivot{i, b.High.Decimal, true}
			highs = append(highs, p)
			pivots = append(pivots, p)
		}
		if b.Low.LessThan(bars[i-1].Low.Decimal) && b.Low.LessThan(bars[i+1].Low.Decimal) {
			p := pivot{i, b.Low.Decimal, false}
			lows = append(lows, p)
			pivots = append(pivots, p)
		}
	}
	if len(highs) >= 2 && len(lows) >= 2 {
		hh := highs[len(highs)-1].value.Cmp(highs[len(highs)-2].value)
		ll := lows[len(lows)-1].value.Cmp(lows[len(lows)-2].value)
		if hh > 0 && ll > 0 {
			w.SwingStructure = "HH_HL"
		} else if hh < 0 && ll < 0 {
			w.SwingStructure = "LL_LH"
		}
	}
	var support, resistance []decimal.Decimal
	levels := []decimal.Decimal{high, low}
	for _, p := range pivots {
		levels = append(levels, p.value)
	}
	seen := map[string]bool{}
	for _, v := range levels {
		if seen[v.String()] {
			continue
		}
		seen[v.String()] = true
		if v.LessThan(last.Close.Decimal) {
			support = append(support, v)
		} else if v.GreaterThan(last.Close.Decimal) {
			resistance = append(resistance, v)
		}
	}
	slices.SortFunc(support, func(a, b decimal.Decimal) int { return b.Cmp(a) })
	slices.SortFunc(resistance, func(a, b decimal.Decimal) int { return a.Cmp(b) })
	for _, v := range support[:min(3, len(support))] {
		w.Supports = append(w.Supports, dec(v))
	}
	for _, v := range resistance[:min(3, len(resistance))] {
		w.Resistances = append(w.Resistances, dec(v))
	}
	if len(pivots) > 0 {
		latest := pivots[len(pivots)-1] // chronological append means minimum Seq, not maximum Seq
		w.PullbackBars = len(bars) - 1 - latest.index
		depth := decimal.Zero
		oppositeBefore := false
		for i := latest.index + 1; i < len(bars); i++ {
			b := bars[i]
			opposite := false
			if latest.high {
				depth = decimal.Max(depth, latest.value.Sub(b.Low.Decimal))
				opposite = b.Close.LessThan(bars[i-1].Close.Decimal)
			} else {
				depth = decimal.Max(depth, b.High.Sub(latest.value))
				opposite = b.Close.GreaterThan(bars[i-1].Close.Decimal)
			}
			if opposite && !oppositeBefore {
				w.PullbackAttempts++
			}
			oppositeBefore = opposite
		}
		w.PullbackDepthATR = ptr(depth)
		for i := len(pivots) - 2; i >= 0; i-- {
			if pivots[i].high != latest.high && pivots[i].index < latest.index {
				leg := latest.value.Sub(pivots[i].value).Abs()
				w.LegProjectionUp = ptr(latest.value.Add(leg))
				w.LegProjectionDown = ptr(latest.value.Sub(leg))
				break
			}
		}
	}
	// Assess the latest recent close breakout against the preceding envelope, then its survival.
	for i := len(bars) - 1; i >= max(1, len(bars)-10); i-- {
		hi, lo := bars[i-1].High.Decimal, bars[i-1].Low.Decimal
		for k := max(0, i-20); k < i; k++ {
			hi = decimal.Max(hi, bars[k].High.Decimal)
			lo = decimal.Min(lo, bars[k].Low.Decimal)
		}
		up, down := bars[i].Close.GreaterThan(hi), bars[i].Close.LessThan(lo)
		if !up && !down {
			continue
		}
		w.BreakoutQuality = "surviving"
		if i == len(bars)-1 {
			w.BreakoutQuality = "unconfirmed"
		}
		for k := i + 1; k < len(bars); k++ {
			if (up && bars[k].Close.LessThanOrEqual(hi)) || (down && bars[k].Close.GreaterThanOrEqual(lo)) {
				w.BreakoutQuality = "failed"
				break
			}
		}
		break
	}
	return w
}
func enoughBars(d c.AgentRunDetail) error {
	if len(d.Bars) < 20 {
		return invalid("可用已收盘 K 线不足 20 根，请先拉取行情或导入 CSV")
	}
	return nil
}
func kref(seq int) string { return fmt.Sprintf("K%d", seq) }
