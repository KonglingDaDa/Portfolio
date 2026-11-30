// Package settings serves ledger-wide configuration.
package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/settings"
	mux.HandleFunc("GET "+prefix+"/instruments", func(w http.ResponseWriter, r *http.Request) { listInstruments(w, r, database) })
	mux.HandleFunc("GET "+prefix+"/red-lines", func(w http.ResponseWriter, r *http.Request) {
		var result c.RedLines
		if err := readSettings(r, database, &result, "max_daily_loss", "max_single_loss", "max_position_qty", "max_profit_drawback_pct", "max_consecutive_losses", "max_daily_trades"); err != nil {
			c.InternalError(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, result)
	})
	mux.HandleFunc("GET "+prefix+"/app-prefs", func(w http.ResponseWriter, r *http.Request) { getPrefs(w, r, database) })
	mux.HandleFunc("PATCH "+prefix+"/app-prefs", func(w http.ResponseWriter, r *http.Request) { patchPrefs(w, r, database) })
	mux.HandleFunc("GET "+prefix+"/pattern-cards", c.JSONHandler(c.List[c.PatternCard]{}))
	mux.HandleFunc("GET "+prefix+"/ai", c.JSONHandler(c.AIConfig{}))
	for _, route := range []string{"POST /instruments", "PUT /instruments/{symbol}", "DELETE /instruments/{symbol}", "PUT /red-lines", "POST /pattern-cards", "PUT /pattern-cards/{id}", "DELETE /pattern-cards/{id}", "PUT /ai", "POST /ai/test", "GET /backup", "POST /backup/restore"} {
		method, path, _ := strings.Cut(route, " ")
		mux.HandleFunc(method+" "+prefix+path, c.NotImplemented)
	}
}

func listInstruments(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	rows, err := database.QueryContext(r.Context(), "SELECT symbol, name, asset_class, root_symbol, multiplier, tick_size, default_fee_per_unit, currency, is_active, created_at FROM instruments ORDER BY asset_class, symbol")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer rows.Close() // rows.Err reports iteration and close failures after exhaustion.
	var items c.List[c.Instrument]
	for rows.Next() {
		var v c.Instrument
		var created string
		if err := rows.Scan(&v.Symbol, &v.Name, &v.AssetClass, &v.RootSymbol, &v.Multiplier, &v.TickSize, &v.DefaultFeePerUnit, &v.Currency, &v.IsActive, &created); err != nil {
			c.InternalError(w, r, err)
			return
		}
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
		if err != nil {
			c.InternalError(w, r, err)
			return
		}
		items = append(items, v)
	}
	if err := rows.Err(); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, items)
}

type settingsQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// readSettings assembles only the requested JSON fields, never exposing unrelated settings or credentials.
func readSettings(r *http.Request, q settingsQuery, dst any, keys ...string) error {
	settings := make(map[string]json.RawMessage, len(keys))
	for _, key := range keys {
		var raw string
		if err := q.QueryRowContext(r.Context(), "SELECT value_json FROM app_settings WHERE key = ?", key).Scan(&raw); err != nil {
			return fmt.Errorf("read %s setting: %w", key, err)
		}
		settings[key] = json.RawMessage(raw)
	}
	data, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}

var prefKeys = []string{"theme", "unit", "show_stocks_section", "zen_mode"}

func getPrefs(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	var v c.AppPrefs
	if err := readSettings(r, database, &v, prefKeys...); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, v)
}

func patchPrefs(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	var in *c.AppPrefsPatch
	if err := c.DecodeJSON(w, r, &in, 4096); err != nil || in == nil {
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Expected a JSON app preferences patch")
		return
	}
	changes := map[string]any{}
	if in.Theme != nil {
		if *in.Theme != c.ThemeDark && *in.Theme != c.ThemeLight {
			c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Invalid theme")
			return
		}
		changes["theme"] = *in.Theme
	}
	if in.Unit != nil {
		if *in.Unit != c.UnitR && *in.Unit != c.UnitUSD {
			c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "Invalid unit")
			return
		}
		changes["unit"] = *in.Unit
	}
	if in.ZenMode != nil {
		changes["zen_mode"] = *in.ZenMode
	}
	if in.ShowStocksSection != nil {
		changes["show_stocks_section"] = *in.ShowStocksSection
	}
	if len(changes) == 0 {
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, "No preferences to update")
		return
	}
	out, err := savePrefs(r, database, changes)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func savePrefs(r *http.Request, database *sql.DB, changes map[string]any) (out c.AppPrefs, err error) {
	tx, err := database.BeginTx(r.Context(), nil)
	if err != nil {
		return out, err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	for key, value := range changes {
		encoded, err := json.Marshal(value)
		if err != nil {
			return out, err
		}
		if _, err := tx.ExecContext(r.Context(), "INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", key, string(encoded)); err != nil {
			return out, err
		}
	}
	if err := readSettings(r, tx, &out, prefKeys...); err != nil {
		return out, err
	}
	return out, tx.Commit()
}
