package settings

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func TestBackupRestoreLoopback(t *testing.T) {
	t.Setenv("PORTFOLIO_AI_API_KEY", "")
	t.Setenv("PORTFOLIO_AI_BASE_URL", "")
	t.Setenv("PORTFOLIO_AI_MODEL", "")
	_, source, from := testLedger(t)
	picture := testPNG(t, 0x35)
	a := decode[c.Attachment](t, upload(t, from, "/attachments", "sample.png", picture, 201).Body.Bytes())
	secondPicture := testPNG(t, 0x66)
	second := decode[c.Attachment](t, upload(t, from, "/attachments", "review.png", secondPicture, 201).Body.Bytes())
	seedBackupFixture(t, source, a.ID)
	execSQL(t, source, `INSERT INTO trade_attachments(trade_id,attachment_id,category,caption,sort_order) VALUES ('tr_backup',?,'REVIEW','exit replay',1)`, second.ID)
	secret := "backup-fixture-" + "1234"
	exchange(t, from, "PUT", "/settings/ai", `{"base_url":"https://example.test/v1","model":"model","api_key":"`+secret+`"}`, 200)
	zipBytes := download(t, from)
	arc := unzip(t, zipBytes)
	name, err := attachments.ContentPath(a.SHA256, a.MimeType)
	if err != nil {
		t.Fatal(err)
	}
	secondName, err := attachments.ContentPath(second.SHA256, second.MimeType)
	if err != nil {
		t.Fatal(err)
	}
	if len(arc) != 4 || !bytes.Equal(arc[name], picture) || !bytes.Equal(arc[secondName], secondPicture) || bytes.Contains(arc[ledgerName], []byte(secret)) || bytes.Contains(arc[ledgerName], []byte("sealed_api_key")) {
		t.Fatal("invalid archive entries or credential leak")
	}
	dir, target, to := testLedger(t)
	stale := decode[c.Attachment](t, upload(t, to, "/attachments", "old.png", testPNG(t, 0xcc), 201).Body.Bytes())
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// A previously issued connection and WAL reader must remain usable across restore.
	conn, err := target.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN"); err != nil {
		t.Fatal(err)
	}
	defer conn.ExecContext(ctx, "ROLLBACK")
	var oldCount int
	if err := conn.QueryRowContext(ctx, "SELECT count(*) FROM trades").Scan(&oldCount); err != nil || oldCount != 0 {
		t.Fatalf("old snapshot: %d %v", oldCount, err)
	}
	got := decode[c.BackupRestoreResult](t, upload(t, to, "/settings/backup/restore", "copy.zip", zipBytes, 200).Body.Bytes())
	if !got.Restored || got.RestartRequired || got.Info.AttachmentCount != 2 || got.Info.SchemaVersion != db.SchemaVersion {
		t.Fatalf("restore: %+v", got)
	}
	if err := conn.QueryRowContext(ctx, "SELECT count(*) FROM trades").Scan(&oldCount); err != nil || oldCount != 0 {
		t.Fatalf("old reader lost its snapshot: %d %v", oldCount, err)
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		t.Fatal(err)
	}
	var id string
	if err := conn.QueryRowContext(ctx, "SELECT id FROM trades").Scan(&id); err != nil || id != "tr_backup" {
		t.Fatalf("open connection did not see restored data: %q %v", id, err)
	}
	for _, table := range ledgerTables {
		var n1, n2 int
		if err := source.QueryRow("SELECT count(*) FROM " + table).Scan(&n1); err != nil {
			t.Fatal(err)
		}
		if err := target.QueryRow("SELECT count(*) FROM " + table).Scan(&n2); err != nil {
			t.Fatal(err)
		}
		if n1 == 0 || n1 != n2 {
			t.Fatalf("table %s: source=%d restored=%d", table, n1, n2)
		}
	}
	for _, table := range []string{"trade_review_meta", "daily_review_meta", "ai_runs", "memory_entries", "trade_close_outcomes"} {
		if want, got := tableData(t, source, table), tableData(t, target, table); !bytes.Equal(want, got) {
			t.Fatalf("%s data changed across ZIP restore:\nsource=%s\nrestored=%s", table, want, got)
		}
	}
	if got := decode[c.AIConfig](t, exchange(t, to, "GET", "/settings/ai", "", 200)); got.Model != "model" || got.HasAPIKey {
		t.Fatalf("portable AI configuration: %+v", got)
	}
	exchange(t, to, "GET", strings.TrimPrefix(stale.URL, c.APIPrefix), "", 404)
	view := httptest.NewRecorder()
	to.ServeHTTP(view, httptest.NewRequest("GET", a.URL, nil))
	if view.Code != 200 || !bytes.Equal(picture, view.Body.Bytes()) {
		t.Fatalf("attachment restore: %d", view.Code)
	}
	var category, caption string
	var order int
	if err := target.QueryRow(`SELECT category, caption, sort_order FROM trade_attachments WHERE trade_id='tr_backup' AND attachment_id=?`, second.ID).Scan(&category, &caption, &order); err != nil || category != "REVIEW" || caption != "exit replay" || order != 1 {
		t.Fatalf("restored gallery metadata: %s %s %d (%v)", category, caption, order, err)
	}
	again := unzip(t, download(t, to))
	if len(again) != 4 || !bytes.Equal(again[name], picture) || !bytes.Equal(again[secondName], secondPicture) {
		t.Fatal("re-export leaked stale attachments")
	}

	// Ensure a failure after table replacement is staged rolls back SQLite.
	_, third, other := testLedger(t)
	otherPic := decode[c.Attachment](t, upload(t, other, "/attachments", "third.png", testPNG(t, 0x82), 201).Body.Bytes())
	seedBackupFixture(t, third, otherPic.ID)
	execSQL(t, third, "UPDATE trades SET net_pnl='999' WHERE id='tr_backup'")
	conflictedPath, err := attachments.ContentPath(otherPic.SHA256, otherPic.MimeType)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(conflictedPath)), []byte("bad existing blob"), 0600); err != nil {
		t.Fatal(err)
	}
	upload(t, to, "/settings/backup/restore", "fail.zip", download(t, other), 500)
	var pnl string
	if err := target.QueryRow("SELECT net_pnl FROM trades WHERE id='tr_backup'").Scan(&pnl); err != nil || pnl != "12" {
		t.Fatalf("failed restore replaced live trades: %q %v", pnl, err)
	}
	original := httptest.NewRecorder()
	to.ServeHTTP(original, httptest.NewRequest("GET", a.URL, nil))
	if original.Code != 200 {
		t.Fatal("original image lost on rollback")
	}
}

