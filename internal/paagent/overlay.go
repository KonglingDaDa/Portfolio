package paagent

import c "portfolio/internal/contracts"

// Only the run selected at submission can carry a plan forward. A wait run
// that cleared its prices also prevents any earlier plan from resurfacing.
func carryOverlay(plan *c.AgentDecisionPlan, current c.AgentRunDetail, base *c.AgentRunDetail) {
	if base == nil || base.Stage2 == nil || len(base.Bars) == 0 || len(current.Bars) == 0 {
		return
	}
	p := base.Stage2.Decision
	if p.OrderDirection == nil || p.EntryPrice == nil || p.StopLossPrice == nil || p.TakeProfitPrice == nil || p.TakeProfitPrice2 == nil {
		return
	}
	anchor := base.Bars[len(base.Bars)-1].OpenTime
	latest := current.Bars[len(current.Bars)-1].OpenTime
	found := false
	for _, b := range current.Bars {
		if b.OpenTime == anchor {
			found = true
			if latest > anchor {
				continue
			}
		}
		if b.OpenTime >= anchor && !overlayIntact(p, b) {
			return
		}
	}
	if !found || (current.FormingBar != nil && !overlayIntact(p, *current.FormingBar)) {
		return
	}
	plan.EntryPrice, plan.StopLossPrice = p.EntryPrice, p.StopLossPrice
	plan.TakeProfitPrice, plan.TakeProfitPrice2 = p.TakeProfitPrice, p.TakeProfitPrice2
	plan.OrderDirection = p.OrderDirection
	plan.OverlayCarried = true
}

func overlayIntact(p c.AgentDecisionPlan, b c.AgentSnapshotBar) bool {
	switch *p.OrderDirection {
	case c.DirectionLong:
		return b.Low.GreaterThan(p.StopLossPrice.Decimal) && b.High.LessThan(p.TakeProfitPrice.Decimal)
	case c.DirectionShort:
		return b.High.LessThan(p.StopLossPrice.Decimal) && b.Low.GreaterThan(p.TakeProfitPrice.Decimal)
	}
	return false
}
