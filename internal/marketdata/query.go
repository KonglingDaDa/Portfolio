package marketdata

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type queryWindow struct {
	symbol   string
	from, to time.Time
	latest   bool
}

func (e *Engine) window(ctx context.Context, in c.KlineQuery) (queryWindow, error) {
	var w queryWindow
	if err := checkInterval(in.Interval); err != nil {
		return w, err
	}
	step := time.Duration(intervals[in.Interval]) * time.Second
	symbol := in.Symbol
	if in.TradeID != nil {
		if e.ledger == nil {
			return w, invalid("账本不可用")
		}
		var opened string
		var closed sql.NullString
		if err := e.ledger.QueryRowContext(ctx, "SELECT symbol,opened_at,closed_at FROM trades WHERE id=?", *in.TradeID).Scan(&symbol, &opened, &closed); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return w, invalid("找不到交易")
			}
			return w, err
		}
		t, err := time.Parse(time.RFC3339Nano, opened)
		if err != nil {
			return w, err
		}
		w.from = t.Add(-60 * step)
		w.to = t.Add(30 * step)
		if closed.Valid {
			t, err = time.Parse(time.RFC3339Nano, closed.String)
			if err != nil {
				return w, err
			}
			w.to = t.Add(30 * step)
		}
	}
	normalized, futures, err := e.normalize(ctx, symbol)
	if err != nil {
		return w, err
	}
	w.symbol = normalized
	if in.TradeID == nil {
		switch {
		case in.TradingDay != nil:
			w.from, w.to, err = sessionWindow(*in.TradingDay, futures, in.Interval)
			if err != nil {
				return w, err
			}
		case in.FromTime != nil || in.ToTime != nil:
			if in.FromTime == nil || in.ToTime == nil {
				return w, invalid("from_time 与 to_time 必须同时提供")
			}
			w.from = in.FromTime.UTC()
			w.to = in.ToTime.UTC()
		default:
			w.latest = true
			w.to = time.Now().UTC()
			w.from = w.to.Add(-max(5*24*time.Hour, 300*step))
		}
	}
	if !w.to.After(w.from) || w.from.Unix() < 0 || w.to.Year() > 9999 {
		return w, invalid("无效 K 线时间窗")
	}
	return w, nil
}
func sessionWindow(day string, futures bool, interval c.KlineInterval) (time.Time, time.Time, error) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	d, err := time.ParseInLocation("2006-01-02", day, loc)
	if err != nil {
		return d, d, invalid("交易日必须为 YYYY-MM-DD")
	}
	if interval == "1d" {
		return d.AddDate(0, 0, -60).UTC(), d.AddDate(0, 0, 5).UTC(), nil
	}
	at := func(date time.Time, h int) time.Time {
		return time.Date(date.Year(), date.Month(), date.Day(), h, 0, 0, 0, loc).UTC()
	}
	if futures {
		return at(d.AddDate(0, 0, -1), 18), at(d, 17), nil
	}
	return at(d, 4), at(d, 20), nil
}
func (e *Engine) Query(ctx context.Context, in c.KlineQuery) (c.KlineSeriesResponse, error) {
	out := c.KlineSeriesResponse{Interval: in.Interval, Bars: c.List[c.KlineBar]{}, EMA20: c.List[c.EmaPoint]{}}
	w, err := e.window(ctx, in)
	if err != nil {
		return out, err
	}
	out.Symbol = w.symbol
	out.ProviderSymbol = providerSymbol(w.symbol)
	out.WindowStart = w.from
	out.WindowEnd = w.to
	load := func() ([]c.KlineBar, error) {
		if w.latest {
			return e.readBars(ctx, w.symbol, in.Interval, "", nil, true, 300)
		}
		return e.readBars(ctx, w.symbol, in.Interval, "AND open_time>=? AND open_time<?", []any{w.from.Unix(), w.to.Unix()}, false, maxBars)
	}
	bars, err := load()
	if err != nil {
		return out, err
	}
	if len(bars) == 0 && in.AutoFetch != nil && *in.AutoFetch {
		fetched, fetchErr := e.fetchWindow(ctx, w.symbol, out.ProviderSymbol, in.Interval, w.from, w.to)
		if fetchErr != nil {
			out.FetchNotice = fetchErr.Error()
		} else {
			out.FetchNotice = fetched.Notice
		}
		bars, err = load()
		if err != nil {
			return out, err
		}
	}
	if len(bars) == 0 {
		return out, nil
	}
	if w.latest {
		out.WindowStart = *stamp(bars[0].OpenTime)
		out.WindowEnd = *stamp(bars[len(bars)-1].OpenTime + intervals[in.Interval])
	}
	warm, err := e.readBars(ctx, w.symbol, in.Interval, "AND open_time<?", []any{bars[0].OpenTime}, true, 60)
	if err != nil {
		return out, err
	}
	all := append(warm, bars...)
	ema := all[0].Close.Decimal
	k := decimal.NewFromInt(2).DivRound(decimal.NewFromInt(21), 24)
	for n, b := range all {
		if n > 0 {
			ema = b.Close.Sub(ema).Mul(k).Add(ema).Round(24)
		}
		if n >= len(warm) {
			out.EMA20 = append(out.EMA20, c.EmaPoint{OpenTime: b.OpenTime, Value: dec(ema.Round(6))})
		}
	}
	out.Bars = bars
	if len(bars) == maxBars {
		out.FetchNotice = joinNotice(out.FetchNotice, "最多返回 5000 根，请缩小时间窗以查看其余行情")
	}
	return out, nil
}
func joinNotice(a, b string) string {
	if a == "" {
		return b
	}
	return a + "；" + b
}
func (e *Engine) Status(ctx context.Context) (c.KlineStatus, error) {
	out := c.KlineStatus{Series: c.List[c.KlineSeriesSummary]{}}
	rows, err := e.cache.QueryContext(ctx, "SELECT symbol,interval,count(*),min(open_time),max(open_time) FROM kline_bars GROUP BY symbol,interval ORDER BY symbol,interval")
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var v c.KlineSeriesSummary
		var first, last int64
		if err := rows.Scan(&v.Symbol, &v.Interval, &v.BarCount, &first, &last); err != nil {
			return out, err
		}
		v.FirstTime = *stamp(first)
		v.LastTime = *stamp(last)
		out.Series = append(out.Series, v)
		out.TotalBars += v.BarCount
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	out.SeriesCount = len(out.Series)
	if e.path != "" {
		for _, suffix := range []string{"", "-wal", "-shm"} {
			info, err := os.Stat(e.path + suffix)
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			if err != nil {
				return out, err
			}
			out.DBSizeBytes += info.Size()
		}
	}
	return out, nil
}
func (e *Engine) Delete(ctx context.Context, in c.KlineDeleteQuery) (int64, error) {
	where := ""
	args := []any{}
	if in.Symbol != nil {
		s, _, err := e.normalize(ctx, *in.Symbol)
		if err != nil {
			return 0, err
		}
		where += " AND symbol=?"
		args = append(args, s)
	}
	if in.Interval != nil {
		if err := checkInterval(*in.Interval); err != nil {
			return 0, err
		}
		where += " AND interval=?"
		args = append(args, *in.Interval)
	}
	result, err := e.cache.ExecContext(ctx, "DELETE FROM kline_bars WHERE 1=1"+where, args...)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// MarketSummary only uses local intraday observations; it never fetches during diagnosis.
func (e *Engine) MarketSummary(ctx context.Context, wb, day string, symbols []string) ([]map[string]any, error) {
	if len(symbols) == 0 && e.ledger != nil {
		rows, err := e.ledger.QueryContext(ctx, "SELECT DISTINCT symbol FROM trades WHERE workbook_id=? AND trading_day=? ORDER BY symbol", wb, day)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				rows.Close()
				return nil, err
			}
			symbols = append(symbols, s)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return nil, err
		}
	}
	out := []map[string]any{}
	seen := map[string]bool{}
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return nil, err
	}
	for _, s := range symbols {
		symbol, futures, err := e.normalize(ctx, s)
		if err != nil {
			return nil, err
		}
		if seen[symbol] {
			continue
		}
		seen[symbol] = true
		start, end, err := sessionWindow(day, futures, "1m")
		if err != nil {
			return nil, err
		}
		for _, interval := range fineIntervals[:5] {
			bars, err := e.readBars(ctx, symbol, interval, "AND open_time>=? AND open_time<?", []any{start.Unix(), end.Unix()}, false, maxBars)
			if err != nil {
				return nil, err
			}
			if len(bars) == 0 {
				continue
			}
			segments := min(4, len(bars))
			for n := 0; n < segments; n++ {
				segment := bars[n*len(bars)/segments : (n+1)*len(bars)/segments]
				first, last := segment[0], segment[len(segment)-1]
				high, low := first.High.Decimal, first.Low.Decimal
				for _, b := range segment {
					high = decimal.Max(high, b.High.Decimal)
					low = decimal.Min(low, b.Low.Decimal)
				}
				direction := "FLAT"
				change := last.Close.Sub(first.Open.Decimal)
				if change.IsPositive() {
					direction = "UP"
				} else if change.IsNegative() {
					direction = "DOWN"
				}
				var pct, span any
				if !first.Open.IsZero() {
					base := first.Open.Abs()
					pct = change.Mul(decimal.NewFromInt(100)).DivRound(base, 6).String()
					span = high.Sub(low).Mul(decimal.NewFromInt(100)).DivRound(base, 6).String()
				}
				out = append(out, map[string]any{"symbol": symbol, "interval": interval, "segment_no": n + 1, "start_at": time.Unix(first.OpenTime, 0).In(loc).Format(time.RFC3339), "end_at": time.Unix(min(last.OpenTime+intervals[interval], end.Unix()), 0).In(loc).Format(time.RFC3339), "bar_count": len(segment), "direction": direction, "change_pct": pct, "range_pct": span, "open_price": first.Open.String(), "high_price": high.String(), "low_price": low.String(), "close_price": last.Close.String()})
			}
			break
		}
	}
	return out, nil
}
