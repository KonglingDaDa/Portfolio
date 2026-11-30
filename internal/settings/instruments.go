package settings

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
	c "portfolio/internal/contracts"
)

const instrumentColumns = "symbol, name, asset_class, root_symbol, multiplier, tick_size, default_fee_per_unit, currency, is_active, created_at"

var symbolPattern = regexp.MustCompile(`^[A-Z0-9][A-Z0-9._-]{0,23}$`)
var currencyPattern = regexp.MustCompile(`^[A-Z]{3}$`)

type scanner interface{ Scan(...any) error }

func scanInstrument(row scanner) (v c.Instrument, err error) {
	var created string
	err = row.Scan(&v.Symbol, &v.Name, &v.AssetClass, &v.RootSymbol, &v.Multiplier, &v.TickSize, &v.DefaultFeePerUnit, &v.Currency, &v.IsActive, &created)
	if err == nil {
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
	}
	return v, err
}

func listInstruments(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	rows, err := database.QueryContext(r.Context(), "SELECT "+instrumentColumns+" FROM instruments ORDER BY asset_class, symbol")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer rows.Close()
	var items c.List[c.Instrument]
	for rows.Next() {
		v, err := scanInstrument(rows)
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

func createInstrument(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	saveInstrument(w, r, database, false)
}
func updateInstrument(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	saveInstrument(w, r, database, true)
}

func saveInstrument(w http.ResponseWriter, r *http.Request, database *sql.DB, update bool) {
	var body *struct {
		c.InstrumentInput
		Fee *c.Decimal `json:"default_fee_per_unit"`
	}
	if err := c.DecodeJSON(w, r, &body, 8192); err != nil || body == nil {
		invalid(w, "Expected a JSON instrument with decimal strings")
		return
	}
	in := body.InstrumentInput
	in.Symbol = strings.ToUpper(strings.TrimSpace(in.Symbol))
	in.Name = strings.TrimSpace(in.Name)
	in.RootSymbol = strings.ToUpper(strings.TrimSpace(in.RootSymbol))
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	if in.RootSymbol == "" {
		in.RootSymbol = in.Symbol
	}
	if !symbolPattern.MatchString(in.Symbol) || !symbolPattern.MatchString(in.RootSymbol) || in.Name == "" || len(in.Name) > 256 || !currencyPattern.MatchString(in.Currency) {
		invalid(w, "Expected a valid symbol, root symbol, name and three-letter currency")
		return
	}
	switch in.AssetClass {
	case c.AssetClassFutures, c.AssetClassStock, c.AssetClassEtf:
	default:
		invalid(w, "Invalid asset_class")
		return
	}
	if !in.Multiplier.IsPositive() || !in.TickSize.IsPositive() || body.Fee == nil || body.Fee.IsNegative() {
		invalid(w, "Multiplier and tick size must be positive; default fee must be nonnegative")
		return
	}
	args := []any{in.Name, in.AssetClass, in.RootSymbol, in.Multiplier.String(), in.TickSize.String(), body.Fee.String(), in.Currency, in.IsActive, in.Symbol}
	query := "INSERT INTO instruments (name, asset_class, root_symbol, multiplier, tick_size, default_fee_per_unit, currency, is_active, symbol) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
	status := http.StatusCreated
	if update {
		if in.Symbol != strings.ToUpper(r.PathValue("symbol")) {
			invalid(w, "Symbol is immutable")
			return
		}
		query = "UPDATE instruments SET name=?, asset_class=?, root_symbol=?, multiplier=?, tick_size=?, default_fee_per_unit=?, currency=?, is_active=? WHERE symbol=?"
		status = http.StatusOK
	}
	out, err := scanInstrument(database.QueryRowContext(r.Context(), query+" RETURNING "+instrumentColumns, args...))
	switch {
	case errors.Is(err, sql.ErrNoRows):
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Instrument not found")
	case sqliteCode(err, sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY, sqlite3.SQLITE_CONSTRAINT_UNIQUE):
		c.WriteError(w, http.StatusConflict, c.CodeConflict, "Instrument symbol already exists")
	case err != nil:
		c.InternalError(w, r, err)
	default:
		c.WriteJSON(w, status, out)
	}
}

func deleteInstrument(w http.ResponseWriter, r *http.Request, database *sql.DB) {
	deleteRow(w, r, database, "DELETE FROM instruments WHERE symbol=?", strings.ToUpper(r.PathValue("symbol")), "Instrument", "Instrument is referenced by ledger records; set is_active=false instead")
}

func sqliteCode(err error, codes ...int) bool {
	var dbErr *sqlite.Error
	if !errors.As(err, &dbErr) {
		return false
	}
	for _, code := range codes {
		if dbErr.Code() == code {
			return true
		}
	}
	return false
}

func invalid(w http.ResponseWriter, message string) {
	c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, message)
}

func deleteRow(w http.ResponseWriter, r *http.Request, database *sql.DB, query, key, kind, conflict string) {
	result, err := database.ExecContext(r.Context(), query, key)
	if sqliteCode(err, sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY) {
		c.WriteError(w, http.StatusConflict, c.CodeConflict, conflict)
		return
	}
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	n, err := result.RowsAffected()
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	if n == 0 {
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, kind+" not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
