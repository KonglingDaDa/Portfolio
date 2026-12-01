package intraday

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

// AnnotateKeyTrades groups by workbook and trading day. It does not reorder the
// caller's trades or executions. Tied extrema all receive the same reason.
func AnnotateKeyTrades(trades []c.TradeDetail, redLines *c.RedLines) {
	groups := map[string][]*c.TradeDetail{}
	for i := range trades {
		t := &trades[i]
		t.IsKeyTrade = false
		t.KeyTradeReasons = c.List[string]{}
		key := t.WorkbookID + "\x00" + t.TradingDay
		groups[key] = append(groups[key], t)
	}
	for _, day := range groups {
		slices.SortFunc(day, func(a, b *c.TradeDetail) int {
			if n := a.OpenedAt.Compare(b.OpenedAt); n != 0 {
				return n
			}
			return cmp.Compare(a.ID, b.ID)
		})
		best, worst := decimal.Zero, decimal.Zero
		for _, t := range day {
			best = decimal.Max(best, t.NetPnL.Decimal)
			worst = decimal.Min(worst, t.NetPnL.Decimal)
		}
		for i, t := range day {
			add := func(reason string) { t.KeyTradeReasons = append(t.KeyTradeReasons, reason); t.IsKeyTrade = true }
			if t.NetPnL.IsPositive() && t.NetPnL.Equal(best) {
				add("单笔最大盈利")
			}
			if t.NetPnL.IsNegative() && t.NetPnL.Equal(worst) {
				add("单笔最大亏损")
			}
			if t.Grade == c.GradeF || (redLines != nil && redLines.MaxSingleLoss.Enabled && t.NetPnL.IsNegative() && t.NetPnL.Neg().GreaterThanOrEqual(redLines.MaxSingleLoss.Threshold.Decimal)) {
				add("触发风控红线")
			}
			_, added, losing := executionEvidence(*t)
			if losing {
				add("逆价亏损加仓")
			} else if added {
				add("分批加仓")
			}
			if i > 0 {
				prev := day[i-1]
				if prev.NetPnL.IsNegative() && prev.ClosedAt != nil {
					gap := t.OpenedAt.Sub(*prev.ClosedAt)
					if gap >= 0 && gap < time.Minute {
						add("止损后秒反手 (<60s>)")
					}
				}
			}
		}
	}
}

// PnLEvent is a realized change at a fill, including that fill's commission.
type PnLEvent struct {
	At  time.Time
	Net decimal.Decimal
}

// RealizedPnLEvents reconstructs partial close nodes, then reconciles the last
// node to stored net P&L (the ledger remains the monetary source of truth).
func RealizedPnLEvents(t c.TradeDetail) []PnLEvent {
	events, _, _ := executionEvidence(t)
	if len(events) == 0 {
		at := t.OpenedAt
		if t.ClosedAt != nil {
			at = *t.ClosedAt
		}
		return []PnLEvent{{at, t.NetPnL.Decimal}}
	}
	sum := decimal.Zero
	for _, event := range events {
		sum = sum.Add(event.Net)
	}
	events[len(events)-1].Net = events[len(events)-1].Net.Add(t.NetPnL.Sub(sum))
	return events
}

func executionEvidence(t c.TradeDetail) (events []PnLEvent, added, losing bool) {
	legs := slices.Clone(t.Executions)
	slices.SortFunc(legs, func(a, b c.TradeExecution) int {
		if n := a.ExecutedAt.Compare(b.ExecutedAt); n != 0 {
			return n
		}
		if n := cmp.Compare(a.SortOrder, b.SortOrder); n != 0 {
			return n
		}
		return cmp.Compare(a.ID, b.ID)
	})
	qty, avg := decimal.Zero, decimal.Zero
	entry := c.ExecutionActionBuy
	sign := decimal.NewFromInt(1)
	if t.Direction == c.DirectionShort {
		entry = c.ExecutionActionSell
		sign = sign.Neg()
	}
	for _, leg := range legs {
		net := leg.Fee.Neg()
		if leg.Action == entry {
			if qty.IsPositive() {
				added = true
				if leg.Price.Sub(avg).Mul(sign).IsNegative() {
					losing = true
				}
			}
			next := qty.Add(leg.Qty.Decimal)
			if next.IsPositive() {
				avg = avg.Mul(qty).Add(leg.Price.Mul(leg.Qty.Decimal)).DivRound(next, divisionPlaces)
			}
			qty = next
		} else {
			closed := decimal.Min(qty, leg.Qty.Decimal)
			net = net.Add(leg.Price.Sub(avg).Mul(sign).Mul(closed).Mul(t.MultiplierSnapshot.Decimal))
			qty = qty.Sub(closed)
			if qty.IsZero() {
				avg = decimal.Zero
			}
		}
		events = append(events, PnLEvent{leg.ExecutedAt, net})
	}
	return events, added, losing
}

