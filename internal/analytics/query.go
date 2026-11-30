package analytics

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const dateLayout = "2006-01-02"

var eastern = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

type badRequest string

func (e badRequest) Error() string { return string(e) }

type filter struct {
	book, from, to, symbol string
	direction              c.Direction
	unit                   c.Unit
}

func parseFilter(q url.Values) (filter, error) {
	f := filter{book: q.Get("workbook_id"), from: q.Get("date_from"), to: q.Get("date_to"), symbol: strings.ToUpper(strings.TrimSpace(q.Get("symbol"))), direction: c.Direction(q.Get("direction")), unit: c.Unit(q.Get("unit"))}
	switch f.unit {
	case "":
		f.unit = c.UnitUSD
	case c.UnitUSD, c.UnitR:
	default:
		return f, badRequest("Invalid unit")
	}
	switch f.direction {
	case "", c.DirectionLong, c.DirectionShort:
	default:
		return f, badRequest("Invalid direction")
	}
	for _, day := range []string{f.from, f.to} {
		if day != "" {
			if _, err := time.Parse(dateLayout, day); err != nil {
				return f, badRequest("Expected date_from/date_to in YYYY-MM-DD format")
			}
		}
	}
	if f.from != "" && f.to != "" && f.from > f.to {
		return f, badRequest("date_from must precede or equal date_to")
	}
	return f, nil
}

func (f filter) scope(alias string) (string, []any) {
	var conditions []string
	var args []any
	if f.book == "" {
		conditions = append(conditions, `w.kind = 'LIVE' AND w.include_in_stats = 1 AND w.is_archived = 0`)
	} else {
		conditions = append(conditions, `w.id = ?`)
		args = append(args, f.book)
	}
	if f.from != "" {
		conditions = append(conditions, alias+`.trading_day >= ?`)
		args = append(args, f.from)
	}
	if f.to != "" {
		conditions = append(conditions, alias+`.trading_day <= ?`)
		args = append(args, f.to)
	}
	return strings.Join(conditions, " AND "), args
}

type rowsQuery interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

type trade struct {
	id, day, book, symbol, cycle string
	opened, closed               time.Time
	insertionOrder               int64
	weekday                      int
	direction                    c.Direction
	style                        c.TradeStyle
	grade                        c.Grade
	adherence                    c.PlanAdherence
	setups                       []string
	net                          decimal.Decimal
	r, mae, mfe                  *decimal.Decimal
}

func (t trade) metric(unit c.Unit) (decimal.Decimal, bool) {
	if unit == c.UnitR {
		if t.r == nil {
			return decimal.Zero, false
		}
		return *t.r, true
	}
	return t.net, true
}

func loadTrades(ctx context.Context, q rowsQuery, f filter) ([]trade, error) {
	where, args := f.scope("t")
	where += ` AND t.closed_at IS NOT NULL`
	if f.symbol != "" {
		where += ` AND (t.symbol = ? OR t.raw_symbol = ?)`
		args = append(args, f.symbol, f.symbol)
	}
	if f.direction != "" {
		where += ` AND t.direction = ?`
		args = append(args, f.direction)
	}
	rows, err := q.QueryContext(ctx, `SELECT t.rowid, t.id, t.trading_day, t.workbook_id, t.symbol, t.market_cycle, t.opened_at,
		t.closed_at, t.weekday, t.direction, t.trade_style, t.grade, t.plan_adherence, t.setup_tags_json,
		t.net_pnl, t.realized_r, t.mae_r, t.mfe_r FROM trades t JOIN workbooks w ON w.id = t.workbook_id WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var trades []trade
	for rows.Next() {
		var t trade
		var opened, closed, setups string
		if err := rows.Scan(&t.insertionOrder, &t.id, &t.day, &t.book, &t.symbol, &t.cycle, &opened, &closed, &t.weekday, &t.direction, &t.style, &t.grade, &t.adherence, &setups, &t.net, &t.r, &t.mae, &t.mfe); err != nil {
			return nil, err
		}
		if t.opened, err = time.Parse(time.RFC3339Nano, opened); err != nil {
			return nil, err
		}
		if t.closed, err = time.Parse(time.RFC3339Nano, closed); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(setups), &t.setups); err != nil {
			return nil, err
		}
		trades = append(trades, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortFunc(trades, func(a, b trade) int {
		if n := a.closed.Compare(b.closed); n != 0 {
			return n
		}
		if n := a.opened.Compare(b.opened); n != 0 {
			return n
		}
		return cmp.Compare(a.insertionOrder, b.insertionOrder)
	})
	return trades, nil
}
