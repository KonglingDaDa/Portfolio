package intraday

import (
	"database/sql"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func historyWhere(q url.Values) (string, []any, error) {
	var filters []string
	var args []any
	add := func(sql string, value any) { filters = append(filters, sql); args = append(args, value) }
	for _, p := range []struct{ param, column, op string }{
		{"workbook_id", "workbook_id", "="}, {"date_from", "trading_day", ">="}, {"date_to", "trading_day", "<="},
		{"direction", "direction", "="}, {"trade_style", "trade_style", "="}, {"grade", "grade", "="},
		{"plan_adherence", "plan_adherence", "="}, {"import_batch_id", "import_batch_id", "="},
	} {
		v := q.Get(p.param)
		if v == "" {
			continue
		}
		if p.column == "trading_day" {
			if _, err := time.Parse(dateLayout, v); err != nil {
				return "", nil, invalidRequest("Expected YYYY-MM-DD for " + p.param)
			}
		}
		add(p.column+" "+p.op+" ?", v)
	}
	if from, to := q.Get("date_from"), q.Get("date_to"); from != "" && to != "" && from > to {
		return "", nil, invalidRequest("date_from must precede or equal date_to")
	}
	if sym := upper(q.Get("symbol")); sym != "" {
		add("(symbol = ? OR raw_symbol = ?)", sym)
		args = append(args, sym)
	}
	if tag := q.Get("setup_tag"); tag != "" {
		add("EXISTS(SELECT 1 FROM json_each(setup_tags_json) WHERE value = ?)", tag)
	}
	if tag := q.Get("mistake_tag"); tag != "" {
		add("EXISTS(SELECT 1 FROM json_each(mistake_tags_json) WHERE value = ?)", tag)
	}
	keyword := strings.TrimSpace(q.Get("q"))
	if keyword == "" {
		keyword = strings.TrimSpace(q.Get("keyword"))
	}
	if keyword != "" {
		// Match decoded tags and literal substrings, not SQL wildcard patterns.
		add(`(instr(lower(symbol || ' ' || raw_symbol || ' ' || market_cycle || ' ' || always_in || ' ' || notes_md), lower(?)) > 0
			OR EXISTS (SELECT 1 FROM json_each(setup_tags_json) WHERE instr(lower(value), lower(?)) > 0)
			OR EXISTS (SELECT 1 FROM json_each(mistake_tags_json) WHERE instr(lower(value), lower(?)) > 0))`, keyword)
		args = append(args, keyword, keyword)
	}
	if len(filters) == 0 {
		return "", nil, nil
	}
	return " WHERE " + strings.Join(filters, " AND "), args, nil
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

func (s ledger) listTrades(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	where, args, err := historyWhere(q)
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
	ctx := r.Context()
	result, err := transact(ctx, s.db, func(tx *sql.Tx) (c.HistoryResult, error) {
		var result c.HistoryResult
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM trades`+where, args...).Scan(&result.Total); err != nil {
			return result, err
		}
		orderClause := " ORDER BY trading_day DESC, opened_at DESC, rowid DESC"
		switch q.Get("sort") {
		case "", "OPENED_DESC":
		case "OPENED_ASC":
			orderClause = " ORDER BY trading_day ASC, opened_at ASC, rowid ASC"
		case "NET_PNL_DESC":
			orderClause = " ORDER BY CAST(net_pnl AS REAL) DESC, trading_day DESC, rowid DESC"
		case "NET_PNL_ASC":
			orderClause = " ORDER BY CAST(net_pnl AS REAL) ASC, trading_day DESC, rowid DESC"
		default:
			return result, invalidRequest("Unsupported sort order")
		}
		rows, err := tx.QueryContext(ctx, `SELECT `+tradeColumns+` FROM trades`+where+orderClause+` LIMIT ? OFFSET ?`, append(args, limit, offset)...)
		if err != nil {
			return result, err
		}
		defer rows.Close()
		for rows.Next() {
			t, err := readTrade(rows)
			if err != nil {
				return result, err
			}
			result.Trades = append(result.Trades, t)
		}
		return result, rows.Err()
	})
	if err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, result)
}
