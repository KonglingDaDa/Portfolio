package intraday_test

import (
	"net/http"
	"testing"

	c "portfolio/internal/contracts"
)

func TestCSVCommitRollsBackOnExecutionWriteFailure(t *testing.T) {
	s, database := harness(t)
	// Simulate a storage error after the batch, first trade and later trade have
	// already been inserted inside the transaction.
	if _, err := database.ExecContext(t.Context(), `CREATE TRIGGER reject_test_execution
		BEFORE INSERT ON trade_executions WHEN NEW.price = '18000'
		BEGIN SELECT RAISE(ABORT, 'test execution storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	input := c.CSVImportInput{WorkbookID: book, CSV: `symbol,executed_at,action,qty,price
MES,2026-11-09T15:00:00Z,BUY,1,7000
MES,2026-11-09T15:01:00Z,SELL,1,7001
NQ,2026-11-09T15:02:00Z,BUY,1,18000
NQ,2026-11-09T15:03:00Z,SELL,1,18001`}
	request[c.ErrorResponse](t, s, http.MethodPost, "/imports/commit", input, 500)
	if rows := request[c.HistoryResult](t, s, http.MethodGet, "/trades", nil, 200); rows.Total != 0 {
		t.Fatalf("Failed import left %d trades", rows.Total)
	}
	if rows := request[[]c.ImportBatch](t, s, http.MethodGet, "/import-batches", nil, 200); len(rows) != 0 {
		t.Fatalf("Failed import left %d batches", len(rows))
	}
	var legs int
	if err := database.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM trade_executions`).Scan(&legs); err != nil || legs != 0 {
		t.Fatalf("Failed import left %d legs: %v", legs, err)
	}
	if _, err := database.ExecContext(t.Context(), `DROP TRIGGER reject_test_execution`); err != nil {
		t.Fatal(err)
	}
	imported := request[c.CSVImportCommit](t, s, http.MethodPost, "/imports/commit", input, 201)
	if imported.Duplicate || imported.TradeCount != 2 {
		t.Fatalf("Retry of rolled-back import: %+v", imported)
	}
}

func TestFlipConservesSubPrecisionCommission(t *testing.T) {
	s, _ := harness(t)
	in := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES", "execution_legs": []map[string]string{
		{"executed_at": "2026-11-09T15:00:00Z", "action": "BUY", "qty": "1999", "price": "7000", "fee": "0"},
		{"executed_at": "2026-11-09T15:01:00Z", "action": "SELL", "qty": "2000", "price": "7001", "fee": "0.0000000000000000000000008"},
	}}
	out := request[c.TradeSaveResult](t, s, http.MethodPost, "/trades", in, 201).Trades
	if len(out) != 2 || out[1].ClosedAt != nil || len(out[1].Executions) != 1 {
		t.Fatalf("Position flip: %+v", out)
	}
	fee1, fee2 := out[0].Executions[1].Fee, out[1].Executions[0].Fee
	if !fee1.IsPositive() || !fee2.IsPositive() || fee1.Add(fee2.Decimal).String() != "0.0000000000000000000000008" {
		t.Fatalf("Commission not conserved: %s + %s", fee1, fee2)
	}
}