func TestBackupZIPAllowsFullAttachmentDirectory(t *testing.T) {
	file, err := os.Create(filepath.Join(t.TempDir(), "directory.zip"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	writer := zip.NewWriter(file)
	for _, name := range []string{ledgerName, manifestName} {
		if _, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store}); err != nil {
			t.Fatal(err)
		}
	}
	for i := range maxAttachments {
		name := fmt.Sprintf("attachments/%064x.jpeg", i)
		if _, err := writer.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store}); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	size, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := openBackupZIP(file, size)
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.File) != maxAttachments+2 {
		t.Fatalf("ZIP directory returned %d entries", len(archive.File))
	}
}

func TestLegacyBackupRestoreMatchesFreshSchema(t *testing.T) {
	for _, version := range []int{1, 2, 3} {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			assertLegacyBackupRestore(t, version)
		})
	}
}

func assertLegacyBackupRestore(t *testing.T, version int) {
	t.Helper()
	_, source, from := testLedger(t)
	pic := testPNG(t, 0x68)
	a := decode[c.Attachment](t, upload(t, from, "/attachments", "legacy.png", pic, 201).Body.Bytes())
	seedBackupFixture(t, source, a.ID)
	execSQL(t, source, `INSERT INTO trades (id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl)
		VALUES ('tr_no_chart','wb_default_live','GC','2026-06-01','2026-06-01T00:00:00Z',1,'LONG','100','3')`)
	files := unzip(t, download(t, from))
	// Removing complete extension tables also removes their indexes without
	// changing any byte of the legacy table definitions.
	downgrade := `DROP TABLE trade_close_outcomes;`
	if version < 3 {
		downgrade += `DROP TABLE memory_entries; DROP TABLE ai_runs; DROP TABLE daily_review_meta; DROP TABLE trade_review_meta;`
	}
	if version == 1 {
		downgrade += `DROP TABLE trade_attachments;`
	}
	alterSnapshot(t, files, downgrade+fmt.Sprintf("PRAGMA user_version = %d", version))
	info := decode[manifest](t, files[manifestName])
	info.SchemaVersion = version
	encoded, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	files[manifestName] = encoded
	rehashManifest(t, files)
	archive := rezip(t, files)

	_, fresh, to := testLedger(t)
	restored := decode[c.BackupRestoreResult](t, upload(t, to, "/settings/backup/restore", "v1.zip", archive, 200).Body.Bytes())
	if !restored.Restored || restored.Info.SchemaVersion != version {
		t.Fatalf("legacy restore response: %+v", restored)
	}
	assertLegacyGallery(t, fresh, a.ID)
	if version < 3 {
		var worked, didnt string
		if err := fresh.QueryRow(`SELECT worked_items_json,didnt_items_json FROM daily_review_meta WHERE workbook_id='wb_default_live' AND trading_day='2026-06-01'`).Scan(&worked, &didnt); err != nil || worked != `[{"title":"按计划入场","detail":""}]` || didnt != `[{"title":"追单","detail":""}]` {
			t.Fatalf("legacy review backfill: %s %s %v", worked, didnt, err)
		}
	}
	// Re-exporting a restored legacy archive must produce a valid v3 archive.
	_, _, roundtrip := testLedger(t)
	upload(t, roundtrip, "/settings/backup/restore", "v3.zip", download(t, to), 200)

	// First open follows the same migration; its sqlite_schema definitions
	// must pass the actual v3 snapshot validator.
	stage := t.TempDir()
	uploaded := filepath.Join(stage, "upload.zip")
	if err := os.WriteFile(uploaded, archive, 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(uploaded)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	info, names, err := extractBackup(t.Context(), file, stage)
	if err != nil {
		t.Fatal(err)
	}
	migrated, err := db.Open(stage)
	if err != nil {
		t.Fatal(err)
	}
	assertLegacyGallery(t, migrated, a.ID)
	if err := migrated.Close(); err != nil {
		t.Fatal(err)
	}
	info.SchemaVersion = db.SchemaVersion
	if _, err := validateSnapshot(t.Context(), fresh, filepath.Join(stage, ledgerName), info, names, stage); err != nil {
		t.Fatalf("upgraded ledger does not match fresh v3 schema: %v", err)
	}
}

func assertLegacyGallery(t *testing.T, database *sql.DB, id string) {
	t.Helper()
	var version, tradeCount, links, order int
	var link, cover, category, caption string
	if err := database.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != db.SchemaVersion {
		t.Fatalf("version %d: %v", version, err)
	}
	if err := database.QueryRow(`SELECT COUNT(*) FROM trades`).Scan(&tradeCount); err != nil || tradeCount != 2 {
		t.Fatalf("trade count %d: %v", tradeCount, err)
	}
	if err := database.QueryRow(`SELECT COUNT(*) FROM trade_attachments`).Scan(&links); err != nil || links != 1 {
		t.Fatalf("link count %d: %v", links, err)
	}
	if err := database.QueryRow(`SELECT a.attachment_id,t.screenshot_attachment_id,a.category,a.caption,a.sort_order FROM trade_attachments a
		JOIN trades t ON t.id=a.trade_id WHERE t.id='tr_backup'`).Scan(&link, &cover, &category, &caption, &order); err != nil || link != id || cover != id || category != "ENTRY" || caption != "" || order != 0 {
		t.Fatalf("legacy gallery: %q %q %q %q %d (%v)", link, cover, category, caption, order, err)
	}
}

func TestRestoreRejectsInvalidArchives(t *testing.T) {
	dir, database, mux := testLedger(t)
	a := decode[c.Attachment](t, upload(t, mux, "/attachments", "sample.png", testPNG(t, 12), 201).Body.Bytes())
	original := unzip(t, download(t, mux))
	imageName, err := attachments.ContentPath(a.SHA256, a.MimeType)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name   string
		mutate func(map[string][]byte)
	}{
		{"traversal", func(files map[string][]byte) { files["../evil"] = []byte("bad") }},
		{"windows_traversal", func(files map[string][]byte) { files[`attachments..evil`] = []byte("bad") }},
		{"absolute", func(files map[string][]byte) { files["/tmp/sneaky"] = []byte("bad") }},
		{"extra", func(files map[string][]byte) { files["unexpected.txt"] = []byte("bad") }},
		{"manifest_too_large", func(files map[string][]byte) { files[manifestName] = make([]byte, maxManifestBytes+1) }},
		{"missing_image", func(files map[string][]byte) { delete(files, imageName) }},
		{"wrong_image_checksum", func(files map[string][]byte) { files[imageName] = testPNG(t, 55) }},
		{"wrong_ledger_checksum", func(files map[string][]byte) { files[ledgerName] = []byte("invalid") }},
		{"corrupt_ledger", func(files map[string][]byte) { files[ledgerName] = []byte("invalid"); rehashManifest(t, files) }},
		{"missing_tables", func(files map[string][]byte) { alterSnapshot(t, files, "DROP TABLE trades"); rehashManifest(t, files) }},
		{"unexpected_index", func(files map[string][]byte) {
			alterSnapshot(t, files, "CREATE INDEX extra ON trades(net_pnl)")
			rehashManifest(t, files)
		}},
		{"broken_fk", func(files map[string][]byte) {
			alterSnapshot(t, files, "INSERT INTO stock_quotes(symbol,quote_date,close_price,source) VALUES ('MISSING','2026-05-05','100','MANUAL')")
			rehashManifest(t, files)
		}},
		{"invalid_playbook", func(files map[string][]byte) {
			alterSnapshot(t, files, `INSERT OR REPLACE INTO app_settings(key,value_json) VALUES ('trading_playbook','{"mode":"BROKEN"}')`)
			rehashManifest(t, files)
		}},
		{"invalid_stock_prefs", func(files map[string][]byte) {
			alterSnapshot(t, files, `INSERT OR REPLACE INTO app_settings(key,value_json) VALUES ('stock_prefs','{"benchmark":"BAD"}')`)
			rehashManifest(t, files)
		}},
		{"v2_missing_index", func(files map[string][]byte) {
			alterSnapshot(t, files, `DROP TABLE trade_close_outcomes; DROP TABLE memory_entries; DROP TABLE ai_runs; DROP TABLE daily_review_meta; DROP TABLE trade_review_meta; DROP INDEX trade_attachments_order; PRAGMA user_version = 2`)
			info := decode[manifest](t, files[manifestName])
			info.SchemaVersion = 2
			var err error
			files[manifestName], err = json.Marshal(info)
			if err != nil {
				t.Fatal(err)
			}
			rehashManifest(t, files)
		}},
		{"v2_with_v3_schema", func(files map[string][]byte) {
			alterSnapshot(t, files, "PRAGMA user_version = 2")
			info := decode[manifest](t, files[manifestName])
			info.SchemaVersion = 2
			var err error
			files[manifestName], err = json.Marshal(info)
			if err != nil {
				t.Fatal(err)
			}
			rehashManifest(t, files)
		}},
		{"v1_with_v3_schema", func(files map[string][]byte) {
			alterSnapshot(t, files, "PRAGMA user_version = 1")
			var info manifest
			if err := json.Unmarshal(files[manifestName], &info); err != nil {
				t.Fatal(err)
			}
			info.SchemaVersion = 1
			var err error
			files[manifestName], err = json.Marshal(info)
			if err != nil {
				t.Fatal(err)
			}
			rehashManifest(t, files)
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			files := make(map[string][]byte, len(original))
			for name, data := range original {
				files[name] = bytes.Clone(data)
			}
			tt.mutate(files)
			got := upload(t, mux, "/settings/backup/restore", "invalid.zip", rezip(t, files), 400)
			if e := decode[c.ErrorResponse](t, got.Body.Bytes()); e.Error.Code != c.CodeInvalidRequest {
				t.Fatalf("bad error: %+v", e)
			}
			var n int
			if err := database.QueryRow("SELECT count(*) FROM attachments").Scan(&n); err != nil || n != 1 {
				t.Fatalf("invalid restore changed data: %d %v", n, err)
			}
		})
	}
	if _, err := os.Stat(filepath.Join(dir, "evil")); !os.IsNotExist(err) {
		t.Fatalf("unsafe restore wrote a file: %v", err)
	}
}

