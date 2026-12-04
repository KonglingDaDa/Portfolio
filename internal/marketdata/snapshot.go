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

// FeedObservation returns the exact upstream horizon covered by the last successful fetch
// (never advancing cached OHLC finality merely because wall-clock time moved forward), plus feed lag.
func (e *Engine) FeedObservation(ctx context.Context, symbol string, interval c.KlineInterval, nowUnix int64) (coveredUnix, lagSec int64, delayed bool, err error) {
	if err = checkInterval(interval); err != nil {
		return 0, 0, false, err
	}
	var futures bool
	symbol, futures, err = e.normalize(ctx, symbol)
	if err != nil {
		return 0, 0, false, err
	}
	var feedAsOf, storedLag, fetchedAt int64
	err = e.cache.QueryRowContext(ctx, "SELECT feed_as_of,delayed_sec,fetched_at FROM kline_series_meta WHERE symbol=? AND interval=?", symbol, interval).Scan(&feedAsOf, &storedLag, &fetchedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, 0, false, err
	}
	if feedAsOf <= 0 {
		return nowUnix, 0, false, nil
	}
	coveredUnix = min(nowUnix, feedAsOf)
	// Suppress delay only when the exchange session is genuinely closed at nowUnix (weekend / daily break / off-hours);
	// during active trading hours, a >45m lag is a real upstream stall and must remain visible.
	const maxActiveFeedLagSec = 45 * 60
	if storedLag > maxActiveFeedLagSec && isClosedMarketBucket(nowUnix, futures) {
		return coveredUnix, 0, false, nil
	}
	unfetchedAge := max(0, nowUnix-fetchedAt)
	if storedLag < 60 && unfetchedAge < 2*intervals[interval] {
		return coveredUnix, 0, false, nil
	}
	lagSec = max(0, nowUnix-coveredUnix)
	return coveredUnix, lagSec, lagSec >= 120, nil
}
