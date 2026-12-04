package paagent

import (
	"context"

	c "portfolio/internal/contracts"
)

// Only the immediately preceding DONE run may carry its plan forward; once a DONE run clears or invalidates
// its four order prices, older plans behind that boundary must never resurrect on later wait runs.
func (e *Engine) previousOverlay(ctx context.Context, symbol string, interval c.KlineInterval) (*c.AgentRunDetail, error) {
	d, err := e.previous(ctx, symbol, interval)
	if err != nil || d == nil || d.Stage2 == nil {
		return nil, err
	}
	p := d.Stage2.Decision
	if p.OrderDirection == nil || p.EntryPrice == nil || p.StopLossPrice == nil || p.TakeProfitPrice == nil || p.TakeProfitPrice2 == nil {
		return nil, nil
	}
	return d, nil
}
