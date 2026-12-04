package settings

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/updater"
)

// Parents first when inserting; children first when deleting. Check the live
// schema against this list so adding a table cannot silently make backups lossy.
var ledgerTables = []string{
	"instruments", "app_settings", "workbooks", "attachments", "import_batches",
	"stock_accounts", "trades", "trade_executions", "trade_attachments", "daily_reviews", "pattern_cards",
	"stock_activities", "stock_quotes", "stock_position_plans",
	"trade_review_meta", "daily_review_meta", "ai_runs", "memory_entries",
	"trade_close_outcomes",
}

func restoreBackup(w http.ResponseWriter, r *http.Request, database *sql.DB, stateDir string) {
	stage, err := os.MkdirTemp(stateDir, ".restore-*")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer removeStage(r.Context(), stage)
	file, err := os.Create(filepath.Join(stage, "upload.zip"))
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer file.Close()
	if _, err := attachments.ReceiveFile(w, r, file, maxBackupBytes); err != nil {
		attachments.WriteUploadError(w, r, err)
		return
	}
	ctx := r.Context()
	info, names, err := extractBackup(ctx, file, stage)
	if err != nil {
		var bad *invalidSnapshot
		if errors.As(err, &bad) {
			invalid(w, "Invalid backup ZIP: "+bad.Error())
		} else {
			c.InternalError(w, r, err)
		}
		return
	}
	ledger := filepath.Join(stage, ledgerName)
	files, err := prepareRestore(ctx, database, ledger, info, names, stage)
	if err != nil {
		var bad *invalidSnapshot
		if errors.As(err, &bad) {
			invalid(w, "Invalid backup ledger: "+bad.Error())
			return
		}
		c.InternalError(w, r, err)
		return
	}
	if err := applyBackup(ctx, database, ledger, stage, stateDir, files); err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, c.BackupRestoreResult{Restored: true, Info: info.BackupInfo})
}

func extractBackup(ctx context.Context, file *os.File, stage string) (manifest, map[string]bool, error) {
	var info manifest
	size, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		return info, nil, err
	}
	archive, err := openBackupZIP(file, size)
	if err != nil {
		return info, nil, err
	}
	if err := os.Mkdir(filepath.Join(stage, attachments.Directory), 0700); err != nil {
		return info, nil, err
	}
	names := make(map[string]bool, len(archive.File))
	var total uint64
	for _, entry := range archive.File {
		if names[entry.Name] {
			return info, nil, badSnapshot("duplicate entry name")
		}
		names[entry.Name] = true
		if entry.Name == attachments.Directory+"/" && entry.Mode().IsDir() && entry.UncompressedSize64 == 0 {
			continue
		}
		limit := entryLimit(entry.Name)
		if limit == 0 || !entry.Mode().IsRegular() {
			return info, nil, badSnapshot("unexpected or unsafe ZIP entry")
		}
		if entry.UncompressedSize64 > uint64(limit) || entry.UncompressedSize64 > maxExtractBytes-total {
			return info, nil, badSnapshot("uncompressed size limit exceeded")
		}
		if err := extractEntry(ctx, entry, filepath.Join(stage, filepath.FromSlash(entry.Name))); err != nil {
			return info, nil, err
		}
		total += entry.UncompressedSize64
	}
	delete(names, attachments.Directory+"/")
	if !names[ledgerName] || !names[manifestName] {
		return info, nil, badSnapshot("expected ledger.db and manifest.json")
	}
	delete(names, ledgerName)
	delete(names, manifestName)
	data, err := os.ReadFile(filepath.Join(stage, manifestName))
	if err != nil {
		return info, nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(&info) != nil || !errors.Is(dec.Decode(new(any)), io.EOF) || (info.SchemaVersion < 1 || info.SchemaVersion > db.SchemaVersion) || info.AttachmentCount != len(names) || info.CreatedAt.IsZero() {
		return info, nil, badSnapshot("invalid manifest or unsupported schema version")
	}
	digest, _, err := fileHash(ctx, filepath.Join(stage, ledgerName))
	if err != nil {
		return info, nil, err
	}
	if digest != info.LedgerSHA256 {
		return info, nil, badSnapshot("ledger checksum mismatch")
	}
	return info, names, nil
}

