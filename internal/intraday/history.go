package intraday

import (
	"cmp"
	"database/sql"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/intraday/tradequery"
)

const historyFilter = ` FROM trades ` + ReviewMetaJoin + ` WHERE
	(:workbook = '' OR workbook_id = :workbook)
	AND (:stats_only = 0 OR workbook_id IN (
		SELECT id FROM workbooks WHERE kind = 'LIVE' AND is_archived = 0 AND include_in_stats = 1))
	AND trading_day BETWEEN :date_from AND :date_to
	AND (:direction = '' OR direction = :direction)
	AND (:style = '' OR trade_style = :style)
	AND (:grade = '' OR grade = :grade)
	AND (:adherence = '' OR plan_adherence = :adherence)
	AND (:batch = '' OR import_batch_id = :batch)
	AND (:symbol = '' OR symbol = :symbol OR raw_symbol = :symbol)
	AND (:trade_id = '' OR id = :trade_id)
	AND (:weekday IS NULL OR weekday = :weekday)
	AND (:close_outcome = '' OR (closed_at IS NOT NULL AND
		((:close_outcome = :unset AND COALESCE(outcome.close_outcome,'') = '') OR outcome.close_outcome = :close_outcome)))
	AND (:missing_r = 0 OR (closed_at IS NOT NULL AND realized_r IS NULL))
	AND (:tilt = '' OR (closed_at IS NOT NULL AND (
		(:tilt = 'OFF_PLAN' AND (grade = 'F' OR plan_adherence = 'OFF_PLAN')) OR
		(:tilt = 'ON_PLAN' AND grade <> 'F' AND plan_adherence <> 'OFF_PLAN' AND (grade IN ('A','B','C') OR plan_adherence = 'ON_PLAN')))))
	AND (:cycle = '' OR (:cycle = :unset AND trim(market_cycle, :space) = '')
		OR (:cycle <> :unset AND trim(market_cycle, :space) = :cycle_label))
	AND (:setup = '' OR (:setup = :unset AND NOT EXISTS (SELECT 1 FROM json_each(setup_tags_json) WHERE trim(value, :space) <> ''))
		OR (:setup <> :unset AND EXISTS (SELECT 1 FROM json_each(setup_tags_json) WHERE trim(value, :space) = :setup_label)))
	AND (:mistake = '' OR EXISTS (SELECT 1 FROM json_each(mistake_tags_json) WHERE value = :mistake))
	AND (:keyword = '' OR instr(lower(symbol || ' ' || raw_symbol || ' ' || market_cycle || ' ' || always_in || ' ' || notes_md), lower(:keyword)) > 0
		OR EXISTS (SELECT 1 FROM json_each(setup_tags_json) WHERE instr(lower(value), lower(:keyword)) > 0)
		OR EXISTS (SELECT 1 FROM json_each(mistake_tags_json) WHERE instr(lower(value), lower(:keyword)) > 0))`

const (
	historySummaryRows = `SELECT net_pnl, realized_r, closed_at IS NOT NULL, COALESCE(outcome.close_outcome,''), ` + tradequery.AttachmentCount + historyFilter
	historyRows        = `SELECT ` + tradeColumns + historyFilter
	historyNewest      = historyRows + ` ORDER BY trading_day DESC, opened_at DESC, id DESC`
	historyOldest      = historyRows + ` ORDER BY trading_day ASC, opened_at ASC, id ASC`
	historyPage        = ` LIMIT :limit OFFSET :offset`
)

func historyArgs(q url.Values, drill tradequery.DrillFilter) ([]any, error) {
	statsOnly := false
	if raw := q.Get("stats_only"); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return nil, invalidRequest("Expected a boolean stats_only")
		}
		// Explicit workbook, trade and batch links retain their exact scope.
		statsOnly = value && q.Get("workbook_id") == "" && drill.TradeID == "" && q.Get("import_batch_id") == ""
	}
	from, to := q.Get("date_from"), q.Get("date_to")
	for _, bound := range []struct{ name, value string }{{"date_from", from}, {"date_to", to}} {
		if bound.value != "" {
			if _, err := time.Parse(dateLayout, bound.value); err != nil {
				return nil, invalidRequest("Expected YYYY-MM-DD for " + bound.name)
			}
		}
	}
	if from != "" && to != "" && from > to {
		return nil, invalidRequest("date_from must precede or equal date_to")
	}
	if from == "" {
		from = "0000-01-01"
	}
	if to == "" {
		to = "9999-12-31"
	}
	keyword := strings.TrimSpace(q.Get("q"))
	if keyword == "" {
		keyword = strings.TrimSpace(q.Get("keyword"))
	}
	return []any{
		sql.Named("stats_only", statsOnly),
		sql.Named("workbook", q.Get("workbook_id")), sql.Named("date_from", from), sql.Named("date_to", to),
		sql.Named("direction", q.Get("direction")), sql.Named("style", q.Get("trade_style")), sql.Named("grade", q.Get("grade")),
		sql.Named("adherence", q.Get("plan_adherence")), sql.Named("batch", q.Get("import_batch_id")), sql.Named("symbol", upper(q.Get("symbol"))),
		sql.Named("setup", drill.SetupTag), sql.Named("mistake", q.Get("mistake_tag")), sql.Named("keyword", keyword),
		sql.Named("trade_id", drill.TradeID), sql.Named("cycle", drill.MarketCycle), sql.Named("weekday", drill.Weekday),
		sql.Named("close_outcome", drill.CloseOutcome), sql.Named("missing_r", drill.MissingR), sql.Named("tilt", drill.Tilt),
		sql.Named("unset", tradequery.UnsetFilter), sql.Named("space", tradequery.TrimSpaceChars),
		sql.Named("cycle_label", tradequery.DecodeLabelKey(drill.MarketCycle)), sql.Named("setup_label", tradequery.DecodeLabelKey(drill.SetupTag)),
	}, nil
}

