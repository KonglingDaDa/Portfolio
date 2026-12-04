package intraday

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/intraday/tradequery"
)

type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type scanner interface{ Scan(...any) error }

const storedTradeColumns = `id, workbook_id, symbol, raw_symbol, trading_day, opened_at, closed_at, weekday,
	direction, trade_style, total_qty, avg_entry_price, avg_exit_price, initial_stop_price, target_price,
	multiplier_snapshot, gross_pnl, total_fees, net_pnl, initial_risk_1r, planned_r, realized_r, is_manual_r,
	mae_price, mfe_price, mae_r, mfe_r, market_cycle, always_in, setup_tags_json, mistake_tags_json,
	plan_adherence, grade, notes_md, screenshot_attachment_id, import_batch_id`

const tradeColumns = storedTradeColumns + ", " + tradequery.AttachmentCount + ", " + ReviewMetaColumns

func readTrade(row scanner) (t c.Trade, err error) {
	t.KeyTradeReasons = c.List[string]{}
	var opened, setups, mistakes string
	var closed *string
	if err = row.Scan(&t.ID, &t.WorkbookID, &t.Symbol, &t.RawSymbol, &t.TradingDay, &opened, &closed, &t.Weekday,
		&t.Direction, &t.TradeStyle, &t.TotalQty, &t.AvgEntryPrice, &t.AvgExitPrice, &t.InitialStopPrice, &t.TargetPrice,
		&t.MultiplierSnapshot, &t.GrossPnL, &t.TotalFees, &t.NetPnL, &t.InitialRisk1R, &t.PlannedR, &t.RealizedR, &t.IsManualR,
		&t.MAEPrice, &t.MFEPrice, &t.MAER, &t.MFER, &t.MarketCycle, &t.AlwaysIn, &setups, &mistakes,
		&t.PlanAdherence, &t.Grade, &t.NotesMD, &t.ScreenshotAttachmentID, &t.ImportBatchID, &t.AttachmentCount, &t.Revision, &t.LessonSummaryMD, &t.SignalBarQuality, &t.EntryOrderType, &t.OpenType, &t.RefAligned, &t.CloseOutcome); err != nil {
		return t, err
	}
	if t.OpenedAt, err = time.Parse(time.RFC3339Nano, opened); err != nil {
		return t, err
	}
	if closed != nil {
		at, err := time.Parse(time.RFC3339Nano, *closed)
		if err != nil {
			return t, err
		}
		t.ClosedAt = &at
	}
	if err = json.Unmarshal([]byte(setups), &t.SetupTags); err != nil {
		return t, err
	}
	return t, json.Unmarshal([]byte(mistakes), &t.MistakeTags)
}

func readDetail(ctx context.Context, q querier, id string) (c.TradeDetail, error) {
	t, err := readTrade(q.QueryRowContext(ctx, `SELECT `+tradeColumns+` FROM trades `+ReviewMetaJoin+` WHERE id = ?`, id))
	if err != nil {
		return c.TradeDetail{}, err
	}
	detail := c.TradeDetail{Trade: t}
	rows, err := q.QueryContext(ctx, `SELECT id, trade_id, executed_at, action, qty, price, fee, leg_note, sort_order
		FROM trade_executions WHERE trade_id = ? ORDER BY sort_order, id`, id)
	if err != nil {
		return detail, err
	}
	defer rows.Close()
	for rows.Next() {
		e, err := readExecution(rows)
		if err != nil {
			return detail, err
		}
		detail.Executions = append(detail.Executions, e)
	}
	if err := rows.Err(); err != nil {
		return detail, err
	}
	err = tradequery.ReadAttachments(ctx, q, map[string]*c.TradeDetail{id: &detail})
	return detail, err
}

func readExecution(row scanner) (e c.TradeExecution, err error) {
	var at string
	if err = row.Scan(&e.ID, &e.TradeID, &at, &e.Action, &e.Qty, &e.Price, &e.Fee, &e.LegNote, &e.SortOrder); err != nil {
		return e, err
	}
	e.ExecutedAt, err = time.Parse(time.RFC3339Nano, at)
	return e, err
}

var putTradeSQL = func() string {
	cols := strings.Fields(strings.ReplaceAll(storedTradeColumns, ",", ""))
	updates := make([]string, 0, len(cols)-1)
	for _, col := range cols[1:] {
		updates = append(updates, col+" = excluded."+col)
	}
	return `INSERT INTO trades (` + storedTradeColumns + `) VALUES (` + strings.Repeat("?,", len(cols)-1) + `?) ON CONFLICT(id) DO UPDATE SET ` + strings.Join(updates, ", ")
}()