// Bound the central directory before archive/zip allocates one File per entry.
// All allowed backups fit classic single-disk ZIP; ZIP64 and split archives are
// not needed at these size limits.
func openBackupZIP(file *os.File, size int64) (*zip.Reader, error) {
	const endLen = 22
	tail := make([]byte, min(size, endLen+65535))
	if _, err := file.ReadAt(tail, size-int64(len(tail))); err != nil {
		return nil, err
	}
	for i := len(tail) - endLen; i >= 0; i-- {
		record := tail[i:]
		if !bytes.HasPrefix(record, []byte("PK\x05\x06")) {
			continue
		}
		if int(binary.LittleEndian.Uint16(record[20:])) != len(record)-endLen {
			return nil, badSnapshot("invalid ZIP directory comment")
		}
		count := int(binary.LittleEndian.Uint16(record[10:]))
		dirSize := int64(binary.LittleEndian.Uint32(record[12:]))
		dirStart := int64(binary.LittleEndian.Uint32(record[16:]))
		if binary.LittleEndian.Uint32(record[4:]) != 0 || int(binary.LittleEndian.Uint16(record[8:])) != count ||
			count < 2 || count > maxAttachments+3 || dirSize > maxZIPDirectoryBytes || dirStart+dirSize != size-int64(len(record)) {
			return nil, badSnapshot("ZIP directory exceeds limits or uses an unsupported format")
		}
		// Go also probes for ZIP64 when the classic directory size is 65535.
		if dirSize == 65535 {
			var loc [4]byte
			if _, err := file.ReadAt(loc[:], dirStart+dirSize-20); err != nil {
				return nil, err
			}
			if string(loc[:]) == "PK\x06\x07" {
				return nil, badSnapshot("ZIP64 is not supported by the backup format")
			}
		}
		archive, err := zip.NewReader(file, size)
		if err != nil || len(archive.File) != count {
			return nil, badSnapshot("invalid ZIP directory")
		}
		return archive, nil
	}
	return nil, badSnapshot("missing ZIP directory")
}

func entryLimit(name string) int64 {
	switch name {
	case ledgerName:
		return maxLedgerBytes
	case manifestName:
		return maxManifestBytes
	}
	for _, mime := range []string{"image/png", "image/jpeg", "image/webp"} {
		base := strings.TrimPrefix(name, attachments.Directory+"/")
		if len(base) != 68 && len(base) != 69 {
			continue
		}
		expected, err := attachments.ContentPath(base[:64], mime)
		if err == nil && expected == name {
			return attachments.MaxImageBytes
		}
	}
	return 0
}

func extractEntry(ctx context.Context, entry *zip.File, name string) error {
	src, err := entry.Open()
	if err != nil {
		return badSnapshot("invalid ZIP entry")
	}
	defer src.Close()
	dst, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	n, err := io.Copy(dst, io.LimitReader(contextReader{ctx, src}, int64(entry.UncompressedSize64)+1))
	var fsErr *os.PathError
	if !errors.As(err, &fsErr) && ctx.Err() == nil && (err != nil || uint64(n) != entry.UncompressedSize64) {
		err = badSnapshot("ZIP entry is corrupt or has an invalid size")
	}
	if err == nil && strings.HasPrefix(entry.Name, attachments.Directory+"/") {
		err = dst.Sync()
	}
	return errors.Join(err, dst.Close())
}

type invalidSnapshot struct{ reason string }

func (e *invalidSnapshot) Error() string { return e.reason }
func badSnapshot(reason string) error    { return &invalidSnapshot{reason} }

// The archive checksum describes the uploaded bytes and was already checked.
// Validate the legacy schema before writing to an untrusted database, then
// validate the entire migrated snapshot against the live schema and files.
func prepareRestore(ctx context.Context, database *sql.DB, ledger string, info manifest, names map[string]bool, stage string) ([]backupAttachment, error) {
	if info.SchemaVersion >= 1 && info.SchemaVersion < db.SchemaVersion {
		path, err := filepath.Abs(ledger)
		if err != nil {
			return nil, err
		}
		if err := migrateLegacySnapshot(ctx, database, path, info.SchemaVersion); err != nil {
			return nil, err
		}
		info.SchemaVersion = db.SchemaVersion
	}
	return validateSnapshot(ctx, database, ledger, info, names, stage)
}

