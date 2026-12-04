package journal

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/intraday"
)

var hundred = decimal.NewFromInt(100)

func money(d decimal.Decimal) c.Decimal     { return c.Decimal{Decimal: d} }
func moneyPtr(d decimal.Decimal) *c.Decimal { v := money(d); return &v }

func sortTrades(trades []c.TradeDetail, order string) {
	slices.SortStableFunc(trades, func(a, b c.TradeDetail) int {
		if order == "NET_PNL_ASC" || order == "NET_PNL_DESC" {
			n := a.NetPnL.Cmp(b.NetPnL.Decimal)
			if order == "NET_PNL_DESC" {
				n = -n
			}
			if n != 0 {
				return n
			}
			if day := cmp.Compare(b.TradingDay, a.TradingDay); day != 0 {
				return day
			}
			if opened := b.OpenedAt.Compare(a.OpenedAt); opened != 0 {
				return opened
			}
			return cmp.Compare(b.ID, a.ID)
		}
		n := a.OpenedAt.Compare(b.OpenedAt)
		if order == "OPENED_DESC" {
			n = -n
		}
		if n != 0 {
			return n
		}
		return cmp.Compare(a.ID, b.ID)
	})
}

func sortExecutions(legs []c.TradeExecution) {
	slices.SortFunc(legs, func(a, b c.TradeExecution) int {
		if n := a.ExecutedAt.Compare(b.ExecutedAt); n != 0 {
			return n
		}
		if n := cmp.Compare(a.SortOrder, b.SortOrder); n != 0 {
			return n
		}
		return cmp.Compare(a.ID, b.ID)
	})
}

// Performance expects entry order. Unknown R does not contribute to the sum;
// keep the result null when no trade has an observed R.
func Performance(trades []c.TradeDetail) (out c.DayPerformance) {
	var best *c.TradeDetail
	var wins, losses int64
	for i := range trades {
		v := &trades[i]
		out.TradeCount++
		out.NetPnL = money(out.NetPnL.Add(v.NetPnL.Decimal))
		out.PnLSequence = append(out.PnLSequence, v.NetPnL)
		switch c.ClassifyCloseOutcome(v.CloseOutcome, v.NetPnL.Sign()) {
		case 1:
			wins++
		case -1:
			losses++
		}
		if v.RealizedR != nil {
			if out.RealizedR == nil {
				out.RealizedR = moneyPtr(decimal.Zero)
			}
			*out.RealizedR = money(out.RealizedR.Add(v.RealizedR.Decimal))
		}
		if best == nil || v.NetPnL.GreaterThan(best.NetPnL.Decimal) {
			best = v
		}
	}
	if wins+losses > 0 {
		rate := decimal.NewFromInt(wins).Mul(hundred).DivRound(decimal.NewFromInt(wins+losses), 24)
		out.WinRate = moneyPtr(rate)
	}
	if best != nil {
		out.BestTradeID = &best.ID
	}
	out.DeepestNetLoss = money(deepestNetLoss(trades))
	return out
}

// Merge every realized node across overlapping trades before computing the low.
func deepestNetLoss(trades []c.TradeDetail) decimal.Decimal {
	var events []intraday.PnLEvent
	for _, t := range trades {
		events = append(events, intraday.RealizedPnLEvents(t)...)
	}
	slices.SortStableFunc(events, func(a, b intraday.PnLEvent) int { return a.At.Compare(b.At) })
	running, low := decimal.Zero, decimal.Zero
	for _, event := range events {
		running = running.Add(event.Net)
		low = decimal.Min(low, running)
	}
	return low
}

func redLinesContract(rules map[c.RedLineKey]c.RedLineRule) c.RedLines {
	return c.RedLines{MaxDailyLoss: rules[dailyLoss], MaxSingleLoss: rules[singleLoss], MaxPositionQty: rules[positionQty], MaxProfitDrawbackPct: rules[profitDrawback], MaxConsecutiveLosses: rules[consecutiveLosses], MaxDailyTrades: rules[dailyTrades]}
}

