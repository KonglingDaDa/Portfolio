package intraday

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	c "portfolio/internal/contracts"
)

type ledger struct {
	db            *sql.DB
	onReviewSaved func(context.Context, *sql.DB, string, string)
}

type Option func(*ledger)

// WithOnReviewSaved runs after commit; the callback may open a write transaction.
func WithOnReviewSaved(fn func(context.Context, *sql.DB, string, string)) Option {
	return func(s *ledger) { s.onReviewSaved = fn }
}

func RegisterRoutes(mux *http.ServeMux, db *sql.DB, stateDir string) {
	RegisterRoutesWithOptions(mux, db, stateDir)
}

func RegisterRoutesWithOptions(mux *http.ServeMux, db *sql.DB, _ string, opts ...Option) {
	const prefix = c.APIPrefix + "/intraday"
	s := ledger{db: db}
	for _, opt := range opts {
		opt(&s)
	}
	mux.HandleFunc("GET "+prefix+"/trades", s.listTrades)
	mux.HandleFunc("GET "+prefix+"/trades/{id}", s.getTrade)
	mux.HandleFunc("POST "+prefix+"/trades", s.saveTrade)
	mux.HandleFunc("PUT "+prefix+"/trades/{id}", s.saveTrade)
	mux.HandleFunc("PATCH "+prefix+"/trades/{id}/review", s.patchReview)
	mux.HandleFunc("DELETE "+prefix+"/trades/{id}", s.deleteTrade)
	mux.HandleFunc("GET "+prefix+"/import-batches", s.listBatches)
	mux.HandleFunc("POST "+prefix+"/imports/preview", s.previewImport)
	mux.HandleFunc("POST "+prefix+"/imports/commit", s.commitImport)
	mux.HandleFunc("DELETE "+prefix+"/import-batches/{id}", s.rollbackImport)
}

func replyError(w http.ResponseWriter, r *http.Request, err error) {
	var invalid invalidRequest
	switch {
	case errors.Is(err, errReviewConflict):
		c.WriteError(w, http.StatusConflict, c.CodeConflict, err.Error())
	case errors.As(err, &invalid):
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, invalid.Error())
	case errors.Is(err, sql.ErrNoRows):
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Record not found")
	default:
		c.InternalError(w, r, err)
	}
}

func (s ledger) getTrade(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	t, err := transact(ctx, s.db, func(tx *sql.Tx) (c.TradeDetail, error) { return readDetail(ctx, tx, r.PathValue("id")) })
	if err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, t)
}

func (s ledger) saveTrade(w http.ResponseWriter, r *http.Request) {
	var in c.TradeInput
	if err := c.DecodeJSON(w, r, &in, 2<<20); err != nil {
		replyError(w, r, invalidRequest(err.Error()))
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	trades, err := transact(ctx, s.db, func(tx *sql.Tx) ([]c.TradeDetail, error) {
		var previous *c.Trade
		if id != "" {
			t, err := readTrade(tx.QueryRowContext(ctx, `SELECT `+tradeColumns+` FROM trades `+ReviewMetaJoin+` WHERE id = ?`, id))
			if err != nil {
				return nil, err
			}
			if in.ExpectedRevision != nil && *in.ExpectedRevision != t.Revision {
				return nil, errReviewConflict
			}
			previous = &t
			if t.ImportBatchID != nil && t.WorkbookID != in.WorkbookID {
				return nil, invalidRequest("Cannot move an imported trade to a different workbook")
			}
		}
		trades, err := prepareTrade(ctx, tx, in, previous)
		if err != nil {
			return nil, err
		}
		if previous != nil {
			trades[0].ID = id
		}
		for i := range trades {
			if i > 0 {
				trades[i].Revision = 1
			}
			if previous != nil {
				trades[i].ImportBatchID = previous.ImportBatchID
			}
			if err := writeTrade(ctx, tx, &trades[i]); err != nil {
				return nil, err
			}
		}
		return trades, nil
	})
	if err != nil {
		replyError(w, r, err)
		return
	}
	status := http.StatusOK
	if r.Method == http.MethodPost {
		status = http.StatusCreated
	}
	c.WriteJSON(w, status, c.TradeSaveResult{Trades: trades})
}

func (s ledger) deleteTrade(w http.ResponseWriter, r *http.Request) {
	result, err := s.db.ExecContext(r.Context(), `DELETE FROM trades WHERE id = ?`, r.PathValue("id"))
	if err != nil {
		replyError(w, r, err)
		return
	}
	n, err := result.RowsAffected()
	if err != nil {
		replyError(w, r, err)
		return
	}
	if n == 0 {
		replyError(w, r, sql.ErrNoRows)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
