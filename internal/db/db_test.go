package db_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"portfolio/internal/db"
)

func openLedger(t *testing.T, dir string) *sql.DB {
	t.Helper()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := database.Close(); err != nil {
			t.Error(err)
		}
	})
	return database
}

func execSQL(t *testing.T, q *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := q.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestOpenMigratesAndSeedsLedger(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "ledger # % 账本")
	database := openLedger(t, dir)
	if info, err := os.Stat(filepath.Join(dir, "attachments")); err != nil || !info.IsDir() {
		t.Fatalf("attachment directory: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "ledger.db")); err != nil {
		t.Fatal(err)
	}
	tables := []string{"instruments", "app_settings", "workbooks", "trades", "trade_executions", "trade_attachments", "daily_reviews", "pattern_cards", "attachments", "import_batches", "stock_accounts", "stock_activities", "stock_quotes", "stock_position_plans"}
	for _, table := range tables {
		var n int
		if err := database.QueryRow("SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name=?", table).Scan(&n); err != nil || n != 1 {
			t.Fatalf("table %s: count %d, err %v", table, n, err)
		}
	}
	want := map[string][4]string{
		"GC": {"FUTURES", "100", "0.10", "2.50"}, "MGC": {"FUTURES", "10", "0.10", "0.85"},
		"NQ": {"FUTURES", "20", "0.25", "2.50"}, "MNQ": {"FUTURES", "2", "0.25", "0.85"},
		"ES": {"FUTURES", "50", "0.25", "2.50"}, "MES": {"FUTURES", "5", "0.25", "0.85"},
		"SPY": {"ETF", "1", "0.01", "1.00"}, "QQQ": {"ETF", "1", "0.01", "1.00"},
		"NVDA": {"STOCK", "1", "0.01", "1.00"}, "AAPL": {"STOCK", "1", "0.01", "1.00"},
	}
	for symbol, expected := range want {
		var got [4]string
		var root string
		if err := database.QueryRow("SELECT root_symbol, asset_class, multiplier, tick_size, default_fee_per_unit FROM instruments WHERE symbol=?", symbol).Scan(&root, &got[0], &got[1], &got[2], &got[3]); err != nil {
			t.Fatal(err)
		}
		if got != expected || root != symbol {
			t.Errorf("%s: got %v root=%s, want %v root=%s", symbol, got, root, expected, symbol)
		}
	}
	var workbook, kind, account, currency string
	var include bool
	if err := database.QueryRow("SELECT name,kind,include_in_stats FROM workbooks WHERE id='wb_default_live'").Scan(&workbook, &kind, &include); err != nil || workbook != "实盘主账本" || kind != "LIVE" || !include {
		t.Fatalf("default workbook: %s %s %t (%v)", workbook, kind, include, err)
	}
	if err := database.QueryRow("SELECT name,currency FROM stock_accounts WHERE id='acc_us_main'").Scan(&account, &currency); err != nil || account != "美股主账户" || currency != "USD" {
		t.Fatalf("default account: %s %s (%v)", account, currency, err)
	}
	for key, threshold := range map[string]string{"max_daily_loss": "500", "max_single_loss": "300", "max_position_qty": "10", "max_profit_drawback_pct": "50", "max_consecutive_losses": "3", "max_daily_trades": "5"} {
		var raw string
		if err := database.QueryRow("SELECT value_json FROM app_settings WHERE key=?", key).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var rule struct {
			Enabled   bool
			Threshold string
		}
		if err := json.Unmarshal([]byte(raw), &rule); err != nil || !rule.Enabled || rule.Threshold != threshold {
			t.Fatalf("%s: %s (%v)", key, raw, err)
		}
	}
	execSQL(t, database, "UPDATE instruments SET multiplier='101' WHERE symbol='GC'")
	execSQL(t, database, `UPDATE app_settings SET value_json='"dark"' WHERE key='theme'`)
	execSQL(t, database, "DELETE FROM instruments WHERE symbol='AAPL'")
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openLedger(t, dir)
	var count, version int
	var multiplier, theme string
	if err := reopened.QueryRow(`SELECT count(*),max(CASE WHEN symbol='GC' THEN multiplier END) FROM instruments`).Scan(&count, &multiplier); err != nil || count != 9 || multiplier != "101" {
		t.Fatalf("reopening lost instrument edits: count %d, GC %s (%v)", count, multiplier, err)
	}
	if err := reopened.QueryRow("SELECT value_json FROM app_settings WHERE key='theme'").Scan(&theme); err != nil || theme != `"dark"` {
		t.Fatalf("theme %s (%v)", theme, err)
	}
	if err := reopened.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != db.SchemaVersion {
		t.Fatalf("schema version %d (%v)", version, err)
	}
}

func TestConnectionPoolWALAndForeignKeys(t *testing.T) {
	database := openLedger(t, t.TempDir())
	ctx := context.Background()
	for range 2 {
		conn, err := database.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := conn.Close(); err != nil {
				t.Error(err)
			}
		})
		for query, want := range map[string]string{"PRAGMA journal_mode": "wal", "PRAGMA foreign_keys": "1", "PRAGMA busy_timeout": "5000"} {
			var got string
			if err := conn.QueryRowContext(ctx, query).Scan(&got); err != nil || got != want {
				t.Fatalf("%s: %s (%v), want %s", query, got, err, want)
			}
		}
		if _, err := conn.ExecContext(ctx, "INSERT INTO trade_executions (id,trade_id,executed_at,action,qty,price) VALUES ('orphan','missing','2026-11-30T15:30:00Z','BUY','1','1')"); err == nil {
			t.Fatal("foreign key allowed orphan execution")
		}
	}
}

func TestImportBatchCascadePreservesManualTrades(t *testing.T) {
	database := openLedger(t, t.TempDir())
	execSQL(t, database, "INSERT INTO import_batches (id,domain,source_format,filename,row_count) VALUES ('csv','INTRADAY','CUSTOM','sample.csv',1)")
	for _, id := range []string{"imported", "manual"} {
		var batch any
		if id == "imported" {
			batch = "csv"
		}
		execSQL(t, database, `INSERT INTO trades (id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,import_batch_id)
    VALUES (?,'wb_default_live','GC','2026-11-30','2026-11-30T15:30:00Z',1,'LONG','100','1.25',?)`, id, batch)
		execSQL(t, database, "INSERT INTO trade_executions (id,trade_id,executed_at,action,qty,price) VALUES (?,?,'2026-11-30T15:30:00Z','BUY','1','1')", id, id)
	}
	execSQL(t, database, "DELETE FROM import_batches WHERE id='csv'")
	for _, query := range []string{"SELECT group_concat(id) FROM trades", "SELECT group_concat(id) FROM trade_executions"} {
		var id string
		if err := database.QueryRow(query).Scan(&id); err != nil || id != "manual" {
			t.Fatalf("%s: %s (%v)", query, id, err)
		}
	}
}

func TestOpenRejectsNewerSchema(t *testing.T) {
	dir := t.TempDir()
	database := openLedger(t, dir)
	execSQL(t, database, "PRAGMA user_version = 999")
	if newer, err := db.Open(dir); err == nil {
		newer.Close()
		t.Fatal("accepted schema from newer application")
	}
}