const dailyLoss = c.RedLineKeymaxdailyloss
const singleLoss = c.RedLineKeymaxsingleloss
const positionQty = c.RedLineKeymaxpositionqty
const profitDrawback = c.RedLineKeymaxprofitdrawbackpct
const consecutiveLosses = c.RedLineKeymaxconsecutivelosses
const dailyTrades = c.RedLineKeymaxdailytrades

var ruleKeys = [...]c.RedLineKey{dailyLoss, singleLoss, positionQty, profitDrawback, consecutiveLosses, dailyTrades}

func readRules(ctx context.Context, q Queryer) (map[c.RedLineKey]c.RedLineRule, error) {
	rows, err := q.QueryContext(ctx, `SELECT key,value_json FROM app_settings WHERE key IN (?,?,?,?,?,?)`, ruleKeys[0], ruleKeys[1], ruleKeys[2], ruleKeys[3], ruleKeys[4], ruleKeys[5])
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[c.RedLineKey]c.RedLineRule, len(ruleKeys))
	for rows.Next() {
		var k c.RedLineKey
		var raw string
		var rule c.RedLineRule
		if err := rows.Scan(&k, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &rule); err != nil {
			return nil, fmt.Errorf("decode red line %s: %w", k, err)
		}
		out[k] = rule
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) != len(ruleKeys) {
		return nil, fmt.Errorf("only %d of %d red line rules are configured", len(out), len(ruleKeys))
	}
	return out, nil
}

func breach(key c.RedLineKey, v, threshold decimal.Decimal) bool {
	// Stop at the daily loss and loss streak limits. The other limits are maximums.
	return v.GreaterThan(threshold) || ((key == consecutiveLosses || key == dailyLoss) && v.IsPositive() && v.Equal(threshold))
}

func discipline(trades []c.TradeDetail, rules map[c.RedLineKey]c.RedLineRule) c.DailyDiscipline {
	out := c.DailyDiscipline{SuggestedGrade: c.GradeNone}
	if len(trades) > 0 {
		out.SuggestedGrade = c.GradeA
	}
	lines := make(map[c.RedLineKey]*c.RedLineResult, len(ruleKeys))
	violations := map[string]bool{}
	for _, k := range ruleKeys {
		rule := rules[k]
		lines[k] = &c.RedLineResult{Key: k, Threshold: rule.Threshold, Status: c.DisciplineStatusDisabled}
	}
	record := func(k c.RedLineKey, val decimal.Decimal, id string) {
		l := lines[k]
		l.Actual = money(decimal.Max(l.Actual.Decimal, val))
		if rules[k].Enabled && breach(k, val, l.Threshold.Decimal) {
			l.TradeIDs = append(l.TradeIDs, id)
			violations[id] = true
		}
	}
	for i, t := range trades {
		qty := decimal.Zero
		if len(t.Executions) > 0 {
			net := decimal.Zero
			for _, leg := range t.Executions {
				if leg.Action == c.ExecutionActionBuy {
					net = net.Add(leg.Qty.Decimal)
				} else {
					net = net.Sub(leg.Qty.Decimal)
				}
				qty = decimal.Max(qty, net.Abs())
			}
		} else if t.TotalQty != nil {
			qty = t.TotalQty.Decimal
		}
		record(positionQty, qty, t.ID)
		record(dailyTrades, decimal.NewFromInt(int64(i+1)), t.ID)
	}
	// PnL is realized at close, not at entry. Quick records without a close
	// timestamp count at their recorded opening time.
	closing := slices.Clone(trades)
	closeTime := func(t c.TradeDetail) time.Time {
		if t.ClosedAt != nil {
			return *t.ClosedAt
		}
		return t.OpenedAt
	}
	slices.SortStableFunc(closing, func(a, b c.TradeDetail) int { return closeTime(a).Compare(closeTime(b)) })
	var streak int64
	running, peak := decimal.Zero, decimal.Zero
	for _, t := range closing {
		if t.CloseOutcome != c.CloseOutcomeBreakeven {
			if c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) < 0 {
				streak++
			} else {
				streak = 0
			}
		}
		running = running.Add(t.NetPnL.Decimal)
		peak = decimal.Max(peak, running)
		record(dailyLoss, running.Neg(), t.ID)
		record(singleLoss, t.NetPnL.Neg(), t.ID)
		if peak.IsPositive() {
			record(profitDrawback, peak.Sub(running).Mul(hundred).Div(peak), t.ID)
		}
		record(consecutiveLosses, decimal.NewFromInt(streak), t.ID)
	}
	for _, k := range ruleKeys {
		l := lines[k]
		rule := rules[k]
		if l.Threshold.IsPositive() {
			pct := l.Actual.Mul(hundred).Div(l.Threshold.Decimal)
			l.RatioPct = moneyPtr(pct)
		}
		if rule.Enabled {
			l.Status = c.DisciplineStatusOk
			if len(l.TradeIDs) > 0 {
				l.Status = c.DisciplineStatusBreached
				out.SuggestedGrade = c.GradeF
			} else if l.RatioPct != nil && l.RatioPct.GreaterThanOrEqual(decimal.NewFromInt(80)) {
				l.Status = c.DisciplineStatusWarning
				if out.SuggestedGrade == c.GradeA {
					out.SuggestedGrade = c.GradeB
				}
			}
		}
		out.RedLines = append(out.RedLines, *l)
	}
	if len(trades) > 0 {
		compliance := decimal.NewFromInt(int64(len(trades) - len(violations))).Mul(hundred).Div(decimal.NewFromInt(int64(len(trades))))
		out.ComplianceRate = moneyPtr(compliance)
	}
	return out
}