func seedBackupFixture(t *testing.T, database *sql.DB, id string) {
	t.Helper()
	execSQL(t, database, `INSERT INTO import_batches (id,domain,source_format,filename,row_count) VALUES ('batch','INTRADAY','CSV','mock.csv',1)`)
	execSQL(t, database, `INSERT INTO trades (id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,screenshot_attachment_id,import_batch_id) VALUES ('tr_backup','wb_default_live','GC','2026-06-01','2026-06-01T00:00:00Z',1,'LONG','100','12',?,'batch')`, id)
	execSQL(t, database, `INSERT INTO trade_attachments(trade_id,attachment_id,category,sort_order) VALUES ('tr_backup',?,'ENTRY',0)`, id)
	execSQL(t, database, `INSERT INTO trade_executions(id,trade_id,executed_at,action,qty,price) VALUES ('ex_backup','tr_backup','2026-06-01T00:00:00Z','BUY','1','100')`)
	execSQL(t, database, `INSERT INTO daily_reviews(trading_day,workbook_id,my_chart_attachment_id,what_worked_json,what_didnt_json) VALUES ('2026-06-01','wb_default_live',?,'["按计划入场"]','["追单"]')`, id)
	execSQL(t, database, `INSERT INTO trade_review_meta(trade_id,revision,lesson_summary_md,signal_bar_quality,entry_order_type,open_type,ref_aligned) VALUES ('tr_backup',4,'等待回测','STRONG','STOP','TREND',1)`)
	execSQL(t, database, `INSERT INTO trade_close_outcomes(trade_id,close_outcome) VALUES ('tr_backup','BREAKEVEN')`)
	execSQL(t, database, `INSERT INTO daily_review_meta(workbook_id,trading_day,revision,worked_items_json,didnt_items_json,reflection_prompts_json,ai_provenance_json) VALUES ('wb_default_live','2026-06-01',7,'[{"title":"按计划入场","detail":"完整细节","trade_id":"tr_backup"}]','[{"title":"追单","detail":"错过回测"}]','[{"question":"为什么追单？","evidence":"第二次入场","trade_id":"tr_backup"}]','{"overview":{"origin":"AI","run_id":"run_backup","content_hash":"abc","accepted":false}}')`)
	execSQL(t, database, `INSERT INTO ai_runs(id,scope,workbook_id,trading_day,trade_id,model,evidence_hash,zen_redacted,output_json) VALUES ('run_backup','KEY_TRADES','wb_default_live','2026-06-01','tr_backup','model','hash',1,'{"lessons":[{"title":"不要追单","action":"等待"}]}')`)
	execSQL(t, database, `INSERT INTO memory_entries(id,kind,workbook_id,topic_key,source_type,source_id,source_revision,trading_day,symbol,title,content_md,tags_json,cjk_tokens,embedding_model,embedding_dims,embedding_blob,content_sha256) VALUES ('mem_backup','EPISODE','wb_default_live','discipline','trade','tr_backup',4,'2026-06-01','GC','中文复盘','不要追单，等待回测','["回测","耐心"]','追单 回测','embed',2,x'0000803f00000000','abc')`)
	execSQL(t, database, `INSERT INTO pattern_cards(id,title,attachment_id) VALUES ('pc_backup','Test card',?)`, id)
	execSQL(t, database, `INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,net_amount) VALUES ('sa_backup','acc_us_main','AAPL','BUY','2026-06-01T00:00:00Z','-100')`)
	execSQL(t, database, `INSERT INTO stock_quotes(symbol,quote_date,close_price,source) VALUES ('AAPL','2026-06-01','100','MANUAL')`)
	execSQL(t, database, `INSERT INTO stock_position_plans(account_id,symbol,stop_price) VALUES ('acc_us_main','AAPL','99')`)
}

