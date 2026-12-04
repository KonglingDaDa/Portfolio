package paagent

import (
	"encoding/json"
	"fmt"
	"strings"

	c "portfolio/internal/contracts"
)

func unfence(raw string) string {
	raw = strings.TrimSpace(raw)
	if strings.HasPrefix(raw, "```") {
		if at := strings.IndexByte(raw, '\n'); at >= 0 {
			raw = raw[at+1:]
		}
		raw = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(raw), "```"))
	}
	return raw
}
func validateStage1(raw string) (*c.AgentStage1Diagnosis, error) {
	var s c.AgentStage1Diagnosis
	if err := json.Unmarshal([]byte(unfence(raw)), &s); err != nil {
		return nil, fmt.Errorf("阶段一 JSON 格式错误：%w", err)
	}
	if s.GateResult != c.AgentGateResultWait && s.GateResult != c.AgentGateResultProceed {
		return nil, fmt.Errorf("gate_result 必须为 wait 或 proceed")
	}
	switch s.MarketState {
	case c.AgentMarketStateStrongTrend, c.AgentMarketStateTightChannel, c.AgentMarketStateNormalChannel, c.AgentMarketStateBroadChannel, c.AgentMarketStateTrendingRange, c.AgentMarketStateTradingRange, c.AgentMarketStateTightCongestion, c.AgentMarketStateHighVolSpike, c.AgentMarketStateUnknown:
	default:
		return nil, fmt.Errorf("market_state 缺失或无效")
	}
	switch s.Direction {
	case c.AgentDirectionBullish, c.AgentDirectionBearish, c.AgentDirectionNeutral:
	default:
		return nil, fmt.Errorf("direction 缺失或无效")
	}
	if s.MarketPhase != c.AgentMarketPhaseStable && s.MarketPhase != c.AgentMarketPhaseTransitioning {
		return nil, fmt.Errorf("market_phase 缺失或无效")
	}
	if s.DiagnosisConfidence < 0 || s.DiagnosisConfidence > 100 {
		return nil, fmt.Errorf("diagnosis_confidence 必须在 0..100")
	}
	return &s, nil
}
func validateStage2(raw string) (*c.AgentStage2Decision, error) {
	var s c.AgentStage2Decision
	if err := json.Unmarshal([]byte(unfence(raw)), &s); err != nil {
		return nil, fmt.Errorf("阶段二 JSON 格式错误：%w", err)
	}
	d := &s.Decision
	if s.Terminal.NodeID == "" || s.Terminal.Label == "" {
		return nil, fmt.Errorf("terminal 缺少 node_id 或 label")
	}
	switch s.Terminal.Outcome {
	case c.AgentTerminalOutcomeTrade, c.AgentTerminalOutcomeWait, c.AgentTerminalOutcomeReject:
	default:
		return nil, fmt.Errorf("terminal.outcome 无效")
	}
	if d.TradeConfidence < 0 || d.TradeConfidence > 100 || d.DiagnosisConfidence < 0 || d.DiagnosisConfidence > 100 {
		return nil, fmt.Errorf("置信度必须在 0..100")
	}
	switch d.OrderType {
	case c.AgentOrderTypeNoOrder:
		d.EntryPrice, d.StopLossPrice, d.TakeProfitPrice, d.TakeProfitPrice2 = nil, nil, nil, nil
		d.EstimatedWinRate, d.OrderDirection, d.RiskRewardRatio, d.PlannedRR2 = nil, nil, nil, nil
		d.OverlayCarried = false
		if s.Terminal.Outcome == c.AgentTerminalOutcomeTrade {
			return nil, fmt.Errorf("NO_ORDER 的 terminal.outcome 不能是 trade")
		}
	case c.AgentOrderTypeLimit, c.AgentOrderTypeStop, c.AgentOrderTypeMarket:
		if d.OrderDirection == nil || (*d.OrderDirection != c.DirectionLong && *d.OrderDirection != c.DirectionShort) {
			return nil, fmt.Errorf("挂单必须指定 LONG 或 SHORT")
		}
		for _, p := range []*c.Decimal{d.EntryPrice, d.StopLossPrice, d.TakeProfitPrice, d.TakeProfitPrice2} {
			if p == nil || !p.IsPositive() {
				return nil, fmt.Errorf("entry_price、stop_loss_price、take_profit_price、take_profit_price_2 必须为正数")
			}
		}
		entry, stop, tp1, tp2 := d.EntryPrice.Decimal, d.StopLossPrice.Decimal, d.TakeProfitPrice.Decimal, d.TakeProfitPrice2.Decimal
		if *d.OrderDirection == c.DirectionLong {
			if !(stop.LessThan(entry) && entry.LessThan(tp1) && tp1.LessThanOrEqual(tp2)) {
				return nil, fmt.Errorf("LONG 价格顺序必须满足 stop < entry < tp1 <= tp2")
			}
		} else if !(tp2.LessThanOrEqual(tp1) && tp1.LessThan(entry) && entry.LessThan(stop)) {
			return nil, fmt.Errorf("SHORT 价格顺序必须满足 tp2 <= tp1 < entry < stop")
		}
		if s.Terminal.Outcome != c.AgentTerminalOutcomeTrade {
			return nil, fmt.Errorf("有效挂单的 terminal.outcome 必须为 trade")
		}
		if d.EstimatedWinRate != nil && (*d.EstimatedWinRate < 0 || *d.EstimatedWinRate > 100) {
			return nil, fmt.Errorf("estimated_win_rate 必须在 0..100")
		}
		d.RiskRewardRatio = ptr(ratio(tp1.Sub(entry).Abs(), entry.Sub(stop).Abs()))
		d.PlannedRR2 = ptr(ratio(tp2.Sub(entry).Abs(), entry.Sub(stop).Abs()))
		d.OverlayCarried = false
	default:
		return nil, fmt.Errorf("decision.order_type 缺失或无效")
	}
	s.GateShortCircuited = false
	normalizeForecast(s.NextBarForecast)
	normalizeForecast(s.NextStateForecast)
	return &s, nil
}

// Largest-remainder allocation preserves relative weights and guarantees exactly 100.
func normalizeForecast(f *c.AgentForecastBlock) {
	if f == nil {
		return
	}
	if len(f.Probabilities) == 0 {
		f.Probabilities = c.List[c.AgentProbabilityItem]{{Key: "unknown", Label: "不确定", Pct: 100}}
		f.Unpredictable = true
		return
	}
	sum := int64(0)
	for i := range f.Probabilities {
		f.Probabilities[i].Pct = max(0, min(1000000, f.Probabilities[i].Pct))
		sum += int64(f.Probabilities[i].Pct)
	}
	if sum == 0 {
		for i := range f.Probabilities {
			f.Probabilities[i].Pct = 100 / len(f.Probabilities)
			if i < 100%len(f.Probabilities) {
				f.Probabilities[i].Pct++
			}
		}
		return
	}
	remainders := make([]int64, len(f.Probabilities))
	assigned := 0
	for i := range f.Probabilities {
		weight := int64(f.Probabilities[i].Pct) * 100
		f.Probabilities[i].Pct = int(weight / sum)
		remainders[i] = weight % sum
		assigned += f.Probabilities[i].Pct
	}
	for assigned < 100 {
		best := 0
		for i := range remainders {
			if remainders[i] > remainders[best] {
				best = i
			}
		}
		f.Probabilities[best].Pct++
		remainders[best] = -1
		assigned++
	}
}
