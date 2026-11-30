package settings

import (
	"database/sql"
	"net/http"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

var redLineKeys = []string{
	string(c.RedLineKeymaxdailyloss), string(c.RedLineKeymaxsingleloss),
	string(c.RedLineKeymaxpositionqty), string(c.RedLineKeymaxprofitdrawbackpct),
	string(c.RedLineKeymaxconsecutivelosses), string(c.RedLineKeymaxdailytrades),
}

type ruleInput struct {
	Enabled   *bool      `json:"enabled"`
	Threshold *c.Decimal `json:"threshold"`
}

func getRedLines(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	var out c.RedLines
	if err := readSettings(r.Context(), database, &out, redLineKeys...); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func putRedLines(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	var in map[string]*ruleInput
	if err := c.DecodeJSON(w, r, &in, 8192); err != nil || len(in) != len(redLineKeys) {
		invalid(w, "Expected all six red-line rules")
		return
	}
	changes := make(map[string]any, len(redLineKeys))
	for _, key := range redLineKeys {
		v := in[key]
		if v == nil || v.Enabled == nil || v.Threshold == nil || v.Threshold.IsNegative() || (*v.Enabled && v.Threshold.IsZero()) {
			invalid(w, key+": threshold must be nonnegative and positive when enabled")
			return
		}
		switch c.RedLineKey(key) {
		case c.RedLineKeymaxprofitdrawbackpct:
			if v.Threshold.GreaterThan(decimal.NewFromInt(100)) {
				invalid(w, key+": expected a percentage from 0 to 100")
				return
			}
		case c.RedLineKeymaxconsecutivelosses, c.RedLineKeymaxdailytrades:
			if !v.Threshold.IsInteger() {
				invalid(w, key+": expected a whole trade count")
				return
			}
		}
		changes[key] = c.RedLineRule{Enabled: *v.Enabled, Threshold: *v.Threshold}
	}
	var out c.RedLines
	if err := saveSettings(r.Context(), database, changes, &out, redLineKeys); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}
