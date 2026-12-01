package settings

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const stockPrefsKey = "stock_prefs"

func percentage(n int64) c.Decimal { return c.Decimal{Decimal: decimal.NewFromInt(n)} }

func defaultStockPrefs() c.StockPrefs {
	stock, etf := percentage(15), percentage(40)
	return c.StockPrefs{
		ConcentrationPct: &stock, ETFConcentrationPct: &etf, StopAlertPct: percentage(5), TargetAlertPct: percentage(3),
		CashBandLowPct: percentage(10), CashBandHighPct: percentage(25), Benchmark: "SPY", RiskFreePct: percentage(4),
	}
}

// The required scalar fields must be present, including for restored data.
type stockPrefsWire struct {
	ConcentrationPct    *c.Decimal `json:"concentration_pct"`
	ETFConcentrationPct *c.Decimal `json:"etf_concentration_pct"`
	StopAlertPct        *c.Decimal `json:"stop_alert_pct"`
	TargetAlertPct      *c.Decimal `json:"target_alert_pct"`
	CashBandLowPct      *c.Decimal `json:"cash_band_low_pct"`
	CashBandHighPct     *c.Decimal `json:"cash_band_high_pct"`
	Benchmark           string     `json:"benchmark"`
	RiskFreePct         *c.Decimal `json:"risk_free_pct"`
}

func (v stockPrefsWire) prefs() (c.StockPrefs, error) {
	for _, p := range []struct {
		name     string
		value    *c.Decimal
		optional bool
	}{
		{"concentration_pct", v.ConcentrationPct, true}, {"etf_concentration_pct", v.ETFConcentrationPct, true},
		{"stop_alert_pct", v.StopAlertPct, false}, {"target_alert_pct", v.TargetAlertPct, false},
		{"cash_band_low_pct", v.CashBandLowPct, false}, {"cash_band_high_pct", v.CashBandHighPct, false}, {"risk_free_pct", v.RiskFreePct, false},
	} {
		if p.value == nil && p.optional {
			continue
		}
		if p.value == nil || p.value.IsNegative() || p.value.GreaterThan(percentage(100).Decimal) {
			return c.StockPrefs{}, fmt.Errorf("%s must be between 0 and 100", p.name)
		}
	}
	if v.CashBandLowPct.GreaterThan(v.CashBandHighPct.Decimal) {
		return c.StockPrefs{}, errors.New("cash_band_low_pct must not exceed cash_band_high_pct")
	}
	if v.Benchmark != "SPY" && v.Benchmark != "QQQ" {
		return c.StockPrefs{}, errors.New("benchmark must be SPY or QQQ")
	}
	return c.StockPrefs{ConcentrationPct: v.ConcentrationPct, ETFConcentrationPct: v.ETFConcentrationPct,
		StopAlertPct: *v.StopAlertPct, TargetAlertPct: *v.TargetAlertPct, CashBandLowPct: *v.CashBandLowPct,
		CashBandHighPct: *v.CashBandHighPct, Benchmark: v.Benchmark, RiskFreePct: *v.RiskFreePct}, nil
}

// DecodeStockPrefs is also the validation boundary for persisted settings and backups.
func DecodeStockPrefs(raw []byte) (c.StockPrefs, error) {
	var v stockPrefsWire
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&v); err != nil {
		return c.StockPrefs{}, err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return c.StockPrefs{}, errors.New("expected one JSON object for stock_prefs")
	}
	return v.prefs()
}

func ValidateStockSplits(ctx context.Context, q settingsQuery) error {
	var raw []byte
	err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='stock_splits'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var splits map[string]map[string]c.Decimal
	d := json.NewDecoder(bytes.NewReader(raw))
	if err := d.Decode(&splits); err != nil || !errors.Is(d.Decode(new(any)), io.EOF) || splits == nil {
		return errors.New("expected JSON object map for stock_splits")
	}
	for sym, days := range splits {
		if sym == "" || days == nil {
			return errors.New("invalid symbol entry in stock_splits")
		}
		for day, ratio := range days {
			if _, err := time.Parse(time.DateOnly, day); err != nil || !ratio.IsPositive() {
				return errors.New("invalid split date or ratio in stock_splits")
			}
		}
	}
	return nil
}

func ReadStockPrefs(ctx context.Context, q settingsQuery) (c.StockPrefs, error) {
	var raw []byte
	err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key=?", stockPrefsKey).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return defaultStockPrefs(), nil
	}
	if err != nil {
		return c.StockPrefs{}, err
	}
	return DecodeStockPrefs(raw)
}

func getStockPrefs(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	v, err := ReadStockPrefs(r.Context(), db)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, v)
}

func putStockPrefs(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var in stockPrefsWire
	if err := c.DecodeJSON(w, r, &in, 4096); err != nil {
		c.WriteError(w, 400, c.CodeInvalidRequest, "Expected JSON stock preferences")
		return
	}
	v, err := in.prefs()
	if err != nil {
		c.WriteError(w, 400, c.CodeInvalidRequest, err.Error())
		return
	}
	var out struct {
		StockPrefs c.StockPrefs `json:"stock_prefs"`
	}
	if err := saveSettings(r.Context(), db, map[string]any{stockPrefsKey: v}, &out, []string{stockPrefsKey}); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out.StockPrefs)
}
