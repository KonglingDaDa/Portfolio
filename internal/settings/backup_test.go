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
	_, source, from := testLedger(t)
	pic := testPNG(t, 0x68)
	a := decode[c.Attachment](t, upload(t, from, "/attachments", "legacy.png", pic, 201).Body.Bytes())
	seedBackupFixture(t, source, a.ID)
	execSQL(t, source, `INSERT INTO trades (id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl)
		VALUES ('tr_no_chart','wb_default_live','GC','2026-06-01','2026-06-01T00:00:00Z',1,'LONG','100','3')`)
	files := unzip(t, download(t, from))
	// All other objects retain their original v1 SQL. DROP removes the join
	// table and its indexes from the fresh snapshot, yielding the v1 schema.
	alterSnapshot(t, files, `DROP TABLE trade_attachments; PRAGMA user_version = 1`)
	info := decode[manifest](t, files[manifestName])
	info.SchemaVersion = 1
	encoded, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	files[manifestName] = encoded
	rehashManifest(t, files)
	archive := rezip(t, files)

	_, fresh, to := testLedger(t)
	restored := decode[c.BackupRestoreResult](t, upload(t, to, "/settings/backup/restore", "v1.zip", archive, 200).Body.Bytes())
	if !restored.Restored || restored.Info.SchemaVersion != 1 {
		t.Fatalf("legacy restore response: %+v", restored)
	}
	assertLegacyGallery(t, fresh, a.ID)

	// First open of a v1 ledger follows the same migration; the resulting
	// sqlite_schema definitions must pass the actual v2 snapshot validator.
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
		t.Fatalf("upgraded ledger does not match fresh v2 schema: %v", err)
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
		{"invalid_stock_prefs", func(files map[string][]byte) {
			alterSnapshot(t, files, `INSERT OR REPLACE INTO app_settings(key,value_json) VALUES ('stock_prefs','{"benchmark":"BAD"}')`)
			rehashManifest(t, files)
		}},
		{"legacy_with_v2_schema", func(files map[string][]byte) {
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
	execSQL(t, database, `INSERT INTO daily_reviews(trading_day,workbook_id,my_chart_attachment_id) VALUES ('2026-06-01','wb_default_live',?)`, id)
	execSQL(t, database, `INSERT INTO pattern_cards(id,title,attachment_id) VALUES ('pc_backup','Test card',?)`, id)
	execSQL(t, database, `INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,net_amount) VALUES ('sa_backup','acc_us_main','AAPL','BUY','2026-06-01T00:00:00Z','-100')`)
	execSQL(t, database, `INSERT INTO stock_quotes(symbol,quote_date,close_price,source) VALUES ('AAPL','2026-06-01','100','MANUAL')`)
	execSQL(t, database, `INSERT INTO stock_position_plans(account_id,symbol,stop_price) VALUES ('acc_us_main','AAPL','99')`)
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
