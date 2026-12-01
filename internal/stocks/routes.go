// Package stocks serves the investment ledger. Activities are the only source
// of cash and FIFO state; imports, updates and deletes replay that same ledger.
package stocks

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type service struct {
	db       *sql.DB
	provider quoteProvider
	now      func() time.Time
}

const prefix = c.APIPrefix + "/stocks"

func RegisterRoutes(mux *http.ServeMux, db *sql.DB, _ string) {
	s := service{db: db, provider: publicQuotes(), now: time.Now}
	s.register(mux)
}
func (s service) register(mux *http.ServeMux) {
	for route, handler := range map[string]http.HandlerFunc{
		"GET /accounts": s.accounts, "POST /accounts": s.saveAccount, "PUT /accounts/{id}": s.saveAccount,
		"POST /activities/dry-run": s.dryRunActivity, "GET /activities": s.activities, "POST /activities": s.activityWrite, "PUT /activities/{id}": s.activityWrite, "DELETE /activities/{id}": s.activityWrite,
		"POST /imports/preview": s.importCSV, "POST /imports/commit": s.importCSV, "GET /import-batches": s.batches, "DELETE /import-batches/{id}": s.rollbackBatch,
		"GET /holdings": s.holdings, "GET /overview": s.overview, "GET /performance": s.performance,
		"PUT /accounts/{id}/position-plans/{symbol}": s.savePlan, "PUT /quotes/{symbol}": s.saveQuote, "POST /quotes/refresh": s.refreshQuotes,
		"GET /quotes": s.listQuotes, "POST /quotes/backfill": s.backfillQuotes, "POST /quotes/import": s.importQuotes,
	} {
		method, path, _ := strings.Cut(route, " ")
		mux.HandleFunc(method+" "+prefix+path, handler)
	}
}

type invalid string

func (e invalid) Error() string { return string(e) }

type notFound string

func (e notFound) Error() string { return string(e) }

type conflict string

func (e conflict) Error() string { return string(e) }
func publicError(err error) (int, *c.APIError) {
	var v invalid
	var n notFound
	var cf conflict
	var inventory inventoryError
	switch {
	case errors.As(err, &v):
		return 400, &c.APIError{Code: c.CodeInvalidRequest, Message: v.Error()}
	case errors.As(err, &n):
		return 404, &c.APIError{Code: c.CodeNotFound, Message: n.Error()}
	case errors.As(err, &cf):
		return 409, &c.APIError{Code: c.CodeConflict, Message: cf.Error()}
	case errors.As(err, &inventory):
		return 400, &c.APIError{Code: c.CodeInvalidRequest, Message: inventory.Error()}
	default:
		return 500, nil
	}
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	if status, problem := publicError(err); problem != nil {
		c.WriteError(w, status, problem.Code, problem.Message)
	} else {
		c.InternalError(w, r, err)
	}
}

func decode[T any](w http.ResponseWriter, r *http.Request, n int64) (*T, error) {
	var in *T
	if err := c.DecodeJSON(w, r, &in, n); err != nil || in == nil {
		return nil, invalid("Expected valid JSON request body")
	}
	return in, nil
}

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}
type scanner interface{ Scan(...any) error }

func dec(v decimal.Decimal) c.Decimal  { return c.Decimal{Decimal: v} }
func ptr(v decimal.Decimal) *c.Decimal { d := dec(v); return &d }
func zero() decimal.Decimal            { return decimal.Zero }

var one = decimal.NewFromInt(1)
var hundred = decimal.NewFromInt(100)

func div(a, b decimal.Decimal) decimal.Decimal { return a.DivRound(b, 24) }
func pct(n, d decimal.Decimal) *c.Decimal {
	if d.IsZero() {
		return nil
	}
	return ptr(div(n.Mul(hundred), d))
}
func id(prefix string) string { return prefix + strings.ReplaceAll(rand.Text(), "-", "") }

const timeLayout = "2006-01-02T15:04:05.000000000Z"

func stamp(v time.Time) string { return v.UTC().Format(timeLayout) }
func dayOf(t time.Time) string { return t.UTC().Format(time.DateOnly) }
func parseDay(v string) (time.Time, error) {
	t, e := time.Parse(time.DateOnly, v)
	if e != nil || t.Year() < 1 || t.Format(time.DateOnly) != v {
		return t, invalid("Date must be YYYY-MM-DD")
	}
	return t, nil
}

var tickerRE = regexp.MustCompile(`^[A-Z][A-Z0-9]{0,11}([.-][A-Z0-9]{1,5})?$`)

