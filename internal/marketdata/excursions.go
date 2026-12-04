package marketdata

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type tradeWindow struct {
	id, symbol, direction, opened            string
	closed, entry, exit, qty, stop, mae, mfe sql.NullString
	multiplier                               string
}
type execution struct{ price, qty decimal.Decimal }
type ledgerQuery interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func selectTrades(ctx context.Context, q ledgerQuery, in c.ExcursionBackfillRequest) ([]tradeWindow, error) {
	where := ""
	args := []any{}
	if in.TradeID != nil && *in.TradeID != "" {
		where = "id=?"
		args = append(args, *in.TradeID)
	} else {
		if in.WorkbookID == nil || *in.WorkbookID == "" {
			return nil, invalid("请指定 trade_id 或 workbook_id 与日期范围")
		}
		where = "workbook_id=?"
		args = append(args, *in.WorkbookID)
		validDay := func(s string) bool { _, err := time.Parse("2006-01-02", s); return err == nil }
		if in.TradingDay != nil {
			if !validDay(*in.TradingDay) {
				return nil, invalid("无效 trading_day")
			}
			where += " AND trading_day=?"
			args = append(args, *in.TradingDay)
		} else {
			if in.DateFrom == nil || in.DateTo == nil || !validDay(*in.DateFrom) || !validDay(*in.DateTo) || *in.DateFrom > *in.DateTo {
				return nil, invalid("请提供有效 date_from/date_to")
			}
			where += " AND trading_day>=? AND trading_day<=?"
			args = append(args, *in.DateFrom, *in.DateTo)
		}
	}
	rows, err := q.QueryContext(ctx, `SELECT id,symbol,direction,opened_at,closed_at,avg_entry_price,avg_exit_price,total_qty,initial_stop_price,mae_price,mfe_price,multiplier_snapshot FROM trades WHERE `+where+` ORDER BY opened_at,id LIMIT 501`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []tradeWindow{}
	for rows.Next() {
		var t tradeWindow
		if err := rows.Scan(&t.id, &t.symbol, &t.direction, &t.opened, &t.closed, &t.entry, &t.exit, &t.qty, &t.stop, &t.mae, &t.mfe, &t.multiplier); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	if len(out) > 500 {
		return nil, invalid("单次最多回填 500 笔交易，请缩小日期范围")
	}
	return out, rows.Err()
}
func executions(ctx context.Context, q ledgerQuery, id string) ([]execution, error) {
	rows, err := q.QueryContext(ctx, "SELECT price,qty FROM trade_executions WHERE trade_id=? ORDER BY sort_order,id", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []execution{}
	for rows.Next() {
		var p, n string
		if err := rows.Scan(&p, &n); err != nil {
			return nil, err
		}
		price, err := parseDecimal(p)
		if err != nil {
			return nil, err
		}
		qty, err := parseDecimal(n)
		if err != nil {
			return nil, err
		}
		out = append(out, execution{price, qty})
	}
	return out, rows.Err()
}
func heldWindow(t tradeWindow) (time.Time, time.Time, error) {
	from, err := time.Parse(time.RFC3339Nano, t.opened)
	if err != nil {
		return from, from, err
	}
	if !t.closed.Valid {
		return from, from, nil
	}
	to, err := time.Parse(time.RFC3339Nano, t.closed.String)
	return from, to, err
}

var nySessionLoc = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

func ceilUnix(t time.Time) int64 {
	u := t.Unix()
	if t.Nanosecond() > 0 {
		u++
	}
	return u
}

func floorBucket(sec, step int64) int64 {
	r := sec % step
	if r < 0 {
		r += step
	}
	return sec - r
}

func isClosedMarketBucket(ts int64, futures bool) bool {
	et := time.Unix(ts, 0).In(nySessionLoc)
	wd := et.Weekday()
	mins := et.Hour()*60 + et.Minute()
	if wd == time.Saturday || (wd == time.Friday && mins >= 17*60) || (wd == time.Sunday && mins < 18*60) {
		return true
	}
	if futures {
		return mins >= 17*60 && mins < 18*60
	}
	return mins < 9*60+30 || mins >= 16*60
}

// coversHoldWindow verifies exact span continuity over [from.Unix(), endCeil)
// using actual bar intervals [OpenTime, OpenTime+step), without assuming UTC epoch
// alignment and with zero tolerance for missing active-session bars.
func coversHoldWindow(bars []c.KlineBar, interval c.KlineInterval, from, to time.Time, futures bool) bool {
	if len(bars) == 0 || !to.After(from) {
		return false
	}
	startSec := from.Unix()
	endCeil := ceilUnix(to)
	step := intervals[interval]
	if bars[0].OpenTime > startSec || bars[0].OpenTime+step <= startSec {
		return false
	}
	last := bars[len(bars)-1]
	if last.OpenTime >= endCeil || last.OpenTime+step < endCeil {
		return false
	}
	for k := 0; k+1 < len(bars); k++ {
		prevEnd := bars[k].OpenTime + step
		nextStart := bars[k+1].OpenTime
		if nextStart <= prevEnd {
			continue
		}
		if interval == "1d" {
			// Check at 12:00 ET across uncovered calendar days; any uncovered weekday rejects daily coverage.
			probe := time.Unix(prevEnd, 0).In(nySessionLoc)
			dayCursor := time.Date(probe.Year(), probe.Month(), probe.Day(), 12, 0, 0, 0, nySessionLoc)
			for ; dayCursor.Unix() < nextStart; dayCursor = dayCursor.AddDate(0, 0, 1) {
				if dayCursor.Unix() >= prevEnd && dayCursor.Weekday() != time.Saturday && dayCursor.Weekday() != time.Sunday {
					return false
				}
			}
			continue
		}
		for ts := prevEnd; ts < nextStart; ts += 60 {
			if !isClosedMarketBucket(ts, futures) {
				return false
			}
		}
	}
	return true
}

// overlap selects bars [open_time, open_time+step) that strictly intersect [from, to)
// with full subsecond accuracy: open_time < ceilUnix(to) && open_time+step > from.Unix().
func (e *Engine) overlap(ctx context.Context, symbol string, i c.KlineInterval, from, to time.Time) ([]c.KlineBar, error) {
	step := intervals[i]
	bars, err := e.readBars(ctx, symbol, i, "AND open_time<? AND open_time>?", []any{ceilUnix(to), from.Unix() - step}, false, maxCSVRows+1)
	if len(bars) > maxCSVRows {
		return nil, invalid("持仓窗口 K 线超过 200,000 根，请指定较粗周期回填")
	}
	return bars, err
}

func (e *Engine) Backfill(ctx context.Context, in c.ExcursionBackfillRequest) (c.ExcursionBackfillResult, error) {
	out := c.ExcursionBackfillResult{Items: c.List[c.ExcursionBackfillItem]{}}
	if e.ledger == nil {
		return out, invalid("账本不可用")
	}
	choices := fineIntervals
	if in.Interval != nil {
		if err := checkInterval(*in.Interval); err != nil {
			return out, err
		}
		choices = []c.KlineInterval{*in.Interval}
	}
	selected, err := selectTrades(ctx, e.ledger, in)
	if err != nil {
		return out, err
	}
	// Network work is outside the ledger writer. Group missing windows per symbol
	// so a workbook never produces one external request per trade.
	notices := map[string]string{}
	if in.AutoFetchPublic != nil && *in.AutoFetchPublic {
		type group struct {
			from, to time.Time
			futures  bool
		}
		groups := map[string]group{}
		for _, t := range selected {
			if !t.closed.Valid || (!(in.OverwriteExisting != nil && *in.OverwriteExisting) && t.mae.Valid && t.mfe.Valid) {
				continue
			}
			from, to, err := heldWindow(t)
			if err != nil {
				return out, err
			}
			if !to.After(from) {
				continue
			}
			symbol, futures, err := e.normalize(ctx, t.symbol)
			if err != nil {
				return out, err
			}
			available := false
			for _, i := range choices {
				if i == "1d" {
					continue
				}
				bars, err := e.overlap(ctx, symbol, i, from, to)
				if err != nil {
					return out, err
				}
				if coversHoldWindow(bars, i, from, to, futures) {
					available = true
					break
				}
			}
			if available {
				continue
			}
			g, ok := groups[symbol]
			if !ok {
				g = group{from, to, futures}
			} else {
				if from.Before(g.from) {
					g.from = from
				}
				if to.After(g.to) {
					g.to = to
				}
			}
			groups[symbol] = g
		}
		for symbol, g := range groups {
			attempts := choices
			if in.Interval == nil {
				attempts = fineIntervals[:5]
			}
			for _, i := range attempts {
				// Include the bar containing the opening instant; Yahoo period1 is inclusive.
				step := intervals[i]
				start := time.Unix(floorBucket(g.from.Unix(), step), 0).UTC()
				result, fetchErr := e.fetchWindow(ctx, symbol, providerSymbol(symbol), i, start, time.Unix(ceilUnix(g.to), 0).UTC())
				if fetchErr != nil {
					notices[symbol] = fetchErr.Error()
					continue
				}
				if result.Fetched > 0 {
					bars, overErr := e.overlap(ctx, symbol, i, g.from, g.to)
					if overErr == nil && coversHoldWindow(bars, i, g.from, g.to, g.futures) {
						delete(notices, symbol)
						break
					}
				}
				notices[symbol] = result.Notice
			}
		}
	}
	tx, err := e.ledger.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	// The ledger connection uses immediate transactions. Re-read under its writer
	// lock to honor manual edits and idempotency even under concurrent backfills.
	selected, err = selectTrades(ctx, tx, in)
	if err != nil {
		return out, err
	}
	for _, t := range selected {
		item := c.ExcursionBackfillItem{TradeID: t.id, Symbol: t.symbol}
		out.Evaluated++
		legs, err := executions(ctx, tx, t.id)
		if err != nil {
			return out, err
		}
		from, to, err := heldWindow(t)
		if err != nil {
			return out, err
		}
		switch {
		case !t.closed.Valid || !to.After(from):
			item.SkipReason = "缺少有效持仓时间窗"
		case !(in.OverwriteExisting != nil && *in.OverwriteExisting) && t.mae.Valid && t.mfe.Valid:
			item.SkipReason = "已有偏离极值记录"
		default:
			// Normalize without acquiring another ledger connection while holding its writer.
			symbol, futures, err := normalizeSymbol(ctx, tx, t.symbol)
			if err != nil {
				return out, err
			}
			item.Symbol = symbol
			var bars []c.KlineBar
			hadIncomplete := false
			for _, i := range choices {
				cand, err := e.overlap(ctx, symbol, i, from, to)
				if err != nil {
					return out, err
				}
				if len(cand) == 0 {
					continue
				}
				if coversHoldWindow(cand, i, from, to, futures) {
					bars = cand
					v := i
					item.IntervalUsed = &v
					break
				}
				hadIncomplete = true
			}
			if len(bars) == 0 {
				reason := "持仓时间窗没有可用 K 线"
				if hadIncomplete {
					reason = "持仓时间窗 K 线覆盖不完整，未写入极值"
				}
				item.SkipReason = joinNotice(reason, notices[symbol])
			} else {
				item.BarCount = len(bars)
				if err := calculateExcursion(t, legs, bars, &item); err != nil {
					return out, err
				}
				if item.SkipReason == "" {
					_, err = tx.ExecContext(ctx, "UPDATE trades SET mae_price=?,mfe_price=?,mae_r=?,mfe_r=? WHERE id=?", nullableDecimal(item.MAEPrice), nullableDecimal(item.MFEPrice), nullableDecimal(item.MAER), nullableDecimal(item.MFER), t.id)
					if err != nil {
						return out, err
					}
					_, err = tx.ExecContext(ctx, `INSERT INTO trade_review_meta(trade_id,revision,updated_at) VALUES(?,2,?) ON CONFLICT(trade_id) DO UPDATE SET revision=trade_review_meta.revision+1,updated_at=excluded.updated_at`, t.id, time.Now().UTC().Format(time.RFC3339Nano))
					if err != nil {
						return out, err
					}
					item.Updated = true
				}
			}
		}
		if item.Updated {
			out.Updated++
		} else {
			out.Skipped++
		}
		out.Items = append(out.Items, item)
	}
	if err := tx.Commit(); err != nil {
		return c.ExcursionBackfillResult{}, err
	}
	return out, nil
}

func calculateExcursion(t tradeWindow, legs []execution, bars []c.KlineBar, item *c.ExcursionBackfillItem) error {
	var first, qty decimal.Decimal
	hasQty := false
	if len(legs) > 0 {
		first = legs[0].price
		qty = legs[0].qty
		hasQty = true
	} else {
		if !t.entry.Valid {
			item.SkipReason = "缺少开仓价格"
			return nil
		}
		var err error
		first, err = parseDecimal(t.entry.String)
		if err != nil {
			return err
		}
		if t.qty.Valid {
			qty, err = parseDecimal(t.qty.String)
			if err != nil {
				return err
			}
			hasQty = true
		}
	}
	low, high := first, first
	add := func(d decimal.Decimal) { low = decimal.Min(low, d); high = decimal.Max(high, d) }
	for _, b := range bars {
		add(b.Low.Decimal)
		add(b.High.Decimal)
	}
	for _, p := range []sql.NullString{t.entry, t.exit} {
		if p.Valid {
			d, err := parseDecimal(p.String)
			if err != nil {
				return err
			}
			add(d)
		}
	}
	for _, leg := range legs {
		add(leg.price)
	}
	mae, mfe := low, high
	if t.direction == "SHORT" {
		mae, mfe = high, low
	}
	item.MAEPrice = decPtr(mae)
	item.MFEPrice = decPtr(mfe)
	if !t.stop.Valid || !hasQty {
		return nil
	}
	stop, err := parseDecimal(t.stop.String)
	if err != nil {
		return err
	}
	multiplier, err := parseDecimal(t.multiplier)
	if err != nil {
		return err
	}
	if !qty.IsPositive() || !multiplier.IsPositive() {
		return fmt.Errorf("invalid stored first quantity or multiplier for trade %s", t.id)
	}
	movement := func(p decimal.Decimal) decimal.Decimal {
		d := p.Sub(first).Mul(qty).Mul(multiplier)
		if t.direction == "SHORT" {
			return d.Neg()
		}
		return d
	}
	risk := movement(stop).Abs()
	if risk.IsZero() {
		return nil
	}
	item.MAER = decPtr(decimal.Max(decimal.Zero, movement(mae).Neg()).DivRound(risk, 24))
	item.MFER = decPtr(decimal.Max(decimal.Zero, movement(mfe)).DivRound(risk, 24))
	return nil
}
