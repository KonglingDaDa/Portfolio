package db_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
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
	tables := []string{"instruments", "app_settings", "workbooks", "trades", "trade_executions", "trade_attachments", "daily_reviews", "pattern_cards", "attachments", "import_batches", "stock_accounts", "stock_activities", "stock_quotes", "stock_position_plans", "trade_review_meta", "daily_review_meta", "ai_runs", "memory_entries", "trade_close_outcomes"}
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

func TestV3MigrationPreservesLegacyDataAndExactSchema(t *testing.T) {
	fresh := openLedger(t, t.TempDir())
	wantSchema := schemaObjects(t, fresh)
	for _, version := range []int{1, 2, 3, 4} {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			dir := t.TempDir()
			legacy := openLedger(t, dir)
			execSQL(t, legacy, `INSERT INTO daily_reviews (workbook_id,trading_day,what_worked_json,what_didnt_json,updated_at)
				VALUES ('wb_default_live','2026-06-01','["耐心等待","按计划入场"]','["追单"]','2026-06-01T20:00:00Z'),
				('wb_default_live','2026-06-02','[]','[]','2026-06-02T20:00:00Z')`)
			execSQL(t, legacy, `UPDATE instruments SET multiplier='101' WHERE symbol='GC'`)
			execSQL(t, legacy, `DELETE FROM instruments WHERE symbol='AAPL'`)
			if version < 4 {
				execSQL(t, legacy, `DROP TABLE trade_close_outcomes`)
			}
			if version < 3 {
				execSQL(t, legacy, `DROP TABLE memory_entries; DROP TABLE ai_runs; DROP TABLE daily_review_meta; DROP TABLE trade_review_meta`)
			}
			if version == 1 {
				execSQL(t, legacy, `DROP TABLE trade_attachments`)
			}
			execSQL(t, legacy, fmt.Sprintf("PRAGMA user_version = %d", version))
			before := schemaObjects(t, legacy)
			if err := legacy.Close(); err != nil {
				t.Fatal(err)
			}
			migrated := openLedger(t, dir)
			after := schemaObjects(t, migrated)
			if !maps.Equal(wantSchema, after) {
				t.Fatal("migrated DDL differs byte-for-byte from a fresh v3 database")
			}
			for key, ddl := range before {
				if after[key] != ddl {
					t.Fatalf("legacy DDL changed: %s", key)
				}
			}
			var gotVersion, deleted int
			var multiplier, oldTitles string
			if err := migrated.QueryRow("PRAGMA user_version").Scan(&gotVersion); err != nil || gotVersion != db.SchemaVersion {
				t.Fatalf("version=%d err=%v", gotVersion, err)
			}
			if err := migrated.QueryRow("SELECT multiplier FROM instruments WHERE symbol='GC'").Scan(&multiplier); err != nil || multiplier != "101" {
				t.Fatalf("seed reset: %s %v", multiplier, err)
			}
			if err := migrated.QueryRow("SELECT count(*) FROM instruments WHERE symbol='AAPL'").Scan(&deleted); err != nil || deleted != 0 {
				t.Fatalf("deleted seed restored: %d %v", deleted, err)
			}
			if err := migrated.QueryRow("SELECT what_worked_json FROM daily_reviews WHERE trading_day='2026-06-01'").Scan(&oldTitles); err != nil || oldTitles != `["耐心等待","按计划入场"]` {
				t.Fatalf("legacy review changed: %s %v", oldTitles, err)
			}
			if version < 3 {
				var worked, didnt, updated string
				var revision int
				if err := migrated.QueryRow(`SELECT worked_items_json,didnt_items_json,revision,updated_at FROM daily_review_meta WHERE trading_day='2026-06-01'`).Scan(&worked, &didnt, &revision, &updated); err != nil {
					t.Fatal(err)
				}
				if worked != `[{"title":"耐心等待","detail":""},{"title":"按计划入场","detail":""}]` || didnt != `[{"title":"追单","detail":""}]` || revision != 1 || updated != "2026-06-01T20:00:00Z" {
					t.Fatalf("backfill: %s %s %d %s", worked, didnt, revision, updated)
				}
				execSQL(t, migrated, `UPDATE daily_review_meta SET revision=5,worked_items_json='[{"title":"edited","detail":"retained"}]'`)
				if err := db.Migrate(t.Context(), migrated); err != nil {
					t.Fatal(err)
				}
				if err := migrated.QueryRow(`SELECT revision FROM daily_review_meta`).Scan(&revision); err != nil || revision != 5 {
					t.Fatalf("migration not idempotent: %d %v", revision, err)
				}
			}
		})
	}
}

