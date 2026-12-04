package marketdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	c "portfolio/internal/contracts"
)

// IsInvalidInput identifies request validation errors without exposing internal error types.
func IsInvalidInput(err error) bool { var target invalid; return errors.As(err, &target) }

// LatestBars reads a bounded chronological snapshot without fetching public data.
// The caller owns indicator warmup and forming-bar classification.
func (e *Engine) LatestBars(ctx context.Context, symbol string, interval c.KlineInterval, limit int) (c.KlineSeriesResponse, error) {
	return e.latestBars(ctx, symbol, interval, "", nil, limit)
}

// LatestBarsBefore reads at most limit bars, including one opening exactly at maxOpenTime.
func (e *Engine) LatestBarsBefore(ctx context.Context, symbol string, interval c.KlineInterval, maxOpenTime int64, limit int) (c.KlineSeriesResponse, error) {
	return e.latestBars(ctx, symbol, interval, "AND open_time<=?", []any{maxOpenTime}, limit)
}

func (e *Engine) latestBars(ctx context.Context, symbol string, interval c.KlineInterval, where string, args []any, limit int) (c.KlineSeriesResponse, error) {
	var out c.KlineSeriesResponse
	if err := checkInterval(interval); err != nil {
		return out, err
	}
	if limit < 1 || limit > 1000 {
		return out, fmt.Errorf("snapshot limit must be between 1 and 1000")
	}
	s, _, err := e.normalize(ctx, symbol)
	if err != nil {
		return out, err
	}
	out.Symbol, out.ProviderSymbol, out.Interval = s, providerSymbol(s), interval
	out.Bars, err = e.readBars(ctx, s, interval, where, args, true, limit)
	return out, err
}

// FeedObservation projects the last measured upstream clock forward to now.
func (e *Engine) FeedObservation(ctx context.Context, symbol string, interval c.KlineInterval, nowUnix int64) (obsUnix, lagSec int64, delayed bool, err error) {
	if err = checkInterval(interval); err != nil {
		return 0, 0, false, err
	}
	symbol, _, err = e.normalize(ctx, symbol)
	if err != nil {
		return 0, 0, false, err
	}
	var feedAsOf, storedLag, fetchedAt int64
	err = e.cache.QueryRowContext(ctx, "SELECT feed_as_of,delayed_sec,fetched_at FROM kline_series_meta WHERE symbol=? AND interval=?", symbol, interval).Scan(&feedAsOf, &storedLag, &fetchedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, false, err
	}
	// Active delayed public feeds lag by ~10..25m; >45m indicates a closed session/weekend where the final session bar is already closed.
	const maxActiveFeedLagSec = 45 * 60
	if feedAsOf <= 0 || storedLag < 60 || storedLag > maxActiveFeedLagSec {
		return nowUnix, 0, false, nil
	}
	obsUnix = min(nowUnix, feedAsOf+max(0, nowUnix-fetchedAt))
	lagSec = nowUnix - obsUnix
	return obsUnix, lagSec, lagSec >= 120, nil
}
