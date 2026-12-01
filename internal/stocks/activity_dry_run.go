package stocks

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"

	c "portfolio/internal/contracts"
)

func (s service) dryRunActivity(w http.ResponseWriter, r *http.Request) {
	type body struct {
		ActivityID *string       `json:"activity_id"`
		Input      *activityWire `json:"input"`
	}
	in, err := decode[body](w, r, 256<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	activity, err := in.Input.normalized()
	var out c.StockActivityImpact
	if err == nil {
		out, err = s.preview(r.Context(), in.ActivityID, *activity)
	}
	if err != nil {
		_, problem := publicError(err)
		if problem == nil {
			fail(w, r, err)
			return
		}
		out = c.StockActivityImpact{Error: problem}
	}
	c.WriteJSON(w, 200, out)
}

func (s service) preview(ctx context.Context, key *string, in c.StockActivityInput) (c.StockActivityImpact, error) {
	var out c.StockActivityImpact
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	candidate := c.StockActivity{ID: "candidate", CreatedAt: s.now().UTC()}
	var oldAccount string
	if key != nil {
		candidate, err = scanActivity(tx.QueryRowContext(ctx, "SELECT "+actCols+" FROM stock_activities a WHERE id=?", *key))
		if errors.Is(err, sql.ErrNoRows) {
			return out, notFound("Stock activity not found")
		}
		if err != nil {
			return out, err
		}
		oldAccount = candidate.AccountID
	}
	account, err := getAccount(ctx, tx, in.AccountID)
	if err != nil {
		return out, err
	}
	if account.IsArchived && oldAccount != in.AccountID {
		return out, conflict("Cannot add activities to an archived account")
	}
	if in.Symbol != nil {
		if _, err := checkInstrument(ctx, tx, *in.Symbol); err != nil {
			return out, err
		}
	}
	if oldAccount != "" && oldAccount != in.AccountID {
		acts, err := readActivities(ctx, tx, oldAccount, false)
		if err != nil {
			return out, err
		}
		acts = withoutActivity(acts, candidate.ID)
		if err := replayLedger(acts, "", nil); err != nil {
			return out, err
		}
	}
	acts, err := readActivities(ctx, tx, in.AccountID, false)
	if err != nil {
		return out, err
	}
	acts = withoutActivity(acts, candidate.ID)
	candidate.StockActivityInput = in
	acts = append(acts, candidate)
	slices.SortFunc(acts, compareActivity)
	if err := replayLedger(acts, candidate.ID, &out); err != nil {
		return out, err
	}
	if err := tx.Rollback(); err != nil && !errors.Is(err, sql.ErrTxDone) {
		return out, err
	}
	return out, nil
}

func withoutActivity(acts []c.StockActivity, key string) []c.StockActivity {
	return slices.DeleteFunc(acts, func(a c.StockActivity) bool { return a.ID == key })
}

// Compare at the candidate's timestamp, not the account's final state. Later
// activities still replay so an edit cannot invalidate existing inventory.
func previewActivity(l *ledger, a c.StockActivity, out *c.StockActivityImpact) error {
	key := positionKey{account: a.AccountID}
	if a.Symbol != nil {
		key.symbol = *a.Symbol
	}
	p := l.get(key)
	out.CashBefore, out.QtyBefore = dec(l.cash), dec(p.qty)
	if p.qty.IsPositive() {
		out.AvgCostBefore = ptr(div(p.basis, p.qty))
	}
	realized := l.realized
	if err := l.applyWithLots(a, &out.LotsConsumed); err != nil {
		return err
	}
	out.CashAfter, out.QtyAfter = dec(l.cash), dec(p.qty)
	if p.qty.IsPositive() {
		out.AvgCostAfter = ptr(div(p.basis, p.qty))
	}
	if a.ActivityType == c.StockActivityTypeSell {
		out.RealizedPnL = ptr(l.realized.Sub(realized))
	}
	return nil
}
