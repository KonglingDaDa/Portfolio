package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"

	c "portfolio/internal/contracts"
	"portfolio/internal/settings/playbookconfig"
)

func ReadTradingPlaybook(ctx context.Context, q settingsQuery) (c.TradingPlaybook, error) {
	return playbookconfig.Read(ctx, q)
}
func getTradingPlaybook(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	p, err := ReadTradingPlaybook(r.Context(), db)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, p)
}
func putTradingPlaybook(w http.ResponseWriter, r *http.Request, db *sql.DB) {
	var p *c.TradingPlaybook
	if c.DecodeJSON(w, r, &p, 1<<20) != nil || p == nil {
		invalid(w, "Expected trading playbook JSON")
		return
	}
	if err := playbookconfig.Normalize(p); err != nil {
		invalid(w, err.Error())
		return
	}
	saveTradingPlaybook(w, r, db, *p)
}
func saveTradingPlaybook(w http.ResponseWriter, r *http.Request, db *sql.DB, p c.TradingPlaybook) {
	raw, err := json.Marshal(p)
	if err == nil {
		_, err = db.ExecContext(r.Context(), "INSERT INTO app_settings(key,value_json) VALUES('trading_playbook',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", string(raw))
	}
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, p)
}