func migrateLegacySnapshot(ctx context.Context, database *sql.DB, path string, version int) (err error) {
	live, err := ledgerSchema(ctx, database, db.SchemaVersion)
	if err != nil {
		return err
	}
	// Strip newer tables and all their indexes, preserving exact legacy DDL.
	for key := range live {
		parts := strings.Split(key, ":")
		if !ledgerTableAtVersion(parts[len(parts)-1], version) {
			delete(live, key)
		}
	}
	src, err := sql.Open("sqlite", sqliteFileURI(path, "rw"))
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, src.Close()) }()
	var actual int
	if err := src.QueryRowContext(ctx, "PRAGMA user_version").Scan(&actual); err != nil || actual != version {
		return badSnapshot("invalid SQLite database or unsupported user_version")
	}
	other, err := ledgerSchema(ctx, src, version)
	if err != nil || !maps.Equal(live, other) {
		return badSnapshot(fmt.Sprintf("required tables or indexes are missing or differ from the v%d schema", version))
	}
	if err := checkSnapshotIntegrity(ctx, src); err != nil {
		return err
	}
	// Use the main file for post-migration immutable reads, not a WAL sidecar.
	if _, err := src.ExecContext(ctx, "PRAGMA journal_mode=DELETE"); err != nil {
		return err
	}
	return db.Migrate(ctx, src)
}

func validateSnapshot(ctx context.Context, database *sql.DB, ledger string, info manifest, names map[string]bool, stage string) (_ []backupAttachment, err error) {
	path, err := filepath.Abs(ledger)
	if err != nil {
		return nil, err
	}
	src, err := sql.Open("sqlite", sqliteFileURI(path, "ro"))
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, src.Close()) }()
	var version int
	if err := src.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != info.SchemaVersion {
		return nil, badSnapshot("invalid SQLite database or unsupported user_version")
	}
	liveSchema, err := ledgerSchema(ctx, database, db.SchemaVersion)
	if err != nil {
		return nil, err
	}
	other, err := ledgerSchema(ctx, src, info.SchemaVersion)
	if err != nil || !maps.Equal(liveSchema, other) {
		return nil, badSnapshot("required tables or indexes are missing or differ from the current schema")
	}
	if err := checkSnapshotIntegrity(ctx, src); err != nil {
		return nil, err
	}
	if _, err := updater.ReadConfig(ctx, src); err != nil {
		return nil, badSnapshot("invalid update configuration")
	}
	if _, err := ReadTradingPlaybook(ctx, src); err != nil {
		return nil, badSnapshot("invalid trading playbook")
	}
	var prefs c.AppPrefs
	if readSettings(ctx, src, &prefs, prefKeys...) != nil || (prefs.Unit != c.UnitR && prefs.Unit != c.UnitUSD) || (prefs.Theme != c.ThemeDark && prefs.Theme != c.ThemeLight) {
		return nil, badSnapshot("invalid application preferences")
	}
	var rules c.RedLines
	if readSettings(ctx, src, &rules, redLineKeys...) != nil {
		return nil, badSnapshot("invalid discipline rules")
	}
	if _, err := ReadStockPrefs(ctx, src); err != nil {
		return nil, badSnapshot("invalid stock preferences")
	}
	if err := ValidateStockSplits(ctx, src); err != nil {
		return nil, badSnapshot("invalid stock splits")
	}
	files, err := attachmentRows(ctx, src)
	if err != nil || len(files) != len(names) {
		return nil, badSnapshot("attachment metadata does not match archive")
	}
	for _, entry := range files {
		if !names[entry.Path] {
			return nil, badSnapshot("an attachment is missing from the archive")
		}
		file, err := attachments.OpenContent(stage, entry.Path, entry.SHA, entry.MIME)
		if err != nil {
			return nil, err
		}
		mime, sha, n, inspectErr := attachments.Inspect(file)
		if err := file.Close(); err != nil {
			return nil, err
		}
		if inspectErr != nil || mime != entry.MIME || sha != entry.SHA || n != entry.Size {
			return nil, badSnapshot("attachment checksum, size or type mismatch")
		}
	}
	return files, nil
}

