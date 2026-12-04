package intraday

import (
	"context"
	"database/sql"

	c "portfolio/internal/contracts"
)

// writeCloseOutcome shares the trade/review transaction and never leaves a label on an open position.
func writeCloseOutcome(ctx context.Context, tx *sql.Tx, t *c.Trade) error {
	if !c.ValidCloseOutcome(t.CloseOutcome) {
		return invalidRequest("Invalid close_outcome")
	}
	if t.ClosedAt == nil && t.CloseOutcome != c.CloseOutcomeUnset {
		return invalidRequest("持仓中交易不能设置平仓结果")
	}
	if t.CloseOutcome == c.CloseOutcomeUnset {
		_, err := tx.ExecContext(ctx, `DELETE FROM trade_close_outcomes WHERE trade_id=?`, t.ID)
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO trade_close_outcomes(trade_id,close_outcome,updated_at) VALUES (?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(trade_id) DO UPDATE SET close_outcome=excluded.close_outcome,updated_at=excluded.updated_at`, t.ID, t.CloseOutcome)
	return err
}
