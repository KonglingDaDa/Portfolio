package intraday

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"time"

	c "portfolio/internal/contracts"
)

const batchColumns = `id, domain, scope_id, source_format, filename, row_count, content_sha256, created_at`

func readBatch(row scanner) (b c.ImportBatch, err error) {
	var at string
	if err = row.Scan(&b.ID, &b.Domain, &b.ScopeID, &b.SourceFormat, &b.Filename, &b.RowCount, &b.ContentSHA256, &at); err != nil {
		return b, err
	}
	b.CreatedAt, err = time.Parse(time.RFC3339Nano, at)
	return b, err
}

func (s ledger) listBatches(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := `SELECT ` + batchColumns + ` FROM import_batches WHERE domain = 'INTRADAY'`
	var args []any
	if id := q.Get("workbook_id"); id != "" {
		query += ` AND scope_id = ?`
		args = append(args, id)
	}
	rows, err := s.db.QueryContext(r.Context(), query+` ORDER BY created_at DESC, id DESC`, args...)
	if err != nil {
		replyError(w, r, err)
		return
	}
	defer rows.Close()
	var batches c.List[c.ImportBatch]
	for rows.Next() {
		b, err := readBatch(rows)
		if err != nil {
			replyError(w, r, err)
			return
		}
		batches = append(batches, b)
	}
	if err := rows.Err(); err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, batches)
}

const maxImportBody = 8 << 20

func (s ledger) previewImport(w http.ResponseWriter, r *http.Request) {
	var in c.CSVImportInput
	if err := c.DecodeJSON(w, r, &in, maxImportBody); err != nil {
		replyError(w, r, invalidRequest(err.Error()))
		return
	}
	preview, err := previewCSV(r.Context(), s.db, in)
	if err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, preview.response)
}

func (s ledger) commitImport(w http.ResponseWriter, r *http.Request) {
	var in c.CSVImportCommitRequest
	if err := c.DecodeJSON(w, r, &in, maxImportBody); err != nil {
		replyError(w, r, invalidRequest(err.Error()))
		return
	}
	ctx := r.Context()
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(in.CSV)))
	out, err := transact(ctx, s.db, func(tx *sql.Tx) (result c.CSVImportCommit, err error) {
		result.Batch, err = readBatch(tx.QueryRowContext(ctx, `SELECT `+batchColumns+` FROM import_batches
			WHERE domain = 'INTRADAY' AND scope_id = ? AND content_sha256 = ?`, in.WorkbookID, digest))
		if err == nil {
			result.Duplicate = true
			err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM trades WHERE import_batch_id = ?`, result.Batch.ID).Scan(&result.TradeCount)
			return result, err
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return result, err
		}
		preview, err := previewCSV(ctx, tx, in.CSVImportInput)
		if err != nil {
			return result, err
		}
		if len(preview.response.Issues) > 0 {
			first := preview.response.Issues[0]
			return result, invalidRequest(fmt.Sprintf("CSV has %d issue(s); first at row %d (%s): %s", len(preview.response.Issues), first.Row, first.Field, first.Message))
		}
		b := c.ImportBatch{ID: "batch_" + rand.Text(), Domain: c.ImportDomainIntraday, ScopeID: in.WorkbookID, SourceFormat: string(preview.format), Filename: in.Filename, RowCount: preview.response.RowCount, ContentSHA256: &digest, CreatedAt: time.Now().UTC()}
		if _, err := tx.ExecContext(ctx, `INSERT INTO import_batches (`+batchColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, b.ID, b.Domain, b.ScopeID, b.SourceFormat, b.Filename, b.RowCount, b.ContentSHA256, b.CreatedAt.Format(timestampLayout)); err != nil {
			return result, err
		}
		for i := range preview.response.Trades {
			t := &preview.response.Trades[i]
			t.ImportBatchID = &b.ID
			if err := writeTrade(ctx, tx, t); err != nil {
				return result, err
			}
		}
		result.Batch, result.TradeCount = b, len(preview.response.Trades)
		return result, nil
	})
	if err != nil {
		replyError(w, r, err)
		return
	}
	status := http.StatusCreated
	if out.Duplicate {
		status = http.StatusOK
	}
	c.WriteJSON(w, status, out)
}

func (s ledger) rollbackImport(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	out, err := transact(ctx, s.db, func(tx *sql.Tx) (c.CSVImportRollback, error) { return deleteBatch(ctx, tx, id) })
	if err != nil {
		replyError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func deleteBatch(ctx context.Context, tx *sql.Tx, id string) (out c.CSVImportRollback, err error) {
	out.BatchID = id
	if err := tx.QueryRowContext(ctx, `SELECT id FROM import_batches WHERE id = ? AND domain = 'INTRADAY'`, id).Scan(&out.BatchID); err != nil {
		return out, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM trades WHERE import_batch_id = ?`, id).Scan(&out.DeletedTrades); err != nil {
		return out, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM trade_executions WHERE trade_id IN (SELECT id FROM trades WHERE import_batch_id = ?)`, id).Scan(&out.DeletedExecutions); err != nil {
		return out, err
	}
	// Foreign keys cascade through trades to execution legs in the same transaction.
	_, err = tx.ExecContext(ctx, `DELETE FROM import_batches WHERE id = ? AND domain = 'INTRADAY'`, id)
	return out, err
}
