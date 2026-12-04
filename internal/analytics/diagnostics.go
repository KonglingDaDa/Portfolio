package analytics

import (
	"slices"
	"strconv"
	"strings"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/intraday/tradequery"
)

func dimensionParam(raw string) c.AnalyticsDimension {
	switch v := strings.ToUpper(strings.TrimSpace(raw)); v {
	case "HOLD_BUCKET":
		return c.AnalyticsDimensionHoldDuration
	default:
		return c.AnalyticsDimension(v)
	}
}

func validDimension(v c.AnalyticsDimension) bool {
	return slices.Contains([]c.AnalyticsDimension{c.AnalyticsDimensionSymbol, c.AnalyticsDimensionSession, c.AnalyticsDimensionWeekday, c.AnalyticsDimensionMarketCycle, c.AnalyticsDimensionSetup, c.AnalyticsDimensionHoldDuration, c.AnalyticsDimensionDirection, c.AnalyticsDimensionAdherence, c.AnalyticsDimensionTradeStyle, c.AnalyticsDimensionCloseOutcome}, v)
}

func dimensionLabels(t trade, d c.AnalyticsDimension) []string {
	var v string
	switch d {
	case c.AnalyticsDimensionCloseOutcome:
		v = string(t.outcome)
	case c.AnalyticsDimensionSymbol:
		v = t.symbol
	case c.AnalyticsDimensionSession:
		v = tradequery.Session(t.opened)
	case c.AnalyticsDimensionWeekday:
		v = strconv.Itoa(t.weekday)
	case c.AnalyticsDimensionMarketCycle:
		v = tradequery.LabelKey(strings.TrimSpace(t.cycle))
	case c.AnalyticsDimensionSetup:
		var labels []string
		seen := make(map[string]struct{}, len(t.setups))
		for _, tag := range t.setups {
			tag = strings.TrimSpace(tag)
			if _, ok := seen[tag]; !ok && tag != "" {
				seen[tag] = struct{}{}
				labels = append(labels, tradequery.LabelKey(tag))
			}
		}
		if len(labels) > 0 {
			return labels
		}
	case c.AnalyticsDimensionHoldDuration:
		v = tradequery.HoldBucket(t.closed.Sub(t.opened))
	case c.AnalyticsDimensionDirection:
		v = string(t.direction)
	case c.AnalyticsDimensionAdherence:
		v = string(t.adherence)
	case c.AnalyticsDimensionTradeStyle:
		v = string(t.style)
	}
	if v == "" {
		v = tradequery.UnsetLabel
	}
	return []string{v}
}

func axisLabels(d c.AnalyticsDimension, labels map[string]bool) []string {
	var out []string
	for label := range labels {
		out = append(out, label)
	}
	var order []string
	switch d {
	case c.AnalyticsDimensionCloseOutcome:
		order = []string{string(c.CloseOutcomeTakeProfit), string(c.CloseOutcomeTrailProfit), string(c.CloseOutcomeBreakeven), string(c.CloseOutcomeTrailLoss), string(c.CloseOutcomeStopLoss), tradequery.UnsetLabel}
	case c.AnalyticsDimensionSession:
		order = tradequery.SessionLabels()
	case c.AnalyticsDimensionHoldDuration:
		order = tradequery.HoldLabels()
	}
	if len(order) == 0 {
		slices.Sort(out)
	} else {
		slices.SortFunc(out, func(a, b string) int { return slices.Index(order, a) - slices.Index(order, b) })
	}
	return out
}

func matrix(trades []trade, unit c.Unit, x, y c.AnalyticsDimension) c.CrossMatrix2D {
	out := c.CrossMatrix2D{Unit: unit, X: x, Y: y}
	seenX, seenY := make(map[string]bool), make(map[string]bool)
	type coordinate struct{ x, y string }
	cells := make(map[coordinate]stats)
	for _, t := range trades {
		v, ok := t.metric(unit)
		if !ok {
			continue
		}
		xs, ys := dimensionLabels(t, x), dimensionLabels(t, y)
		for _, a := range xs {
			seenX[a] = true
			for _, b := range ys {
				// Setup is multivalued. Putting it on both axes should not
				// manufacture observations off the diagonal.
				if x == y && a != b {
					continue
				}
				seenY[b] = true
				key := coordinate{a, b}
				s := cells[key]
				s.addTrade(v, t.outcome)
				cells[key] = s
			}
		}
	}
	out.XLabels, out.YLabels = axisLabels(x, seenX), axisLabels(y, seenY)
	// Only observed pairs are emitted (setup cross-products can otherwise be unbounded).
	for key, s := range cells {
		out.Cells = append(out.Cells, c.CrossMatrixCell{X: key.x, Y: key.y, TradeCount: s.size(), WinRate: s.winRate(), ProfitFactor: s.profitFactor(), NetPnL: number(s.net())})
	}
	xi, yi := make(map[string]int, len(out.XLabels)), make(map[string]int, len(out.YLabels))
	for j, label := range out.XLabels {
		xi[label] = j
	}
	for j, label := range out.YLabels {
		yi[label] = j
	}
	slices.SortFunc(out.Cells, func(a, b c.CrossMatrixCell) int {
		if dy := yi[a.Y] - yi[b.Y]; dy != 0 {
			return dy
		}
		return xi[a.X] - xi[b.X]
	})
	return out
}

func excursions(trades []trade) c.List[c.MAEMFEScatterPoint] {
	var points c.List[c.MAEMFEScatterPoint]
	for _, t := range trades {
		if t.mae == nil || t.mfe == nil {
			continue
		}
		var realized *c.Decimal
		if t.r != nil {
			realized = optional(*t.r)
		}
		points = append(points, c.MAEMFEScatterPoint{TradeID: t.id, Symbol: t.symbol, TradingDay: t.day, MAER: number(*t.mae), MFER: number(*t.mfe), RealizedR: realized, Direction: t.direction, Grade: t.grade})
	}
	return points
}

func tilt(trades []trade, unit c.Unit) c.TiltSummary {
	out := c.TiltSummary{Unit: unit}
	for _, t := range trades {
		v, ok := t.metric(unit)
		if !ok {
			continue
		}
		switch tradequery.Tilt(t.grade, t.adherence) {
		case "OFF_PLAN":
			out.OffPlanTradeCount++
			out.OffPlanPnL.Decimal = out.OffPlanPnL.Add(v)
		case "ON_PLAN":
			out.OnPlanTradeCount++
			out.OnPlanPnL.Decimal = out.OnPlanPnL.Add(v)
		default:
			out.UnratedTradeCount++
		}
	}
	out.TiltCost = number(decimal.Max(decimal.Zero, out.OffPlanPnL.Neg()))
	return out
}
