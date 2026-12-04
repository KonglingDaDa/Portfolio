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

	"portfolio/internal/ai"
	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	const prefix = c.APIPrefix + "/settings"
	for route, handler := range map[string]func(http.ResponseWriter, *http.Request, *sql.DB){
		"GET /instruments": listInstruments, "POST /instruments": createInstrument,
		"PUT /instruments/{symbol}": updateInstrument, "DELETE /instruments/{symbol}": deleteInstrument,
		"GET /trading-playbook": getTradingPlaybook, "PUT /trading-playbook": putTradingPlaybook,
		"GET /red-lines": getRedLines, "PUT /red-lines": putRedLines,
		"GET /app-prefs": getPrefs, "PATCH /app-prefs": patchPrefs,
		"GET /stock-prefs": getStockPrefs, "PUT /stock-prefs": putStockPrefs,
		"GET /pattern-cards": listPatternCards, "POST /pattern-cards": createPatternCard,
		"PUT /pattern-cards/{id}": updatePatternCard, "DELETE /pattern-cards/{id}": deletePatternCard,
	} {
		method, path, _ := strings.Cut(route, " ")
		mux.HandleFunc(method+" "+prefix+path, func(w http.ResponseWriter, r *http.Request) { handler(w, r, database) })
	}
	ai.RegisterSettingsRoutes(mux, database, stateDir)
	mux.HandleFunc("GET "+prefix+"/backup", func(w http.ResponseWriter, r *http.Request) { downloadBackup(w, r, database, stateDir) })
	mux.HandleFunc("POST "+prefix+"/backup/restore", func(w http.ResponseWriter, r *http.Request) { restoreBackup(w, r, database, stateDir) })
}

type settingsQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// readSettings assembles only the requested JSON fields, never exposing unrelated settings or credentials.
func readSettings(ctx context.Context, q settingsQuery, dst any, keys ...string) error {
	var data string
	var count int
	args := make([]any, len(keys))
	for i, key := range keys {
		args[i] = key
	}
	placeholders := strings.Repeat("?,", len(keys)-1) + "?"
	if err := q.QueryRowContext(ctx, "SELECT json_group_object(key, json(value_json)), count(*) FROM app_settings WHERE key IN ("+placeholders+")", args...).Scan(&data, &count); err != nil {
		return fmt.Errorf("read settings: %w", err)
	}
	if count != len(keys) {
		return fmt.Errorf("missing settings (expected %d, got %d)", len(keys), count)
	}
	return json.Unmarshal([]byte(data), dst)
}

var prefKeys = []string{"theme", "unit", "show_stocks_section", "zen_mode"}

func getPrefs(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	var v c.AppPrefs
	if err := readSettings(r.Context(), database, &v, prefKeys...); err != nil {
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
	var out c.AppPrefs
	if err := saveSettings(r.Context(), database, changes, &out, prefKeys); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func saveSettings(ctx context.Context, database *sql.DB, changes map[string]any, out any, keys []string) (err error) {
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	for key, value := range changes {
		encoded, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO app_settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", key, string(encoded)); err != nil {
			return err
		}
	}
	if err := readSettings(ctx, tx, out, keys...); err != nil {
		return err
	}
	return tx.Commit()
}
