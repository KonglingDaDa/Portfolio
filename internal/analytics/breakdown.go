package analytics

import (
	"net/http"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

func (s engine) breakdown(w http.ResponseWriter, r *http.Request) {
	dim := dimensionParam(r.URL.Query().Get("dimension"))
	if !validDimension(dim) {
		fail(w, r, badRequest("Invalid analytics dimension"))
		return
	}
	s.onTrades(func(trades []trade, f filter) any { return buildBreakdown(trades, f.unit, dim) })(w, r)
}

func buildBreakdown(trades []trade, unit c.Unit, dimension c.AnalyticsDimension) c.DimensionBreakdown {
	out := c.DimensionBreakdown{Unit: unit, Dimension: dimension, Streaks: streaks(trades, unit)}
	labels := make(map[string]bool)
	buckets := make(map[string]stats)
	for _, t := range trades {
		v, ok := t.metric(unit)
		if !ok {
			continue
		}
		for _, label := range dimensionLabels(t, dimension) {
			labels[label] = true
			s := buckets[label]
			s.addTrade(v, t.outcome)
			buckets[label] = s
		}
	}
	for _, label := range axisLabels(dimension, labels) {
		s := buckets[label]
		out.Buckets = append(out.Buckets, c.DimensionBucket{
			Key: label, TradeCount: s.size(), Wins: s.wins, Losses: s.losses, BreakEven: s.flat,
			WinRate: s.winRate(), AvgWin: divide(s.winSum, count(s.wins)), AvgLoss: divide(s.lossSum, count(s.losses)),
			PayoffRatio: s.payoff(), ProfitFactor: s.profitFactor(), Expectancy: s.expectancy(), NetPnL: number(s.net()),
		})
	}
	return out
}

type mean struct {
	sum decimal.Decimal
	n   int
}

func (m *mean) add(v decimal.Decimal) { m.sum = m.sum.Add(v); m.n++ }
func (m mean) value() *c.Decimal      { return divide(m.sum, count(m.n)) }

func streaks(trades []trade, unit c.Unit) c.StreakSummary {
	var out c.StreakSummary
	var mae, mfe, capture mean
	one := decimal.NewFromInt(1)
	for _, t := range trades {
		if v, ok := t.metric(unit); ok && t.outcome != c.CloseOutcomeBreakeven {
			switch c.ClassifyCloseOutcome(t.outcome, v.Sign()) {
			case 1:
				out.CurrentStreak = max(out.CurrentStreak, 0) + 1
				out.MaxWinStreak = max(out.MaxWinStreak, out.CurrentStreak)
			case -1:
				out.CurrentStreak = min(out.CurrentStreak, 0) - 1
				out.MaxLossStreak = max(out.MaxLossStreak, -out.CurrentStreak)
			default:
				out.CurrentStreak = 0
			}
		}
		if t.mae != nil {
			mae.add(*t.mae)
		}
		if t.mfe != nil {
			mfe.add(*t.mfe)
			if t.r != nil && t.mfe.Cmp(one) >= 0 {
				capture.add(t.r.DivRound(*t.mfe, divisionPlaces))
			}
		}
	}
	out.AvgMAER, out.AvgMFER, out.AvgCaptureRatio = mae.value(), mfe.value(), capture.value()
	return out
}
