package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type HistoryOverview struct {
	WorkbookID string  `json:"workbook_id"`
	TradingDay string  `json:"trading_day"`
	Summary    string  `json:"summary"`
	Grade      c.Grade `json:"grade"`
}
type HistoryLesson struct {
	WorkbookID string   `json:"workbook_id"`
	TradingDay string   `json:"trading_day"`
	Lesson     c.Lesson `json:"lesson"`
}
type HistoryExecutionDay struct {
	TradingDay        string              `json:"trading_day"`
	Grades            c.GradeDistribution `json:"grades"`
	TradeCount        int                 `json:"trade_count"`
	OnPlanCount       int                 `json:"on_plan_count"`
	PlanAdherenceRate *c.Decimal          `json:"plan_adherence_rate"`
	RedLineBreaches   map[string]int      `json:"red_line_breaches"`
}
type DayHistoryContext struct {
	WorkbookID        string                      `json:"workbook_id"`
	BeforeDay         string                      `json:"before_day"`
	TradingDays       c.List[string]              `json:"trading_days"`
	RecentOverviews   c.List[HistoryOverview]     `json:"recent_overviews"`
	ExecutionTrend    c.List[HistoryExecutionDay] `json:"execution_trend"`
	ExecutionGrades   c.GradeDistribution         `json:"execution_grades"`
	PlanAdherenceRate *c.Decimal                  `json:"plan_adherence_rate"`
	RedLineBreaches   map[string]int              `json:"red_line_breaches"`
	RecentLessons     c.List[HistoryLesson]       `json:"recent_lessons"`
	SimilarTrades     c.List[c.MemorySearchHit]   `json:"similar_trades"`
	BookNotes         c.List[c.MemorySearchHit]   `json:"book_notes"`
}

type historyTrade struct {
	id, workbook, day string
	grade             c.Grade
	plan              c.PlanAdherence
	pnl, qty          decimal.Decimal
	opened, closed    time.Time
	key               bool
}

func historyScope(workbook string) (string, []any) {
	if workbook != "" {
		return "workbook_id=?", []any{workbook}
	}
	return `workbook_id IN (SELECT id FROM workbooks WHERE kind='LIVE' AND include_in_stats=1)`, nil
}
func addGrade(g *c.GradeDistribution, grade c.Grade) {
	switch grade {
	case c.GradeA:
		g.A++
	case c.GradeB:
		g.B++
	case c.GradeC:
		g.C++
	case c.GradeF:
		g.F++
	default:
		g.None++
	}
}
func percentage(n, d int) *c.Decimal {
	if d == 0 {
		return nil
	}
	v := c.Decimal{Decimal: decimal.NewFromInt(int64(n)).Mul(decimal.NewFromInt(100)).Div(decimal.NewFromInt(int64(d)))}
	return &v
}

// BuildDayHistoryContext uses observed trading dates, not calendar subtraction.
// All evidence is strictly before tradingDay. Empty workbookID selects only
// LIVE workbooks explicitly included in statistics; SIM/DRILL never leak in.
func BuildDayHistoryContext(ctx context.Context, ledgerDB *sql.DB, workbookID, tradingDay string, symbols []string, queryHint string) (DayHistoryContext, error) {
	e, err := New("")
	if err != nil {
		return DayHistoryContext{}, err
	}
	defer e.Close()
	out, _, _, _, err := e.BuildDayHistoryContextWithMeta(ctx, ledgerDB, workbookID, tradingDay, symbols, queryHint)
	return out, err
}

// BuildDayHistoryContextWithMeta uses the same configured search engine as the
// memory routes; metadata describes actual retrieval, never index capability.
func (e *Engine) BuildDayHistoryContextWithMeta(ctx context.Context, ledgerDB *sql.DB, workbookID, tradingDay string, symbols []string, queryHint string) (DayHistoryContext, string, bool, string, error) {
	meta := c.MemorySearchResponse{RetrievalMode: "SQL_TRENDS"}
	out, err := e.buildDayHistoryContext(ctx, ledgerDB, workbookID, tradingDay, symbols, queryHint, &meta)
	return out, meta.RetrievalMode, meta.JevUsed, meta.JevDegradedReason, err
}