func pageInt(q url.Values, key string, fallback int) (int, error) {
	if q.Get(key) == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(q.Get(key))
	if err != nil || n < 0 {
		return 0, invalidRequest("Expected a nonnegative " + key)
	}
	return n, nil
}

func readHistoryPage(rows *sql.Rows, drill tradequery.DrillFilter) (c.List[c.Trade], error) {
	defer rows.Close()
	var out c.List[c.Trade]
	for rows.Next() {
		t, err := readTrade(rows)
		if err != nil {
			return nil, err
		}
		if drill.MatchExact(t) {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}

// Count all matching trades and gallery images, but only closed trades enter
// realized metrics. Decimal addition preserves precision beyond SQLite REAL.
func addHistorySummary(out *c.HistorySummary, net c.Decimal, realizedR *c.Decimal, closed bool, attachments int, outcome c.CloseOutcome) {
	out.TradeCount++
	out.ScreenshotCount += attachments
	if !closed {
		return
	}
	out.NetPnL = c.Decimal{Decimal: out.NetPnL.Add(net.Decimal)}
	if realizedR == nil {
		out.MissingRCount++
	} else {
		out.ValidRCount++
		if out.RealizedR == nil {
			out.RealizedR = &c.Decimal{Decimal: decimal.Zero}
		}
		out.RealizedR = &c.Decimal{Decimal: out.RealizedR.Add(realizedR.Decimal)}
	}
	switch c.ClassifyCloseOutcome(outcome, net.Sign()) {
	case 1:
		out.Wins++
	case -1:
		out.Losses++
	default:
		out.BreakEven++
	}
}

func readHistorySummary(rows *sql.Rows) (*c.HistorySummary, error) {
	defer rows.Close()
	out := &c.HistorySummary{}
	for rows.Next() {
		var net c.Decimal
		var realizedR *c.Decimal
		var closed bool
		var attachments int
		var outcome c.CloseOutcome
		if err := rows.Scan(&net, &realizedR, &closed, &outcome, &attachments); err != nil {
			return nil, err
		}
		addHistorySummary(out, net, realizedR, closed, attachments, outcome)
	}
	return out, rows.Err()
}

func sortHistoryPnL(trades []c.Trade, desc bool) {
	slices.SortStableFunc(trades, func(a, b c.Trade) int {
		if n := a.NetPnL.Cmp(b.NetPnL.Decimal); n != 0 {
			if desc {
				return -n
			}
			return n
		}
		if day := cmp.Compare(b.TradingDay, a.TradingDay); day != 0 {
			return day
		}
		if opened := b.OpenedAt.Compare(a.OpenedAt); opened != 0 {
			return opened
		}
		return cmp.Compare(b.ID, a.ID)
	})
}

func (s ledger) listTrades(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	drill, err := tradequery.ParseDrillFilter(q)
	if err != nil {
		replyError(w, r, invalidRequest(err.Error()))
		return
	}
	args, err := historyArgs(q, drill)
	if err != nil {
		replyError(w, r, err)
		return
	}
	limit, err := pageInt(q, "limit", 100)
	if err != nil {
		replyError(w, r, err)
		return
	}
	offset, err := pageInt(q, "offset", 0)
	if err != nil {
		replyError(w, r, err)
		return
	}
	sort := q.Get("sort")
	byPnL := false
	switch sort {
	case "", "OPENED_DESC", "OPENED_ASC":
	case "NET_PNL_ASC", "NET_PNL_DESC":
		// Compare every match exactly before paging, without an SQL float sort.
		byPnL = true
	default:
		replyError(w, r, invalidRequest("Unsupported sort order"))
		return
	}
	ordered := historyNewest
	if sort == "OPENED_ASC" {
		ordered = historyOldest
	}
	ctx := r.Context()
	result, err := transact(ctx, s.db, func(tx *sql.Tx) (c.HistoryResult, error) {
		var result c.HistoryResult
		if byPnL || drill.NeedsExact() {
			query := ordered
			if byPnL {
				query = historyRows
			}
			rows, err := tx.QueryContext(ctx, query, args...)
			if err != nil {
				return result, err
			}
			matches, err := readHistoryPage(rows, drill)
			if err != nil {
				return result, err
			}
			result.HistorySummary = &c.HistorySummary{}
			for _, t := range matches {
				addHistorySummary(result.HistorySummary, t.NetPnL, t.RealizedR, t.ClosedAt != nil, t.AttachmentCount, t.CloseOutcome)
			}
			result.Total = result.HistorySummary.TradeCount
			if byPnL {
				sortHistoryPnL(matches, sort == "NET_PNL_DESC")
			}
			start := min(offset, result.Total)
			result.Trades = matches[start : start+min(limit, result.Total-start)]
			return result, annotateHistory(ctx, tx, result.Trades)
		}
		// Read only summary columns for the full set, then fetch the requested
		// detail page in the same snapshot. No all-history detail allocation.
		rows, err := tx.QueryContext(ctx, historySummaryRows, args...)
		if err != nil {
			return result, err
		}
		result.HistorySummary, err = readHistorySummary(rows)
		if err != nil {
			return result, err
		}
		result.Total = result.HistorySummary.TradeCount
		pageArgs := append(args, sql.Named("limit", limit), sql.Named("offset", offset))
		rows, err = tx.QueryContext(ctx, ordered+historyPage, pageArgs...)
		if err != nil {
			return result, err
		}
		result.Trades, err = readHistoryPage(rows, drill)
		if err != nil {
			return result, err
		}
		return result, annotateHistory(ctx, tx, result.Trades)
	})
	if err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, result)
}