func writeTrade(ctx context.Context, tx *sql.Tx, t *c.TradeDetail) error {
	if t.ID == "" {
		t.ID = "tr_" + rand.Text()
	}
	setup, err := json.Marshal(t.SetupTags)
	if err != nil {
		return err
	}
	mistakes, err := json.Marshal(t.MistakeTags)
	if err != nil {
		return err
	}
	var closed any
	if t.ClosedAt != nil {
		closed = t.ClosedAt.UTC().Format(timestampLayout)
	}
	_, err = tx.ExecContext(ctx, putTradeSQL, t.ID, t.WorkbookID, t.Symbol, t.RawSymbol, t.TradingDay, t.OpenedAt.UTC().Format(timestampLayout), closed, t.Weekday,
		t.Direction, t.TradeStyle, t.TotalQty, t.AvgEntryPrice, t.AvgExitPrice, t.InitialStopPrice, t.TargetPrice,
		t.MultiplierSnapshot, t.GrossPnL, t.TotalFees, t.NetPnL, t.InitialRisk1R, t.PlannedR, t.RealizedR, t.IsManualR,
		t.MAEPrice, t.MFEPrice, t.MAER, t.MFER, t.MarketCycle, t.AlwaysIn, string(setup), string(mistakes), t.PlanAdherence, t.Grade, t.NotesMD, t.ScreenshotAttachmentID, t.ImportBatchID)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM trade_executions WHERE trade_id = ?`, t.ID); err != nil {
		return err
	}
	for j := range t.Executions {
		e := &t.Executions[j]
		e.ID, e.TradeID = "leg_"+rand.Text(), t.ID
		if _, err := tx.ExecContext(ctx, `INSERT INTO trade_executions
			(id, trade_id, executed_at, action, qty, price, fee, leg_note, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			e.ID, e.TradeID, e.ExecutedAt.UTC().Format(timestampLayout), e.Action, e.Qty, e.Price, e.Fee, e.LegNote, e.SortOrder); err != nil {
			return err
		}
	}
	if err := writeReviewMeta(ctx, tx, &t.Trade); err != nil {
		return err
	}
	if err := writeCloseOutcome(ctx, tx, &t.Trade); err != nil {
		return err
	}
	return writeAttachments(ctx, tx, t)
}

func checkWorkbook(ctx context.Context, q querier, workbookID string) error {
	if workbookID == "" {
		return invalidRequest("Workbook is required")
	}
	var exists int
	if err := q.QueryRowContext(ctx, `SELECT 1 FROM workbooks WHERE id = ?`, workbookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return invalidRequest("Unknown workbook")
	} else if err != nil {
		return err
	}
	return nil
}

func prepareTrade(ctx context.Context, q querier, in c.TradeInput, previous *c.Trade) ([]c.TradeDetail, error) {
	if err := validateReview(inputMeta(in)); err != nil {
		return nil, err
	}
	if err := checkWorkbook(ctx, q, in.WorkbookID); err != nil {
		return nil, err
	}
	raw := upper(in.Symbol)
	if in.RawSymbol != nil && upper(*in.RawSymbol) != "" {
		raw = upper(*in.RawSymbol)
	}
	keep := ""
	if previous != nil {
		keep = previous.Symbol
	}
	i, err := resolveInstrument(ctx, q, in.Symbol, keep)
	if err != nil {
		return nil, err
	}
	if previous != nil && previous.Symbol == i.symbol {
		i.multiplier = previous.MultiplierSnapshot.Decimal
		if in.RawSymbol == nil && raw == i.symbol {
			raw = previous.RawSymbol
		}
	}
	base, err := normalizeTrade(in, i, raw)
	if err != nil {
		return nil, err
	}
	if previous != nil {
		base.CloseOutcome = previous.CloseOutcome
		base.Revision = previous.Revision + 1
		base.LessonSummaryMD, base.SignalBarQuality = previous.LessonSummaryMD, previous.SignalBarQuality
		base.EntryOrderType, base.OpenType, base.RefAligned = previous.EntryOrderType, previous.OpenType, previous.RefAligned
	}
	applyMeta(&base.Trade, inputMeta(in))
	base.KeyTradeReasons = c.List[string]{}
	if err := prepareAttachments(ctx, q, in, &base); err != nil {
		return nil, err
	}
	manualR, err := manualRInput(in)
	if err != nil {
		return nil, err
	}
	var trades []c.TradeDetail
	switch in.Mode {
	case c.TradeModeQuick:
		var t c.TradeDetail
		t, err = quickTrade(in, base, i, manualR)
		trades = []c.TradeDetail{t}
	case c.TradeModeExecutions:
		// Aggregate fees and P&L come from the legs, not quick-entry fields.
		trades, err = executionTrades(in.ExecutionLegs, base, i, manualR)
	default:
		return nil, invalidRequest("Mode must be QUICK or EXECUTIONS")
	}
	if err != nil {
		return nil, err
	}
	for j := range trades {
		if trades[j].ClosedAt == nil {
			if in.CloseOutcome != nil && *in.CloseOutcome != c.CloseOutcomeUnset {
				return nil, invalidRequest("持仓中交易不能设置平仓结果")
			}
			trades[j].CloseOutcome = c.CloseOutcomeUnset
		}
	}
	if in.TradingDay != nil {
		day, err := time.Parse(dateLayout, *in.TradingDay)
		if err != nil {
			return nil, invalidRequest("Expected trading_day in YYYY-MM-DD format")
		}
		for j := range trades {
			trades[j].TradingDay, trades[j].Weekday = *in.TradingDay, int(day.Weekday())
		}
	}
	return trades, nil
}

func transact[T any](ctx context.Context, db *sql.DB, f func(*sql.Tx) (T, error)) (result T, err error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() {
		if rollback := tx.Rollback(); rollback != nil && !errors.Is(rollback, sql.ErrTxDone) {
			err = fmt.Errorf("rollback: %w", errors.Join(err, rollback))
		}
	}()
	result, err = f(tx)
	if err != nil {
		return result, err
	}
	return result, tx.Commit()
}