func mergeHistorySearchMeta(dst *c.MemorySearchResponse, src c.MemorySearchResponse) {
	if dst.RetrievalMode != "HYBRID_RRF" {
		dst.RetrievalMode = src.RetrievalMode
	}
	dst.JevUsed = dst.JevUsed || src.JevUsed
	if src.JevDegradedReason != "" && !strings.Contains(dst.JevDegradedReason, src.JevDegradedReason) {
		dst.JevDegradedReason = strings.TrimSpace(dst.JevDegradedReason + " " + src.JevDegradedReason)
	}
}

func (e *Engine) buildDayHistoryContext(ctx context.Context, ledgerDB *sql.DB, workbookID, tradingDay string, symbols []string, queryHint string, meta *c.MemorySearchResponse) (DayHistoryContext, error) {
	out := DayHistoryContext{WorkbookID: workbookID, BeforeDay: tradingDay, RedLineBreaches: map[string]int{}}
	if !validDay(tradingDay) {
		return out, invalid("invalid trading day")
	}
	if workbookID != "" {
		if err := checkWorkbook(ctx, ledgerDB, &workbookID); err != nil {
			return out, err
		}
	}
	tx, err := ledgerDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	scope, args := historyScope(workbookID)
	dateArgs := append(append([]any{}, args...), tradingDay)
	dateArgs = append(dateArgs, args...)
	dateArgs = append(dateArgs, tradingDay)
	rows, err := tx.QueryContext(ctx, `SELECT trading_day FROM (SELECT trading_day FROM trades WHERE `+scope+` AND trading_day<? UNION SELECT trading_day FROM daily_reviews WHERE `+scope+` AND trading_day<?) ORDER BY trading_day DESC LIMIT 20`, dateArgs...)
	if err != nil {
		return out, err
	}
	positions := map[string]int{}
	for rows.Next() {
		var day string
		if err = rows.Scan(&day); err != nil {
			rows.Close()
			return out, err
		}
		positions[day] = len(out.TradingDays)
		out.TradingDays = append(out.TradingDays, day)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return out, err
	}
	keyIDs := map[string]bool{}
	if len(out.TradingDays) > 0 {
		from := out.TradingDays[len(out.TradingDays)-1]
		rangeArgs := append(append([]any{}, args...), from, tradingDay)
		rows, err = tx.QueryContext(ctx, `SELECT d.workbook_id,d.trading_day,d.daily_grade,d.executive_summary,d.lessons_json,COALESCE(m.ai_provenance_json,'{}') FROM daily_reviews d LEFT JOIN daily_review_meta m USING(workbook_id,trading_day) WHERE `+scope+` AND trading_day>=? AND trading_day<? ORDER BY trading_day DESC,workbook_id`, rangeArgs...)
		if err != nil {
			return out, err
		}
		for rows.Next() {
			var wb, day, summary, lessons, raw string
			var grade c.Grade
			if err = rows.Scan(&wb, &day, &grade, &summary, &lessons, &raw); err != nil {
				rows.Close()
				return out, err
			}
			var provenance map[string]c.AIProvenanceEntry
			var ls []c.Lesson
			if err = json.Unmarshal([]byte(raw), &provenance); err != nil {
				rows.Close()
				return out, err
			}
			if err = json.Unmarshal([]byte(lessons), &ls); err != nil {
				rows.Close()
				return out, err
			}
			if positions[day] < 5 && !Unconfirmed(provenance, "overview.executive_summary") {
				out.RecentOverviews = append(out.RecentOverviews, HistoryOverview{wb, day, summary, grade})
			}
			if positions[day] < 14 {
				for _, l := range ConfirmedLessons(ls, provenance) {
					out.RecentLessons = append(out.RecentLessons, HistoryLesson{wb, day, l})
				}
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return out, err
		}
		trades, err := readHistoryTrades(ctx, tx, scope, rangeArgs)
		if err != nil {
			return out, err
		}
		rules, err := historyRules(ctx, tx)
		if err != nil {
			return out, err
		}
		days := map[string]*HistoryExecutionDay{}
		groups := map[string][]historyTrade{}
		total, onPlan := 0, 0
		for _, day := range out.TradingDays {
			days[day] = &HistoryExecutionDay{TradingDay: day, RedLineBreaches: map[string]int{}}
		}
		for _, t := range trades {
			d := days[t.day]
			if d == nil {
				continue
			}
			addGrade(&d.Grades, t.grade)
			addGrade(&out.ExecutionGrades, t.grade)
			d.TradeCount++
			total++
			if t.plan == c.PlanAdherenceOnPlan {
				d.OnPlanCount++
				onPlan++
			}
			groups[t.workbook+":"+t.day] = append(groups[t.workbook+":"+t.day], t)
			if t.key {
				keyIDs[t.id] = true
			}
		}
		for _, group := range groups {
			for key, n := range historyBreaches(group, rules) {
				days[group[0].day].RedLineBreaches[key] += n
				out.RedLineBreaches[key] += n
			}
		}
		// Trends run oldest to newest for charting and comparison.
		for i := len(out.TradingDays) - 1; i >= 0; i-- {
			d := days[out.TradingDays[i]]
			d.PlanAdherenceRate = percentage(d.OnPlanCount, d.TradeCount)
			out.ExecutionTrend = append(out.ExecutionTrend, *d)
		}
		out.PlanAdherenceRate = percentage(onPlan, total)
	}
	if err = tx.Commit(); err != nil {
		return out, err
	}
	query := strings.TrimSpace(queryHint + " " + strings.Join(symbols, " "))
	// Generated hints may include many notes and symbols; keep the highest
	// priority symptoms at the front and respect Search's byte limit.
	if len(query) > 4096 {
		query = query[:4096]
		for !utf8.ValidString(query) {
			query = query[:len(query)-1]
		}
	}
	if query == "" {
		return out, nil
	}
	previous, _ := time.Parse(time.DateOnly, tradingDay)
	to := previous.AddDate(0, 0, -1).Format(time.DateOnly)
	limit := 100
	q := c.MemorySearchQuery{Q: &query, DateTo: &to, Limit: &limit}
	if workbookID != "" {
		q.WorkbookID = &workbookID
	}
	// Search all scoped candidates before applying the two independent Top-5
	// pools, so book hits cannot crowd historical trade evidence out.
	episode, book := c.MemoryKindEpisode, c.MemoryKindBookNote
	q.Kind = &episode
	if len(out.TradingDays) > 0 {
		q.DateFrom = &out.TradingDays[len(out.TradingDays)-1]
	}
	for offset := 0; ; offset += limit {
		q.Offset = &offset
		hits, err := e.Search(ctx, ledgerDB, q)
		mergeHistorySearchMeta(meta, hits)
		if err != nil {
			return out, err
		}
		for _, h := range hits.Hits {
			if h.Entry.SourceType == "TRADE" && keyIDs[h.Entry.SourceID] {
				out.SimilarTrades = append(out.SimilarTrades, h)
				if len(out.SimilarTrades) == 5 {
					break
				}
			}
		}
		if len(out.SimilarTrades) == 5 || len(hits.Hits) < limit {
			break
		}
	}
	q.Kind = &book
	q.DateFrom = nil
	q.Offset = nil
	five := 5
	q.Limit = &five
	hits, err := e.Search(ctx, ledgerDB, q)
	mergeHistorySearchMeta(meta, hits)
	if err != nil {
		return out, err
	}
	out.BookNotes = hits.Hits
	return out, nil
}

func readHistoryTrades(ctx context.Context, q queryer, scope string, args []any) ([]historyTrade, error) {
	rows, err := q.QueryContext(ctx, `SELECT id,workbook_id,trading_day,grade,plan_adherence,net_pnl,COALESCE(total_qty,'0'),opened_at,COALESCE(closed_at,opened_at),mistake_tags_json FROM trades WHERE `+scope+` AND trading_day>=? AND trading_day<? ORDER BY opened_at,id`, args...)
	if err != nil {
		return nil, err
	}
	trades := []historyTrade{}
	byID := map[string]int{}
	for rows.Next() {
		var t historyTrade
		var pnl, qty, opened, closed, tags string
		if err = rows.Scan(&t.id, &t.workbook, &t.day, &t.grade, &t.plan, &pnl, &qty, &opened, &closed, &tags); err != nil {
			rows.Close()
			return nil, err
		}
		if t.pnl, err = decimal.NewFromString(pnl); err != nil {
			rows.Close()
			return nil, err
		}
		if t.qty, err = decimal.NewFromString(qty); err != nil {
			rows.Close()
			return nil, err
		}
		if t.opened, err = time.Parse(time.RFC3339Nano, opened); err != nil {
			rows.Close()
			return nil, err
		}
		if t.closed, err = time.Parse(time.RFC3339Nano, closed); err != nil {
			rows.Close()
			return nil, err
		}
		var mistakes []string
		if err = json.Unmarshal([]byte(tags), &mistakes); err != nil {
			rows.Close()
			return nil, err
		}
		t.key = t.grade == c.GradeC || t.grade == c.GradeF || t.plan == c.PlanAdherenceOffPlan || len(mistakes) > 0
		byID[t.id] = len(trades)
		trades = append(trades, t)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = q.QueryContext(ctx, `SELECT e.trade_id,e.action,e.qty,e.executed_at,e.sort_order,e.id FROM trade_executions e JOIN trades t ON t.id=e.trade_id WHERE `+scope+` AND trading_day>=? AND trading_day<?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type leg struct {
		id, trade, action string
		qty               decimal.Decimal
		at                time.Time
		order             int
	}
	legs := []leg{}
	for rows.Next() {
		var l leg
		var qty, at string
		if err = rows.Scan(&l.trade, &l.action, &qty, &at, &l.order, &l.id); err != nil {
			return nil, err
		}
		if l.qty, err = decimal.NewFromString(qty); err != nil {
			return nil, err
		}
		if l.at, err = time.Parse(time.RFC3339Nano, at); err != nil {
			return nil, err
		}
		legs = append(legs, l)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	sort.Slice(legs, func(i, j int) bool {
		a, b := legs[i], legs[j]
		if !a.at.Equal(b.at) {
			return a.at.Before(b.at)
		}
		if a.order != b.order {
			return a.order < b.order
		}
		return a.id < b.id
	})
	nets := map[string]decimal.Decimal{}
	seen := map[string]bool{}
	for _, l := range legs {
		i, ok := byID[l.trade]
		if !ok {
			continue
		}
		if !seen[l.trade] {
			trades[i].qty = decimal.Zero
			seen[l.trade] = true
		}
		v := l.qty
		if l.action == "SELL" {
			v = v.Neg()
		}
		nets[l.trade] = nets[l.trade].Add(v)
		trades[i].qty = decimal.Max(trades[i].qty, nets[l.trade].Abs())
	}
	return trades, nil
}
func historyRules(ctx context.Context, q queryer) (map[string]c.RedLineRule, error) {
	rows, err := q.QueryContext(ctx, `SELECT key,value_json FROM app_settings WHERE key IN ('max_daily_loss','max_single_loss','max_position_qty','max_profit_drawback_pct','max_consecutive_losses','max_daily_trades')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]c.RedLineRule{}
	for rows.Next() {
		var key, raw string
		var rule c.RedLineRule
		if err = rows.Scan(&key, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &rule); err != nil {
			return nil, fmt.Errorf("red line %s: %w", key, err)
		}
		out[key] = rule
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(out) != 6 {
		return nil, fmt.Errorf("expected 6 red lines, found %d", len(out))
	}
	return out, nil
}

// Counts are per-rule breached trades (not dollar approximations or tags),
// recalculated using current configured thresholds because rules aren't stored
// as historical snapshots in schema v3.
func historyBreaches(trades []historyTrade, rules map[string]c.RedLineRule) map[string]int {
	out := map[string]int{}
	record := func(key string, v decimal.Decimal) {
		rule := rules[key]
		if !rule.Enabled {
			return
		}
		if v.GreaterThan(rule.Threshold.Decimal) || ((key == "max_daily_loss" || key == "max_consecutive_losses") && v.IsPositive() && v.Equal(rule.Threshold.Decimal)) {
			out[key]++
		}
	}
	sort.Slice(trades, func(i, j int) bool {
		if trades[i].opened.Equal(trades[j].opened) {
			return trades[i].id < trades[j].id
		}
		return trades[i].opened.Before(trades[j].opened)
	})
	for i, t := range trades {
		record("max_position_qty", t.qty)
		record("max_daily_trades", decimal.NewFromInt(int64(i+1)))
	}
	sort.SliceStable(trades, func(i, j int) bool { return trades[i].closed.Before(trades[j].closed) })
	running, peak := decimal.Zero, decimal.Zero
	var streak int64
	for _, t := range trades {
		if t.pnl.IsNegative() {
			streak++
		} else {
			streak = 0
		}
		running = running.Add(t.pnl)
		peak = decimal.Max(peak, running)
		record("max_daily_loss", running.Neg())
		record("max_single_loss", t.pnl.Neg())
		record("max_consecutive_losses", decimal.NewFromInt(streak))
		if peak.IsPositive() {
			record("max_profit_drawback_pct", peak.Sub(running).Mul(decimal.NewFromInt(100)).Div(peak))
		}
	}
	return out
}