func recurrence(ctx context.Context, q Queryer, workbook, day string) (c.List[c.MistakeRecurrence], error) {
	// Select the latest 10 actual trading days including the requested day when
	// it has trades. Days without a particular tag still have a zero-count cell.
	rows, err := q.QueryContext(ctx, `WITH recent AS (SELECT DISTINCT trading_day FROM trades WHERE workbook_id=? AND trading_day<=? ORDER BY trading_day DESC LIMIT 10) SELECT t.trading_day,t.mistake_tags_json FROM recent JOIN trades t ON t.trading_day=recent.trading_day WHERE t.workbook_id=? ORDER BY t.trading_day`, workbook, day, workbook)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var days []string
	counts := map[string]map[string]int{}
	for rows.Next() {
		var date, raw string
		if err := rows.Scan(&date, &raw); err != nil {
			return nil, err
		}
		if len(days) == 0 || days[len(days)-1] != date {
			days = append(days, date)
		}
		var tags []string
		if err := json.Unmarshal([]byte(raw), &tags); err != nil {
			return nil, err
		}
		seen := map[string]bool{}
		for _, tag := range tags {
			if tag == "" || seen[tag] {
				continue
			}
			seen[tag] = true
			if counts[tag] == nil {
				counts[tag] = map[string]int{}
			}
			counts[tag][date]++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var out c.List[c.MistakeRecurrence]
	for tag, counters := range counts {
		v := c.MistakeRecurrence{Tag: tag, DaysWithMistake: len(counters)}
		for _, d := range days {
			v.Days = append(v.Days, c.MistakeRecurrenceDay{TradingDay: d, TradeCount: counters[d]})
		}
		out = append(out, v)
	}
	slices.SortFunc(out, func(a, b c.MistakeRecurrence) int {
		if n := cmp.Compare(b.DaysWithMistake, a.DaysWithMistake); n != 0 {
			return n
		}
		return cmp.Compare(a.Tag, b.Tag)
	})
	return out, nil
}