func ledgerSchema(ctx context.Context, q rowQuery, version int) (map[string]string, error) {
	// SQLite statistics can be recomputed; all other objects (including indexes)
	// must match the live schema before the untrusted database is attached.
	rows, err := q.QueryContext(ctx, "SELECT type,name,tbl_name,coalesce(sql,'') FROM sqlite_schema WHERE name NOT IN ('sqlite_stat1','sqlite_stat4')")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	objects := make(map[string]string, len(ledgerTables))
	tableCount := 0
	for rows.Next() {
		var kind, name, table, definition string
		if err := rows.Scan(&kind, &name, &table, &definition); err != nil {
			return nil, err
		}
		switch kind {
		case "table":
			tableCount++
		case "index":
		default:
			return nil, errors.New("unexpected ledger schema object")
		}
		objects[kind+":"+name+":"+table] = definition
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	expected := 0
	for _, name := range ledgerTables {
		if !ledgerTableAtVersion(name, version) {
			continue
		}
		expected++
		if objects["table:"+name+":"+name] == "" {
			return nil, fmt.Errorf("missing ledger table %s", name)
		}
	}
	if tableCount != expected {
		return nil, errors.New("unexpected ledger table count")
	}
	return objects, nil
}

func ledgerTableAtVersion(name string, version int) bool {
	switch name {
	case "trade_attachments":
		return version >= 2
	case "trade_review_meta", "daily_review_meta", "ai_runs", "memory_entries":
		return version >= 3
	case "trade_close_outcomes":
		return version >= 4
	default:
		return true
	}
}

func checkSnapshotIntegrity(ctx context.Context, src *sql.DB) error {
	var check string
	if err := src.QueryRowContext(ctx, "PRAGMA integrity_check(1)").Scan(&check); err != nil || check != "ok" {
		return badSnapshot("SQLite integrity check failed")
	}
	rows, err := src.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return badSnapshot("cannot check SQLite foreign keys")
	}
	defer rows.Close()
	if rows.Next() || rows.Err() != nil {
		return badSnapshot("SQLite foreign key check failed")
	}
	return nil
}

func applyBackup(ctx context.Context, database *sql.DB, ledger, stage, stateDir string, files []backupAttachment) (err error) {
	path, err := filepath.Abs(ledger)
	if err != nil {
		return err
	}
	conn, err := database.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	// The ATTACH and transaction must be on the same pinned pool connection.
	if _, err := conn.ExecContext(ctx, "ATTACH DATABASE ? AS restore_src", sqliteFileURI(path, "ro")); err != nil {
		return fmt.Errorf("attach restore database: %w", err)
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, e := conn.ExecContext(cleanup, "DETACH DATABASE restore_src"); e != nil {
			// Do not return a connection carrying a stale attachment to the pool.
			discardErr := conn.Raw(func(any) error { return driver.ErrBadConn })
			if !errors.Is(discardErr, driver.ErrBadConn) {
				e = errors.Join(e, discardErr)
			}
			// A committed restore remains successful even if pool cleanup fails.
			slog.ErrorContext(ctx, "detach restore database", "error", e)
			if err != nil {
				err = errors.Join(err, fmt.Errorf("detach restore database: %w", e))
			}
		}
	}()
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	if err := replaceLedgerRows(ctx, tx); err != nil {
		return err
	}
	// Publish all validated content before the SQLite commit (the visibility
	// switch). Keep old blobs: a reader can already hold pre-commit metadata.
	// A failed restore can leave unreferenced blobs, never broken live references.
	for _, entry := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := attachments.Publish(stateDir, filepath.Join(stage, filepath.FromSlash(entry.Path)), entry.Path, entry.SHA, entry.MIME, entry.Size); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func replaceLedgerRows(ctx context.Context, tx *sql.Tx) error {
	for i := len(ledgerTables) - 1; i >= 0; i-- {
		if _, err := tx.ExecContext(ctx, "DELETE FROM main."+ledgerTables[i]); err != nil {
			return fmt.Errorf("clear %s: %w", ledgerTables[i], err)
		}
	}
	for _, table := range ledgerTables {
		if _, err := tx.ExecContext(ctx, "INSERT INTO main."+table+" SELECT * FROM restore_src."+table); err != nil {
			return fmt.Errorf("restore %s: %w", table, err)
		}
	}
	if err := sanitizeAIConfig(ctx, tx); err != nil {
		return err
	}
	return sanitizeUpdateConfig(ctx, tx, true)
}