func tableData(t *testing.T, database *sql.DB, table string) []byte {
	t.Helper()
	rows, err := database.Query("SELECT * FROM " + table + " ORDER BY 1,2")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		t.Fatal(err)
	}
	var result [][]any
	for rows.Next() {
		values := make([]any, len(columns))
		targets := make([]any, len(columns))
		for i := range values {
			targets[i] = &values[i]
		}
		if err := rows.Scan(targets...); err != nil {
			t.Fatal(err)
		}
		result = append(result, values)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestPortableBackupScrubsNestedSecretsOnExportAndRestore(t *testing.T) {
	_, source, from := testLedger(t)
	config := `{"base_url":"https://example.test/v1","model":"model","max_tokens":8192,"api_key":"fixture-plain-main","sealed_api_key":"fixture-sealed-main","jev":{"enabled":true,"api_key":"fixture-plain-jev","sealed_credential":"fixture-sealed-jev","model":"jev"},"embedding":{"sealed_api_key":"fixture-sealed-embedding","dims":9007199254740993},"search":{"allow_domains":["sec.gov"],"providers":[{"API_KEY":"fixture-plain-search","deep":{"other_sealed_key":"fixture-sealed-search","keep":"yes"}}]}}`
	execSQL(t, source, `INSERT OR REPLACE INTO app_settings(key,value_json) VALUES ('ai_config',?)`, config)
	files := unzip(t, download(t, from))
	for _, marker := range []string{"fixture-plain-", "fixture-sealed-", "sealed_api_key"} {
		if bytes.Contains(files[ledgerName], []byte(marker)) {
			t.Fatalf("export leaked %s in SQLite bytes", marker)
		}
	}
	var live string
	if err := source.QueryRow(`SELECT value_json FROM app_settings WHERE key='ai_config'`).Scan(&live); err != nil || live != config {
		t.Fatalf("export changed live config: %s %v", live, err)
	}
	// An archive made by another/older client may still contain nested secrets.
	alterSnapshot(t, files, `UPDATE app_settings SET value_json='`+config+`' WHERE key='ai_config'`)
	rehashManifest(t, files)
	_, target, to := testLedger(t)
	upload(t, to, "/settings/backup/restore", "credentials.zip", rezip(t, files), 200)
	var restored string
	if err := target.QueryRow(`SELECT value_json FROM app_settings WHERE key='ai_config'`).Scan(&restored); err != nil {
		t.Fatal(err)
	}
	for _, marker := range []string{"api_key", "API_KEY", "sealed_", "fixture-"} {
		if strings.Contains(restored, marker) {
			t.Fatalf("restore leaked %s", marker)
		}
	}
	var endpoint, domain, keep, dimensions string
	if err := target.QueryRow(`SELECT json_extract(value_json,'$.jev.model'), json_extract(value_json,'$.search.allow_domains[0]'), json_extract(value_json,'$.search.providers[0].deep.keep'), CAST(json_extract(value_json,'$.embedding.dims') AS TEXT) FROM app_settings WHERE key='ai_config'`).Scan(&endpoint, &domain, &keep, &dimensions); err != nil || endpoint != "jev" || domain != "sec.gov" || keep != "yes" || dimensions != "9007199254740993" {
		t.Fatalf("nonsecret configuration lost: %s %s %s %s %v", endpoint, domain, keep, dimensions, err)
	}
	for _, data := range unzip(t, download(t, to)) {
		if bytes.Contains(data, []byte("fixture-")) {
			t.Fatal("re-export leaked restored credentials")
		}
	}
}

func TestUpdateConfigBackupIsolationAndRestoreConsent(t *testing.T) {
	dir, source, from := testLedger(t)
	config := `{"repo_url":"https://github.com/KonglingDaDa/Portfolio","check_interval_hours":6,"auto_download":true,"auto_apply_idle":true}`
	execSQL(t, source, `INSERT INTO app_settings(key,value_json) VALUES('update_config',?)`, config)
	secret := "private-update-token-fixture"
	if err := os.WriteFile(filepath.Join(dir, ".update-token"), []byte(secret), 0600); err != nil {
		t.Fatal(err)
	}
	files := unzip(t, download(t, from))
	for name, data := range files {
		if strings.Contains(name, "token") || bytes.Contains(data, []byte(secret)) {
			t.Fatal("backup leaked update token")
		}
	}
	targetDir, target, to := testLedger(t)
	if err := os.WriteFile(filepath.Join(targetDir, ".update-token"), []byte("keep-local-token"), 0600); err != nil {
		t.Fatal(err)
	}
	upload(t, to, "/settings/backup/restore", "update.zip", rezip(t, files), 200)
	var automatic bool
	var hours int
	if err := target.QueryRow(`SELECT json_extract(value_json,'$.auto_apply_idle'),json_extract(value_json,'$.check_interval_hours') FROM app_settings WHERE key='update_config'`).Scan(&automatic, &hours); err != nil || automatic || hours != 6 {
		t.Fatal("restore granted restart permission", automatic, hours, err)
	}
	local, err := os.ReadFile(filepath.Join(targetDir, ".update-token"))
	if err != nil || string(local) != "keep-local-token" {
		t.Fatal("restore touched local credential", err)
	}
	for _, bad := range []string{
		`{"repo_url":"http://127.0.0.1:1234","check_interval_hours":3}`,
		`{"repo_url":"https://github.com/a/b","check_interval_hours":2}`,
		`{"repo_url":"https://github.com/a/b","check_interval_hours":3,"token":"hidden"}`,
	} {
		alterSnapshot(t, files, `UPDATE app_settings SET value_json='`+bad+`' WHERE key='update_config'`)
		rehashManifest(t, files)
		upload(t, to, "/settings/backup/restore", "bad-update.zip", rezip(t, files), 400)
	}
}

func testPNG(t *testing.T, r uint8) []byte {
	t.Helper()
	var out bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: r, A: 0xff})
	if err := png.Encode(&out, img); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
