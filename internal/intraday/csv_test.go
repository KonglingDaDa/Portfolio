package intraday_test

import (
	"net/http"
	"testing"

	c "portfolio/internal/contracts"
)

func TestCSVPreviewCommitDuplicateScopedRollback(t *testing.T) {
	s, database := harness(t)
	manual := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "NQ", "opened_at": "2026-11-08T23:05:00Z", "direction": "LONG", "net_pnl": "900", "realized_r": "2.5"})
	const data = "\uFEFFsymbol,executed_at,action,qty,price,fee\nMESZ6,2026-11-08T23:02:00Z,SELL,5,7010,5\nMESZ6,2026-11-08T23:00:00Z,BUY,2,7000,1\nMESZ6,2026-11-08T23:03:00Z,BUY,3,7005,3\n"
	in := c.CSVImportInput{WorkbookID: book, Filename: "fills.csv", CSV: data}
	p := request[c.CSVImportPreview](t, s, http.MethodPost, "/imports/preview", in, 200)
	if p.RowCount != 3 || len(p.Issues) != 0 || len(p.Trades) != 2 {
		t.Fatalf("Preview: %+v", p)
	}
	if p.Trades[0].TradingDay != "2026-11-09" || p.Trades[0].Weekday != 1 || p.Trades[0].Symbol != "MES" || p.Trades[0].RawSymbol != "MESZ6" || p.Trades[0].ID != "" || p.Trades[0].ImportBatchID != nil {
		t.Fatalf("Preview metadata: %+v", p.Trades[0])
	}
	equalDecimal(t, "preview long net", &p.Trades[0].NetPnL, "97")
	equalDecimal(t, "preview short net", &p.Trades[1].NetPnL, "69")
	batches := request[[]c.ImportBatch](t, s, http.MethodGet, "/import-batches", nil, 200)
	if len(batches) != 0 {
		t.Fatal("Preview wrote a batch")
	}
	commit := func(in c.CSVImportInput, status int) c.CSVImportCommit {
		return request[c.CSVImportCommit](t, s, http.MethodPost, "/imports/commit", in, status)
	}
	b := commit(in, 201)
	if b.Duplicate || b.TradeCount != 2 || b.Batch.RowCount != 3 || b.Batch.ScopeID != book || b.Batch.ContentSHA256 == nil || len(*b.Batch.ContentSHA256) != 64 || b.Batch.SourceFormat != "CUSTOM" {
		t.Fatalf("Commit: %+v", b)
	}
	replay := commit(in, 200)
	if !replay.Duplicate || replay.Batch.ID != b.Batch.ID || replay.TradeCount != 2 {
		t.Fatalf("Idempotency: %+v", replay)
	}
	in.WorkbookID = "wb_other"
	if _, err := database.ExecContext(t.Context(), `INSERT INTO workbooks(id,name,kind) VALUES ('wb_other','Other','SIM')`); err != nil {
		t.Fatal(err)
	}
	other := commit(in, 201)
	if other.Batch.ID == b.Batch.ID || other.Batch.ScopeID != in.WorkbookID {
		t.Fatalf("Workbook import scope: %+v", other)
	}
	batches = request[[]c.ImportBatch](t, s, http.MethodGet, "/import-batches?workbook_id="+book, nil, 200)
	if len(batches) != 1 || batches[0].ID != b.Batch.ID {
		t.Fatalf("List scope: %+v", batches)
	}
	old := request[c.HistoryResult](t, s, http.MethodGet, "/trades?import_batch_id="+b.Batch.ID, nil, 200)
	if old.Total != 2 || len(old.Trades) != 2 {
		t.Fatalf("Imported history: %+v", old)
	}
	out := request[c.CSVImportRollback](t, s, http.MethodDelete, "/import-batches/"+b.Batch.ID, nil, 200)
	if out.DeletedTrades != 2 || out.DeletedExecutions != 4 || out.BatchID != b.Batch.ID {
		t.Fatalf("Rollback: %+v", out)
	}
	request[c.ErrorResponse](t, s, http.MethodGet, "/trades/"+old.Trades[0].ID, nil, 404)
	request[c.ErrorResponse](t, s, http.MethodDelete, "/import-batches/"+b.Batch.ID, nil, 404)
	remaining := request[c.HistoryResult](t, s, http.MethodGet, "/trades?workbook_id="+book, nil, 200)
	if remaining.Total != 1 || remaining.Trades[0].ID != manual.ID {
		t.Fatalf("Rollback affected manual/scope: %+v", remaining)
	}
	var left int
	if err := database.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM trade_executions`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 4 {
		t.Fatalf("Remaining other workbook legs: %d", left)
	}
	in.WorkbookID = book
	if imported := commit(in, 201); imported.Batch.ID == b.Batch.ID || imported.Duplicate {
		t.Fatalf("Reimport after rollback: %+v", imported)
	}
}

func TestCSVPresetsGolden(t *testing.T) {
	s, _ := harness(t)
	for _, tc := range []struct {
		format     c.CSVSourceFormat
		data, want string
	}{
		{"IBKR", "Symbol,DateTime,Buy/Sell,Quantity,TradePrice,IBCommission\nNQH26,20261109;100000,SELL,-1,18000,-2.50\nNQH26,20261109;100100,BUY,1,17990,-2.50\n", "195"},
		{"IBKR", "Statement,Header,Field Name,Field Value\nStatement,Data,BrokerName,IBKR\nTrades,Header,DataDiscriminator,Symbol,Date/Time,Quantity,T. Price,Comm/Fee\nTrades,Data,Order,NQH26,\"2026-11-09, 10:00:00\",-1,18000,-2.50\nTrades,Data,Order,NQH26,\"2026-11-09, 10:01:00\",1,17990,-2.50\nTrades,SubTotal,NQH26,0,0,0,-5\n", "195"},
		{"TRADINGVIEW", "Symbol,Side,Filled Qty,Fill Price,Status,Closing Time,Commission\nCME_MINI:MESZ6,Buy,1,\"7,000.00\",Filled,2026-11-09 10:00:00,0.85\nCME_MINI:MESZ6,Sell,1,\"7,001.00\",Filled,2026-11-09 10:01:00,0.85\nCME_MINI:MESZ6,Sell,,,Cancelled,,\n", "3.3"},
		{"TRADOVATE", "Contract;Buy/Sell;Fill Qty;Fill Price;Fill Time;Commission\nGCM5;Buy;1;2500.05;11/9/2026 10:00:00 AM;2.50\nGCM5;Sell;1;2500.15;11/9/2026 10:01:00 AM;2.50\n", "5"},
		{"TRADOVATE", "symbol,qty,buyPrice,sellPrice,boughtTimestamp,soldTimestamp\nMESZ6,1,7000,7005,2026-11-09 10:00:00,2026-11-09 10:01:00\n", "23.3"},
		{"NINJATRADER", "Instrument,Market pos.,Qty,Entry time,Exit time,Entry price,Exit price,Commission\nMES 12-26,Short,2,11/9/2026 10:00:00 AM,11/9/2026 10:01:00 AM,7005,7000,$3.40\n", "46.6"},
	} {
		t.Run(string(tc.format)+tc.want, func(t *testing.T) {
			p := request[c.CSVImportPreview](t, s, http.MethodPost, "/imports/preview", c.CSVImportInput{WorkbookID: book, SourceFormat: tc.format, CSV: tc.data}, 200)
			if len(p.Issues) != 0 || len(p.Trades) != 1 {
				t.Fatalf("Preset: %+v", p)
			}
			equalDecimal(t, "preset P&L", &p.Trades[0].NetPnL, tc.want)
		})
	}
	p := request[c.CSVImportCommit](t, s, http.MethodPost, "/imports/commit", c.CSVImportInput{WorkbookID: book, CSV: "Contract,Buy/Sell,Fill Qty,Fill Price,Fill Time\nMESZ6,B,1,7000,2026-11-09 10:00:00\nMESZ6,S,1,7001,2026-11-09 10:01:00\n"}, 201)
	if p.Batch.SourceFormat != "TRADOVATE" {
		t.Fatalf("Autodetected %s", p.Batch.SourceFormat)
	}
}

func TestCSVMappingErrorsAndIsolation(t *testing.T) {
	s, _ := harness(t)
	const head = "Product Code\tLogged\tVerb\tUnits\tAmount\tBroker\n"
	zone := "UTC"
	in := c.CSVImportInput{WorkbookID: book, CSV: head + "MESZ6\t2026-11-09 15:00:00\tB\t1\t7000\tOne\nMESZ6\t2026-11-09 15:00:00\tS\t1\t7000\tTwo\nMESH27\t2026-11-09 15:00:00\tB\t1\t7000\tTwo\nNOPE\t2026-11-09 15:00:00\tB\t1\t7000\tTwo\n", DateTimeZone: &zone,
		ColumnMapping: map[string]string{"symbol": "Product Code", "executed_at": "Logged", "action": "Verb", "qty": "Units", "price": "Amount", "account": "Broker"}}
	p := request[c.CSVImportPreview](t, s, http.MethodPost, "/imports/preview", in, 200)
	if p.RowCount != 4 || len(p.Issues) != 1 || p.Issues[0].Row != 5 || p.Issues[0].Code != "UNKNOWN_INSTRUMENT" || len(p.Trades) != 3 {
		t.Fatalf("Mapping/validation: %+v", p)
	}
	for _, trade := range p.Trades {
		if trade.ClosedAt != nil || trade.OpenedAt.Hour() != 15 {
			t.Fatalf("Different accounts or deliveries were combined: %+v", trade)
		}
	}
	request[c.ErrorResponse](t, s, http.MethodPost, "/imports/commit", in, 400)
	if trades := request[c.HistoryResult](t, s, http.MethodGet, "/trades", nil, 200); trades.Total != 0 {
		t.Fatalf("Invalid batch left trades: %+v", trades)
	}
	if batches := request[[]c.ImportBatch](t, s, http.MethodGet, "/import-batches", nil, 200); len(batches) != 0 {
		t.Fatalf("Invalid batch persisted: %+v", batches)
	}
	in = c.CSVImportInput{WorkbookID: book, CSV: "symbol,executed_at,action,qty,price\nMES,2026-03-08 02:00:00,B,1,7000\nMES,2026-11-01 01:00:00,S,1,7000\n"}
	p = request[c.CSVImportPreview](t, s, http.MethodPost, "/imports/preview", in, 200)
	if len(p.Issues) != 2 || p.Issues[0].Row != 2 || p.Issues[1].Row != 3 {
		t.Fatalf("DST local rejection: %+v", p)
	}
}