// ReadRedLines is shared by history annotation and day evidence hashing.
func ReadRedLines(ctx context.Context, q querier) (c.RedLines, error) {
	var out c.RedLines
	for _, item := range []struct {
		key c.RedLineKey
		dst *c.RedLineRule
	}{
		{c.RedLineKeymaxdailyloss, &out.MaxDailyLoss}, {c.RedLineKeymaxsingleloss, &out.MaxSingleLoss}, {c.RedLineKeymaxpositionqty, &out.MaxPositionQty},
		{c.RedLineKeymaxprofitdrawbackpct, &out.MaxProfitDrawbackPct}, {c.RedLineKeymaxconsecutivelosses, &out.MaxConsecutiveLosses}, {c.RedLineKeymaxdailytrades, &out.MaxDailyTrades},
	} {
		var raw string
		if err := q.QueryRowContext(ctx, `SELECT value_json FROM app_settings WHERE key=?`, item.key).Scan(&raw); err != nil {
			return out, err
		}
		if err := json.Unmarshal([]byte(raw), item.dst); err != nil {
			return out, err
		}
	}
	return out, nil
}

// annotateHistory reads the complete days represented by the page, so filters
// and pagination cannot change what counts as the day's largest win/loss.
func annotateHistory(ctx context.Context, q querier, page []c.Trade) error {
	if len(page) == 0 {
		return nil
	}
	rules, err := ReadRedLines(ctx, q)
	if err != nil {
		return err
	}
	days := map[string][2]string{}
	for _, t := range page {
		days[t.WorkbookID+"\x00"+t.TradingDay] = [2]string{t.WorkbookID, t.TradingDay}
	}
	scopes := make([][2]string, 0, len(days))
	for _, scope := range days {
		scopes = append(scopes, scope)
	}
	details, err := readKeyTradeEvidence(ctx, q, scopes)
	if err != nil {
		return err
	}
	AnnotateKeyTrades(details, &rules)
	annotated := make(map[string]c.Trade, len(details))
	for _, t := range details {
		annotated[t.ID] = t.Trade
	}
	for i := range page {
		t := annotated[page[i].ID]
		page[i].IsKeyTrade = t.IsKeyTrade
		page[i].KeyTradeReasons = t.KeyTradeReasons
	}
	return nil
}

// Two batched reads cover all complete days represented by a history page;
// neither gallery hydration nor a query per trade is needed for annotations.
func readKeyTradeEvidence(ctx context.Context, q querier, scopes [][2]string) ([]c.TradeDetail, error) {
	const scope = ` WHERE (trades.workbook_id,trades.trading_day) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`
	raw, err := json.Marshal(scopes)
	if err != nil {
		return nil, err
	}
	rows, err := q.QueryContext(ctx, `SELECT `+tradeColumns+` FROM trades `+ReviewMetaJoin+scope, string(raw))
	if err != nil {
		return nil, err
	}
	details := []c.TradeDetail{}
	byID := map[string]int{}
	for rows.Next() {
		t, err := readTrade(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		byID[t.ID] = len(details)
		details = append(details, c.TradeDetail{Trade: t})
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = q.QueryContext(ctx, `SELECT e.id,e.trade_id,e.executed_at,e.action,e.qty,e.price,e.fee,e.leg_note,e.sort_order FROM trade_executions e JOIN trades ON trades.id=e.trade_id`+scope, string(raw))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		e, err := readExecution(rows)
		if err != nil {
			return nil, err
		}
		i, ok := byID[e.TradeID]
		if !ok {
			return nil, fmt.Errorf("execution references absent trade %q", e.TradeID)
		}
		details[i].Executions = append(details[i].Executions, e)
	}
	return details, rows.Err()
}