func ticker(v string) (string, error) {
	v = strings.ToUpper(strings.TrimSpace(v))
	if !tickerRE.MatchString(v) {
		return "", invalid("Invalid stock or ETF symbol")
	}
	return v, nil
}

const accountCols = "id,name,currency,is_archived,created_at"

func scanAccount(row scanner) (v c.StockAccount, e error) {
	var created string
	if e = row.Scan(&v.ID, &v.Name, &v.Currency, &v.IsArchived, &created); e == nil {
		v.CreatedAt, e = time.Parse(time.RFC3339Nano, created)
	}
	return
}
func getAccount(ctx context.Context, q queryer, id string) (c.StockAccount, error) {
	v, err := scanAccount(q.QueryRowContext(ctx, "SELECT "+accountCols+" FROM stock_accounts WHERE id=?", id))
	if errors.Is(err, sql.ErrNoRows) {
		err = notFound("Stock account not found")
	}
	return v, err
}
func (s service) accounts(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), "SELECT "+accountCols+" FROM stock_accounts ORDER BY is_archived, name, id")
	if err != nil {
		fail(w, r, err)
		return
	}
	defer rows.Close()
	var out c.List[c.StockAccount]
	for rows.Next() {
		v, err := scanAccount(rows)
		if err != nil {
			fail(w, r, err)
			return
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}
func (s service) saveAccount(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.StockAccountInput](w, r, 16<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	if in.Currency == "" {
		in.Currency = "USD"
	}
	if in.Name == "" || len(in.Name) > 512 || in.Currency != "USD" {
		fail(w, r, invalid("Account name is required (1–512 bytes); the US stock ledger uses USD"))
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	key := r.PathValue("id")
	status := 200
	if r.Method == http.MethodPost {
		key = id("acc_")
		status = 201
		_, err = tx.ExecContext(ctx, `INSERT INTO stock_accounts(id,name,currency,is_archived) VALUES (?,?,?,?)`, key, in.Name, in.Currency, in.IsArchived)
	} else {
		_, err = tx.ExecContext(ctx, `UPDATE stock_accounts SET name=?,currency=?,is_archived=? WHERE id=?`, in.Name, in.Currency, in.IsArchived, key)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	out, err := getAccount(ctx, tx, key)
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, status, out)
}

func checkInstrument(ctx context.Context, q queryer, symbol string) (bool, error) {
	var asset c.AssetClass
	var currency string
	err := q.QueryRowContext(ctx, `SELECT asset_class,currency FROM instruments WHERE symbol=?`, symbol).Scan(&asset, &currency)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if (asset != c.AssetClassStock && asset != c.AssetClassEtf) || currency != "USD" {
		return true, invalid(fmt.Sprintf("%s is not a USD stock or ETF", symbol))
	}
	return true, nil
}

func ensureInstrument(ctx context.Context, tx *sql.Tx, symbol string) error {
	exists, err := checkInstrument(ctx, tx, symbol)
	if err != nil || exists {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO instruments(symbol,name,asset_class,root_symbol,multiplier,tick_size,default_fee_per_unit,currency) VALUES (?,?,'STOCK',?,'1','0.01','0','USD')`, symbol, symbol, symbol)
	return err
}

func (s service) savePlan(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.StockPositionPlanInput](w, r, 256<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	symbol, err := ticker(r.PathValue("symbol"))
	if err != nil {
		fail(w, r, err)
		return
	}
	if (in.StopPrice != nil && !in.StopPrice.IsPositive()) || (in.TargetPrice != nil && !in.TargetPrice.IsPositive()) {
		fail(w, r, invalid("Stop and target prices must be positive"))
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	account := r.PathValue("id")
	if _, err := getAccount(ctx, tx, account); err != nil {
		fail(w, r, err)
		return
	}
	if err := ensureInstrument(ctx, tx, symbol); err != nil {
		fail(w, r, err)
		return
	}
	now := s.now().UTC()
	_, err = tx.ExecContext(ctx, `INSERT INTO stock_position_plans(account_id,symbol,stop_price,target_price,notes_md,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,symbol) DO UPDATE SET stop_price=excluded.stop_price,target_price=excluded.target_price,notes_md=excluded.notes_md,updated_at=excluded.updated_at`, account, symbol, in.StopPrice, in.TargetPrice, in.NotesMD, stamp(now))
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, c.StockPositionPlan{StockPositionPlanInput: *in, AccountID: account, Symbol: symbol, UpdatedAt: now})
}
