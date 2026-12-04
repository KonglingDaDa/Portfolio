package paagent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	c "portfolio/internal/contracts"
)

// A no-order wait may carry an older plan, but a record without all four prices is not a plan.
func (e *Engine) previousOverlay(ctx context.Context, symbol string, interval c.KlineInterval) (*c.AgentRunDetail, error) {
	var raw string
	err := e.store.QueryRowContext(ctx, `SELECT payload FROM pa_agent_runs WHERE symbol=? AND interval=? AND state='DONE'
 AND json_extract(payload,'$.stage2.decision.entry_price') IS NOT NULL
 AND json_extract(payload,'$.stage2.decision.stop_loss_price') IS NOT NULL
 AND json_extract(payload,'$.stage2.decision.take_profit_price') IS NOT NULL
 AND json_extract(payload,'$.stage2.decision.take_profit_price_2') IS NOT NULL
 ORDER BY created_at DESC,id DESC LIMIT 1`, symbol, interval).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var d c.AgentRunDetail
	err = json.Unmarshal([]byte(raw), &d)
	return &d, err
}
