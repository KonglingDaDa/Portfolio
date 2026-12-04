package marketdata

import (
	"context"
	"errors"
	"fmt"
	c "portfolio/internal/contracts"
)

// IsInvalidInput identifies request validation errors without exposing internal error types.
func IsInvalidInput(err error) bool { var target invalid; return errors.As(err, &target) }

// LatestBars reads a bounded chronological snapshot without fetching public data.
// The caller owns indicator warmup and forming-bar classification.
func (e *Engine) LatestBars(ctx context.Context, symbol string, interval c.KlineInterval, limit int) (c.KlineSeriesResponse, error) {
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
	out.Bars, err = e.readBars(ctx, s, interval, "", nil, true, limit)
	return out, err
}
