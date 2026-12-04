package journal

import (
	"testing"
	"time"

	"github.com/shopspring/decimal"
	"pgregory.net/rapid"
	c "portfolio/internal/contracts"
)

func outcomeTrade(id string, outcome c.CloseOutcome, net string, minute int) c.TradeDetail {
	at := time.Date(2026, 11, 25, 14, minute, 0, 0, time.UTC)
	return c.TradeDetail{Trade: c.Trade{ID: id, OpenedAt: at, ClosedAt: &at, CloseOutcome: outcome, NetPnL: money(decimal.RequireFromString(net))}}
}

func TestCloseOutcomeJournalMetricsStreakAndEvidence(t *testing.T) {
	trades := []c.TradeDetail{outcomeTrade("stop", c.CloseOutcomeStopLoss, "-100", 30), outcomeTrade("flat", c.CloseOutcomeBreakeven, "-3.40", 31), outcomeTrade("win", c.CloseOutcomeTrailProfit, "200", 32)}
	p := Performance(trades)
	if p.WinRate == nil || p.WinRate.String() != "50" || p.NetPnL.String() != "96.6" {
		t.Fatalf("performance: %+v", p)
	}
	rules := map[c.RedLineKey]c.RedLineRule{consecutiveLosses: {Enabled: true, Threshold: money(decimal.NewFromInt(2))}}
	check := func(trades []c.TradeDetail, want string, breached bool) {
		t.Helper()
		result := discipline(trades, rules)
		for _, line := range result.RedLines {
			if line.Key == consecutiveLosses {
				if line.Actual.String() != want || (line.Status == c.DisciplineStatusBreached) != breached {
					t.Fatalf("streak: %+v", line)
				}
				return
			}
		}
		t.Fatal("missing streak red line")
	}
	check(trades, "1", false)
	// A fee-negative breakeven neither increases nor wipes out a previous stop.
	secondStop := outcomeTrade("trail-loss", c.CloseOutcomeTrailLoss, "0.01", 32)
	check([]c.TradeDetail{trades[0], trades[1], secondStop}, "2", true)
	zero := outcomeTrade("legacy-zero", c.CloseOutcomeUnset, "0", 31)
	check([]c.TradeDetail{trades[0], zero, secondStop}, "1", false)
	if flat := Performance(trades[1:2]); flat.WinRate != nil || flat.NetPnL.String() != "-3.4" {
		t.Fatalf("flat-only: %+v", flat)
	}
	before := DayEvidenceHash(seed, "2026-11-25", trades, c.RedLines{})
	trades[1].CloseOutcome = c.CloseOutcomeTrailLoss
	if before == DayEvidenceHash(seed, "2026-11-25", trades, c.RedLines{}) {
		t.Fatal("changed close outcome did not invalidate AI evidence")
	}
}

func TestPropertyCloseOutcomeJournalWinRate(t *testing.T) {
	rapid.Check(t, func(rt *rapid.T) {
		size := rapid.IntRange(0, 60).Draw(rt, "size")
		var trades []c.TradeDetail
		wins, losses := int64(0), int64(0)
		total := decimal.Zero
		for i := 0; i < size; i++ {
			label := rapid.SampledFrom([]c.CloseOutcome{c.CloseOutcomeUnset, c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit, c.CloseOutcomeBreakeven, c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss}).Draw(rt, "outcome")
			net := decimal.New(rapid.Int64Range(-100000, 100000).Draw(rt, "cents"), -2)
			trades = append(trades, outcomeTrade("trade", label, net.String(), i))
			total = total.Add(net)
			cls := net.Sign()
			switch label {
			case c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit:
				cls = 1
			case c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss:
				cls = -1
			case c.CloseOutcomeBreakeven:
				cls = 0
			}
			if cls > 0 {
				wins++
			} else if cls < 0 {
				losses++
			}
		}
		p := Performance(trades)
		if p.TradeCount != size || !p.NetPnL.Equal(total) {
			rt.Fatal("count or monetary conservation failed")
		}
		if wins+losses == 0 {
			if p.WinRate != nil {
				rt.Fatal("flat/empty win rate is not nil")
			}
		} else if p.WinRate == nil || !p.WinRate.Equal(decimal.NewFromInt(wins*100).DivRound(decimal.NewFromInt(wins+losses), 24)) {
			rt.Fatal("win rate denominator includes flat samples")
		}
	})
}