func download(t *testing.T, mux *http.ServeMux) []byte {
	t.Helper()
	got := httptest.NewRecorder()
	mux.ServeHTTP(got, httptest.NewRequest("GET", c.APIPrefix+"/settings/backup", nil))
	if got.Code != 200 || got.Header().Get("Content-Type") != "application/zip" {
		t.Fatalf("export: %d %s", got.Code, got.Body)
	}
	return got.Body.Bytes()
}
func unzip(t *testing.T, raw []byte) map[string][]byte {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	out := map[string][]byte{}
	for _, f := range archive.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		if err := r.Close(); err != nil {
			t.Fatal(err)
		}
		out[f.Name] = data
	}
	return out
}
func rezip(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	for name, data := range files {
		w, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
func rehashManifest(t *testing.T, files map[string][]byte) {
	t.Helper()
	m := decode[manifest](t, files[manifestName])
	sum := sha256.Sum256(files[ledgerName])
	m.LedgerSHA256 = hex.EncodeToString(sum[:])
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	files[manifestName] = raw
}
func alterSnapshot(t *testing.T, files map[string][]byte, mutation string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), ledgerName)
	if err := os.WriteFile(path, files[ledgerName], 0600); err != nil {
		t.Fatal(err)
	}
	snapshot, err := sql.Open("sqlite", sqliteFileURI(path, "rw"))
	if err != nil {
		t.Fatal(err)
	}
	execSQL(t, snapshot, mutation)
	if err := snapshot.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	files[ledgerName] = raw
}
