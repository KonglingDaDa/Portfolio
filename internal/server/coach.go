package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/shopspring/decimal"
	"portfolio/internal/aicoach"
	c "portfolio/internal/contracts"
	"portfolio/internal/intraday"
)

func buildCoachContext(ctx context.Context, db *sql.DB, req c.DiagnoseDayRequest) (map[string]any, error) {
	rules, err := intraday.ReadRedLines(ctx, db)
	if err != nil {
		return nil, err
	}
	var raw string
	var zen bool
	err = db.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='zen_mode'").Scan(&raw)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if err == nil {
		if err = json.Unmarshal([]byte(raw), &zen); err != nil {
			return nil, err
		}
	}
	rows, err := db.QueryContext(ctx, "SELECT id,symbol,multiplier_snapshot FROM trades WHERE workbook_id=? AND trading_day=? ORDER BY id", req.WorkbookID, req.TradingDay)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	formulas := map[string]string{}
	inputs := map[string]map[string]string{}
	for rows.Next() {
		var id, symbol, rawMultiplier string
		if err = rows.Scan(&id, &symbol, &rawMultiplier); err != nil {
			return nil, err
		}
		multiplier, err := decimal.NewFromString(rawMultiplier)
		if err != nil {
			return nil, err
		}
		var budget *decimal.Decimal
		if rules.MaxSingleLoss.Enabled {
			budget = &rules.MaxSingleLoss.Threshold.Decimal
		}
		formulas[id] = aicoach.BuildPositionSizingFormula(symbol, multiplier, budget, zen)
		// Formula prose is not numeric evidence. Supply the typed ledger inputs
		// separately so output verification can check every monetary operand.
		if !zen {
			inputs[id] = map[string]string{"point_value_amount": multiplier.String()}
			if budget != nil {
				inputs[id]["risk_budget_amount"] = budget.String()
			}
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return map[string]any{"position_sizing_formulas": formulas, "position_sizing_inputs": inputs,
		"anti_hindsight_rule": "分开评估入场时已知结构与最终盈亏；盈利不能抵消风险违规，合规止损不能因亏损被否定。缺少初始止损时标注风险证据不足。"}, nil
}