func schemaObjects(t *testing.T, database *sql.DB) map[string]string {
	t.Helper()
	rows, err := database.Query(`SELECT type || ':' || name, coalesce(sql,'') FROM sqlite_schema`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var name, ddl string
		if err := rows.Scan(&name, &ddl); err != nil {
			t.Fatal(err)
		}
		out[name] = ddl
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestV3ConstraintsAndCascades(t *testing.T) {
	database := openLedger(t, t.TempDir())
	execSQL(t, database, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl) VALUES ('tr','wb_default_live','GC','2026-06-01','2026-06-01T14:00:00Z',1,'LONG','100','12')`)
	for _, table := range []string{"trade_review_meta", "daily_review_meta", "ai_runs", "memory_entries", "trade_close_outcomes"} {
		var strict int
		if err := database.QueryRow(`SELECT strict FROM pragma_table_list WHERE name=?`, table).Scan(&strict); err != nil || strict != 1 {
			t.Fatalf("%s strict=%d %v", table, strict, err)
		}
	}
	for _, query := range []string{
		`INSERT INTO trade_review_meta(trade_id,revision) VALUES ('tr',0)`,
		`INSERT INTO trade_review_meta(trade_id,ref_aligned) VALUES ('tr',2)`,
		`INSERT INTO trade_review_meta(trade_id) VALUES ('missing')`,
		`INSERT INTO daily_review_meta(workbook_id,trading_day,worked_items_json) VALUES ('wb_default_live','2026-06-01','{}')`,
		`INSERT INTO daily_review_meta(workbook_id,trading_day,ai_provenance_json) VALUES ('wb_default_live','2026-06-01','[]')`,
		`INSERT INTO daily_review_meta(workbook_id,trading_day,reflection_prompts_json) VALUES ('wb_default_live','2026-06-01','bad')`,
		`INSERT INTO ai_runs(id,scope,model,output_json) VALUES ('bad','ALL','model','invalid')`,
		`INSERT INTO ai_runs(id,scope,model,output_json,zen_redacted) VALUES ('bad','ALL','model','{}',2)`,
		`INSERT INTO memory_entries(id,kind,title,content_md) VALUES ('bad','UNKNOWN','title','content')`,
		`INSERT INTO memory_entries(id,kind,title,content_md,embedding_dims) VALUES ('bad','BOOK_NOTE','title','content',-1)`,
		`INSERT INTO memory_entries(id,kind,title,content_md,tags_json) VALUES ('bad','BOOK_NOTE','title','content','{}')`,
		`INSERT INTO trade_close_outcomes(trade_id,close_outcome) VALUES ('tr','INVALID')`,
		`INSERT INTO trade_close_outcomes(trade_id,close_outcome) VALUES ('missing','TAKE_PROFIT')`,
	} {
		if _, err := database.Exec(query); err == nil {
			t.Fatalf("invalid v3 row accepted: %s", query)
		}
	}
	execSQL(t, database, `INSERT INTO trade_review_meta(trade_id) VALUES ('tr')`)
	execSQL(t, database, `INSERT INTO trade_close_outcomes(trade_id,close_outcome) VALUES ('tr','BREAKEVEN')`)
	execSQL(t, database, `INSERT INTO ai_runs(id,scope,trade_id,model,output_json) VALUES ('run','KEY_TRADES','tr','model','{}')`)
	execSQL(t, database, `DELETE FROM trades WHERE id='tr'`)
	for _, table := range []string{"trade_review_meta", "trade_close_outcomes", "ai_runs"} {
		var count int
		if err := database.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s cascade: %d %v", table, count, err)
		}
	}
	execSQL(t, database, `INSERT INTO workbooks(id,name,kind) VALUES ('scratch','scratch','SIM')`)
	execSQL(t, database, `INSERT INTO memory_entries(id,kind,workbook_id,title,content_md) VALUES ('memory','EPISODE','scratch','title','content')`)
	execSQL(t, database, `DELETE FROM workbooks WHERE id='scratch'`)
	var count int
	if err := database.QueryRow(`SELECT count(*) FROM memory_entries`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("memory cascade: %d %v", count, err)
	}
}

func TestV3MigrationFailureRollsBackWholeUpgrade(t *testing.T) {
	for _, version := range []int{1, 2} {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			database := openLedger(t, t.TempDir())
			execSQL(t, database, `DROP TABLE trade_close_outcomes; DROP TABLE memory_entries; DROP TABLE ai_runs; DROP TABLE daily_review_meta; DROP TABLE trade_review_meta`)
			if version == 1 {
				execSQL(t, database, `DROP TABLE trade_attachments`)
			}
			// A conflicting object forces failure after some v3 DDL (and the v2
			// migration when starting at v1) has already run in the transaction.
			execSQL(t, database, `CREATE TABLE ai_runs_lookup (id TEXT) STRICT`)
			execSQL(t, database, fmt.Sprintf("PRAGMA user_version = %d", version))
			before := schemaObjects(t, database)
			if err := db.Migrate(t.Context(), database); err == nil {
				t.Fatal("expected migration failure for conflicting schema object")
			}
			var actual int
			if err := database.QueryRow("PRAGMA user_version").Scan(&actual); err != nil || actual != version {
				t.Fatalf("failed migration changed version: %d %v", actual, err)
			}
			if !maps.Equal(before, schemaObjects(t, database)) {
				t.Fatal("failed migration left partial DDL behind")
			}
		})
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
