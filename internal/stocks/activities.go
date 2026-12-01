package stocks

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

const actCols = `a.id,a.account_id,a.symbol,a.activity_type,a.occurred_at,a.qty,a.price,a.fee,a.net_amount,a.split_ratio,a.notes_md,a.import_batch_id,a.created_at`

func scanActivity(row scanner) (v c.StockActivity, err error) {
	var t, created string
	err = row.Scan(&v.ID, &v.AccountID, &v.Symbol, &v.ActivityType, &t, &v.Qty, &v.Price, &v.Fee, &v.NetAmount, &v.SplitRatio, &v.NotesMD, &v.ImportBatchID, &created)
	if err != nil {
		return v, err
	}
	v.OccurredAt, err = time.Parse(time.RFC3339Nano, t)
	if err != nil {
		return v, err
	}
	v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
	return v, err
}
func readActivities(ctx context.Context, q queryer, account string, activeOnly bool) ([]c.StockActivity, error) {
	stmt := "SELECT " + actCols + " FROM stock_activities a JOIN stock_accounts s ON s.id=a.account_id"
	var args []any
	if account != "" {
		stmt += " WHERE a.account_id=?"
		args = append(args, account)
	} else if activeOnly {
		stmt += " WHERE NOT s.is_archived"
	}
	rows, err := q.QueryContext(ctx, stmt, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []c.StockActivity
	for rows.Next() {
		v, err := scanActivity(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortFunc(out, compareActivity)
	return out, nil
}
func compareActivity(a, b c.StockActivity) int {
	if v := a.OccurredAt.Compare(b.OccurredAt); v != 0 {
		return v
	}
	if v := a.CreatedAt.Compare(b.CreatedAt); v != 0 {
		return v
	}
	return cmp.Compare(a.ID, b.ID)
}

func validActivity(t c.StockActivityType) bool {
	switch t {
	case c.StockActivityTypeBuy, c.StockActivityTypeSell, c.StockActivityTypeDividend, c.StockActivityTypeDrip, c.StockActivityTypeSplit, c.StockActivityTypeDeposit, c.StockActivityTypeWithdrawal, c.StockActivityTypeFee, c.StockActivityTypeTax, c.StockActivityTypeInterest:
		return true
	}
	return false
}
func normalize(in *c.StockActivityInput) error {
	if in.AccountID == "" {
		return invalid("account_id is required")
	}
	if !validActivity(in.ActivityType) {
		return invalid("Unknown stock activity type")
	}
	if in.OccurredAt.IsZero() || in.OccurredAt.Year() < 1 || in.OccurredAt.Year() > 9999 {
		return invalid("occurred_at must be a nonzero RFC3339 timestamp")
	}
	in.OccurredAt = in.OccurredAt.UTC()
	if in.Symbol != nil {
		s, e := ticker(*in.Symbol)
		if e != nil {
			return e
		}
		in.Symbol = &s
	}
	if in.Fee.IsNegative() {
		return invalid("fee cannot be negative")
	}
	switch in.ActivityType {
	case c.StockActivityTypeBuy, c.StockActivityTypeSell, c.StockActivityTypeDrip:
		if in.Symbol == nil || in.Qty == nil || !in.Qty.IsPositive() || in.Price == nil || !in.Price.IsPositive() || in.SplitRatio != nil {
			return invalid("BUY, SELL and DRIP require symbol, positive qty and price, and no split_ratio")
		}
		if (in.ActivityType == c.StockActivityTypeBuy && !in.NetAmount.IsNegative()) || (in.ActivityType == c.StockActivityTypeSell && in.NetAmount.IsNegative()) || (in.ActivityType == c.StockActivityTypeDrip && in.NetAmount.IsPositive()) {
			return invalid("BUY needs a negative cash delta, SELL a nonnegative delta, and DRIP a nonpositive delta")
		}
	case c.StockActivityTypeSplit:
		if in.Symbol == nil || in.SplitRatio == nil || !in.SplitRatio.IsPositive() || !in.NetAmount.IsZero() || !in.Fee.IsZero() || in.Qty != nil || in.Price != nil {
			return invalid("SPLIT requires symbol and positive split ratio, with no cash delta, fee, qty or price")
		}
	default:
		if in.Qty != nil || in.Price != nil || in.SplitRatio != nil || !in.Fee.IsZero() {
			return invalid("Cash activities do not take qty, price, split_ratio or fee; record the cash change in net_amount")
		}
		switch in.ActivityType {
		case c.StockActivityTypeDividend:
			if in.Symbol == nil || in.NetAmount.IsNegative() {
				return invalid("DIVIDEND requires symbol and nonnegative net_amount")
			}
		case c.StockActivityTypeDeposit, c.StockActivityTypeInterest:
			if in.Symbol != nil || !in.NetAmount.IsPositive() {
				return invalid("DEPOSIT and INTEREST require a positive net_amount and no symbol")
			}
		case c.StockActivityTypeWithdrawal, c.StockActivityTypeFee, c.StockActivityTypeTax:
			if (in.ActivityType == c.StockActivityTypeWithdrawal && in.Symbol != nil) || !in.NetAmount.IsNegative() {
				return invalid("WITHDRAWAL, FEE and TAX require a negative net_amount; WITHDRAWAL has no symbol")
			}
		}
	}
	return nil
}

func (s service) activities(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f, err := dateFilter(q.Get("account_id"), q.Get("date_from"), q.Get("date_to"))
	if err != nil {
		fail(w, r, err)
		return
	}
	symbol := q.Get("symbol")
	if symbol != "" {
		symbol, err = ticker(symbol)
		if err != nil {
			fail(w, r, err)
			return
		}
	}
	kind := c.StockActivityType(q.Get("activity_type"))
	if kind != "" && !validActivity(kind) {
		fail(w, r, invalid("Invalid activity_type"))
		return
	}
	kinds := map[c.StockActivityType]bool{}
	if raw := q.Get("activity_types"); raw != "" {
		for _, item := range strings.Split(raw, ",") {
			t := c.StockActivityType(strings.TrimSpace(item))
			if !validActivity(t) {
				fail(w, r, invalid("Invalid activity_types"))
				return
			}
			kinds[t] = true
		}
	}
	search := strings.ToLower(strings.TrimSpace(q.Get("q")))
	limit, err := pagination(q.Get("limit"))
	if err != nil {
		fail(w, r, err)
		return
	}
	offset, err := pagination(q.Get("offset"))
	if err != nil {
		fail(w, r, err)
		return
	}
	ctx := r.Context()
	if f.account != "" {
		if _, err := getAccount(ctx, s.db, f.account); err != nil {
			fail(w, r, err)
			return
		}
	}
	items, err := readActivities(ctx, s.db, f.account, false)
	if err != nil {
		fail(w, r, err)
		return
	}
	var out c.StockActivityPage
	typeTotals := map[c.StockActivityType]c.StockActivityTypeTotal{}
	symbols := map[string]int{}
	for i := len(items) - 1; i >= 0; i-- {
		a := items[i]
		sym := ""
		if a.Symbol != nil {
			sym = *a.Symbol
		}
		if !f.contains(dayOf(a.OccurredAt)) || (symbol != "" && symbol != sym) {
			continue
		}
		if search != "" && !strings.Contains(strings.ToLower(sym), search) && !strings.Contains(strings.ToLower(a.NotesMD), search) {
			continue
		}
		v := typeTotals[a.ActivityType]
		v.ActivityType = a.ActivityType
		v.Count++
		v.NetAmount = dec(v.NetAmount.Add(a.NetAmount.Decimal))
		v.Fee = dec(v.Fee.Add(a.Fee.Decimal))
		typeTotals[a.ActivityType] = v
		if (kind != "" && kind != a.ActivityType) || (len(kinds) > 0 && !kinds[a.ActivityType]) {
			continue
		}
		if sym != "" {
			symbols[sym]++
		}
		out.Total++
		if out.Total <= offset || (limit > 0 && len(out.Activities) >= limit) {
			continue
		}
		out.Activities = append(out.Activities, a)
	}
	for _, v := range typeTotals {
		out.TypeTotals = append(out.TypeTotals, v)
	}
	slices.SortFunc(out.TypeTotals, func(a, b c.StockActivityTypeTotal) int { return cmp.Compare(a.ActivityType, b.ActivityType) })
	for sym, count := range symbols {
		out.SymbolCounts = append(out.SymbolCounts, c.StockSymbolCount{Symbol: sym, Count: count})
	}
	slices.SortFunc(out.SymbolCounts, func(a, b c.StockSymbolCount) int { return cmp.Compare(a.Symbol, b.Symbol) })
	c.WriteJSON(w, 200, out)
}
func pagination(v string) (int, error) {
	if v == "" {
		return 0, nil
	}
	n, e := strconv.Atoi(v)
	if e != nil || n < 0 {
		return 0, invalid("Pagination requires nonnegative integers")
	}
	return n, nil
}

type filter struct{ account, from, to string }

func dateFilter(account, from, to string) (filter, error) {
	f := filter{account, from, to}
	for _, d := range []string{from, to} {
		if d != "" {
			if _, err := parseDay(d); err != nil {
				return f, err
			}
		}
	}
	if from != "" && to != "" && from > to {
		return f, invalid("date_from must not follow date_to")
	}
	return f, nil
}
func (f filter) contains(day string) bool {
	return (f.from == "" || day >= f.from) && (f.to == "" || day <= f.to)
}

type activityWire struct {
	c.StockActivityInput
	NetAmount *c.Decimal `json:"net_amount"`
}

func (in *activityWire) normalized() (*c.StockActivityInput, error) {
	if in == nil || in.NetAmount == nil {
		return nil, invalid("net_amount is required")
	}
	in.StockActivityInput.NetAmount = *in.NetAmount
	return &in.StockActivityInput, normalize(&in.StockActivityInput)
}

func (s service) activityWrite(w http.ResponseWriter, r *http.Request) {
	var in *c.StockActivityInput
	if r.Method != http.MethodDelete {
		body, err := decode[activityWire](w, r, 256<<10)
		if err != nil {
			fail(w, r, err)
			return
		}
		in, err = body.normalized()
		if err != nil {
			fail(w, r, err)
			return
		}
	}
	out, err := s.writeActivity(r.Context(), r.PathValue("id"), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	if in == nil {
		w.WriteHeader(204)
		return
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	c.WriteJSON(w, status, out)
}
func (s service) writeActivity(ctx context.Context, key string, in *c.StockActivityInput) (c.StockActivity, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return c.StockActivity{}, err
	}
	defer tx.Rollback()
	var v c.StockActivity
	var old string
	if key != "" {
		v, err = scanActivity(tx.QueryRowContext(ctx, "SELECT "+actCols+" FROM stock_activities a WHERE id=?", key))
		if errors.Is(err, sql.ErrNoRows) {
			return v, notFound("Stock activity not found")
		}
		if err != nil {
			return v, err
		}
		old = v.AccountID
	}
	if in == nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM stock_activities WHERE id=?`, key); err != nil {
			return v, err
		}
	} else {
		account, err := getAccount(ctx, tx, in.AccountID)
		if err != nil {
			return v, err
		}
		if account.IsArchived && old != in.AccountID {
			return v, conflict("Cannot add activities to an archived account")
		}
		if in.Symbol != nil {
			if err := ensureInstrument(ctx, tx, *in.Symbol); err != nil {
				return v, err
			}
		}
		v.StockActivityInput = *in
		if key == "" {
			v.ID, v.CreatedAt = id("sa_"), s.now().UTC()
			if err := insertActivity(ctx, tx, v); err != nil {
				return v, err
			}
		} else if _, err := tx.ExecContext(ctx, `UPDATE stock_activities SET account_id=?,symbol=?,activity_type=?,occurred_at=?,qty=?,price=?,fee=?,net_amount=?,split_ratio=?,notes_md=? WHERE id=?`, v.AccountID, v.Symbol, v.ActivityType, stamp(v.OccurredAt), v.Qty, v.Price, v.Fee, v.NetAmount, v.SplitRatio, v.NotesMD, v.ID); err != nil {
			return v, err
		}
	}
	if old != "" && old != v.AccountID {
		if err := validateLedger(ctx, tx, old); err != nil {
			return v, err
		}
	}
	if err := validateLedger(ctx, tx, v.AccountID); err != nil {
		return v, err
	}
	return v, tx.Commit()
}
func insertActivity(ctx context.Context, tx *sql.Tx, v c.StockActivity) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,qty,price,fee,net_amount,split_ratio,notes_md,import_batch_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, v.ID, v.AccountID, v.Symbol, v.ActivityType, stamp(v.OccurredAt), v.Qty, v.Price, v.Fee, v.NetAmount, v.SplitRatio, v.NotesMD, v.ImportBatchID, stamp(v.CreatedAt))
	return err
}
func validateLedger(ctx context.Context, q queryer, account string) error {
	acts, err := readActivities(ctx, q, account, false)
	if err != nil {
		return err
	}
	return replayLedger(acts, "", nil)
}

// replayLedger is shared by mutation validation and read-only previews.
func replayLedger(acts []c.StockActivity, candidate string, impact *c.StockActivityImpact) error {
	state := newLedger()
	for _, a := range acts {
		var err error
		if impact != nil && a.ID == candidate {
			err = previewActivity(state, a, impact)
		} else {
			err = state.apply(a)
		}
		if err != nil {
			return fmt.Errorf("activity %s: %w", a.ID, err)
		}
	}
	return nil
}

func sourceFormat(v c.CSVSourceFormat) bool {
	switch v {
	case c.CSVSourceFormatCustom, c.CSVSourceFormatIbkr, c.CSVSourceFormatTradingview, c.CSVSourceFormatTradovate, c.CSVSourceFormatNinjatrader:
		return true
	}
	return false
}
