package analytics

import (
	"fmt"
	"testing"

	"github.com/shopspring/decimal"
	"pgregory.net/rapid"
	c "portfolio/internal/contracts"
)

func TestPropertyCloseOutcomeStatsAndRollingWindow(t *testing.T) {
	outcomes := []c.CloseOutcome{c.CloseOutcomeUnset, c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit, c.CloseOutcomeBreakeven, c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss}
	rapid.Check(t, func(rt *rapid.T) {
		n := rapid.IntRange(1, 120).Draw(rt, "size")
		trades := make([]trade, n)
		var s stats
		var total, gains, pain, winSum, lossSum decimal.Decimal
		wins, losses, flat := 0, 0, 0
		for i := range trades {
			value := decimal.New(rapid.Int64Range(-100000000, 100000000).Draw(rt, "value"), rapid.Int32Range(-12, 2).Draw(rt, "scale"))
			outcome := rapid.SampledFrom(outcomes).Draw(rt, "outcome")
			trades[i] = trade{id: fmt.Sprint(i), net: value, r: &value, outcome: outcome}
			s.addTrade(value, outcome)
			total = total.Add(value)
			if value.IsPositive() {
				gains = gains.Add(value)
			}
			if value.IsNegative() {
				pain = pain.Add(value)
			}
			cls := value.Sign()
			switch outcome {
			case c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit:
				cls = 1
			case c.CloseOutcomeStopLoss, c.CloseOutcomeTrailLoss:
				cls = -1
			case c.CloseOutcomeBreakeven:
				cls = 0
			}
			switch cls {
			case 1:
				wins++
				winSum = winSum.Add(value)
			case -1:
				losses++
				lossSum = lossSum.Add(value)
			default:
				flat++
			}
		}
		if s.wins != wins || s.losses != losses || s.flat != flat || !s.net().Equal(total) || !s.winSum.Equal(winSum) || !s.lossSum.Equal(lossSum) {
			rt.Fatalf("classification/net conservation: %+v", s)
		}
		if s.expectancy() == nil || !s.expectancy().Equal(total.DivRound(count(n), 24)) {
			rt.Fatal("expectancy lost a fee or flat sample")
		}
		if wins+losses == 0 {
			if s.winRate() != nil {
				rt.Fatal("flat-only rate must be nil")
			}
		} else if !s.winRate().Equal(count(wins).Mul(count(100)).DivRound(count(wins+losses), 24)) {
			rt.Fatal("wrong denominator")
		}
		if pain.IsZero() {
			if s.profitFactor() != nil {
				rt.Fatal("zero gross pain must be nil")
			}
		} else if !s.profitFactor().Equal(gains.DivRound(pain.Abs(), 24)) || s.profitFactor().IsNegative() {
			rt.Fatal("PF used classification instead of monetary signs")
		}
		if wins == 0 || losses == 0 || !winSum.IsPositive() || !lossSum.IsNegative() {
			if s.payoff() != nil {
				rt.Fatal("undefined payoff must be nil")
			}
		}
		bars := lastR(trades, 15)
		for i, b := range bars {
			end := n - len(bars) + i
			var expected stats
			for j := max(0, end-19); j <= end; j++ {
				expected.addTrade(*trades[j].r, trades[j].outcome)
			}
			rate := expected.winRate()
			if (rate == nil) != (b.RollingWinRate == nil) || rate != nil && !rate.Equal(b.RollingWinRate.Decimal) {
				rt.Fatal("rolling win rate mismatch")
			}
			if b.CloseOutcome != trades[end].outcome || !b.RollingExpectancy.Equal(expected.expectancy().Decimal) {
				rt.Fatal("rolling outcome or fee lost")
			}
		}
		for _, tr := range trades {
			s.removeTrade(tr.net, tr.outcome)
		}
		if s.size() != 0 || !s.net().IsZero() || !s.winSum.IsZero() || !s.lossSum.IsZero() || !s.grossGains.IsZero() || !s.grossPain.IsZero() {
			rt.Fatalf("add/remove failed to invert: %+v", s)
		}
	})
}

func TestCloseOutcomeStreakTransparencyAndCrossSignPayoff(t *testing.T) {
	value := func(s string) decimal.Decimal { return decimal.RequireFromString(s) }
	trades := []trade{{net: value("-100"), outcome: c.CloseOutcomeStopLoss}, {net: value("-3.4"), outcome: c.CloseOutcomeBreakeven}, {net: value("1"), outcome: c.CloseOutcomeTrailLoss}}
	got := streaks(trades, c.UnitUSD)
	if got.CurrentStreak != -2 || got.MaxLossStreak != 2 {
		t.Fatalf("breakeven erased or incremented losses: %+v", got)
	}
	trades = append(trades, trade{net: decimal.Zero})
	if streaks(trades, c.UnitUSD).CurrentStreak != 0 {
		t.Fatal("legacy unmarked zero must reset")
	}
	trades = append(trades, trade{net: value("-1"), outcome: c.CloseOutcomeTakeProfit}, trade{net: value("-3.4"), outcome: c.CloseOutcomeBreakeven}, trade{net: value("10"), outcome: c.CloseOutcomeTrailProfit})
	if got := streaks(trades, c.UnitUSD); got.CurrentStreak != 2 || got.MaxWinStreak != 2 {
		t.Fatalf("breakeven erased win streak: %+v", got)
	}
	var s stats
	s.addTrade(value("-3"), c.CloseOutcomeTakeProfit)
	s.addTrade(value("2"), c.CloseOutcomeTrailLoss)
	if s.payoff() != nil || s.profitFactor() == nil || s.profitFactor().IsNegative() {
		t.Fatalf("cross-sign payoff/PF: %+v", s)
	}
}
