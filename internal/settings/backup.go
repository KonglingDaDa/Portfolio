package settings

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/updater"
)

const (
	ledgerName       = "ledger.db"
	manifestName     = "manifest.json"
	maxBackupBytes   = 1 << 30
	maxExtractBytes  = 2 << 30
	maxLedgerBytes   = 512 << 20
	maxManifestBytes = 16 << 10
	maxAttachments   = 16384
	// Bound central-directory memory while allowing a full archive of hash-named images.
	maxZIPDirectoryBytes = (maxAttachments + 3) * 256
)

type manifest struct {
	c.BackupInfo
	LedgerSHA256 string `json:"ledger_sha256"`
}

type backupAttachment struct {
	Path string
	MIME string
	SHA  string
	Size int64
}

func downloadBackup(w http.ResponseWriter, r *http.Request, database *sql.DB, stateDir string) {
	dir, err := os.MkdirTemp(stateDir, ".backup-*")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer removeStage(r.Context(), dir)
	file, err := exportBackup(r.Context(), database, stateDir, dir)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="portfolio-backup.zip"`)
	http.ServeContent(w, r, "portfolio-backup.zip", time.Time{}, file)
}

func exportBackup(ctx context.Context, database *sql.DB, stateDir, dir string) (*os.File, error) {
	ledger, err := filepath.Abs(filepath.Join(dir, ledgerName))
	if err != nil {
		return nil, err
	}
	if _, err := database.ExecContext(ctx, "VACUUM INTO ?", ledger); err != nil {
		return nil, fmt.Errorf("create ledger snapshot: %w", err)
	}
	files, err := prepareSnapshot(ctx, ledger)
	if err != nil {
		return nil, err
	}
	digest, size, err := fileHash(ctx, ledger)
	if err != nil {
		return nil, err
	}
	if size > maxLedgerBytes {
		return nil, errors.New("ledger exceeds the backup size limit")
	}
	info := manifest{BackupInfo: c.BackupInfo{SchemaVersion: db.SchemaVersion, AttachmentCount: len(files), CreatedAt: time.Now().UTC()}, LedgerSHA256: digest}
	out, err := os.Create(filepath.Join(dir, "backup.zip"))
	if err != nil {
		return nil, err
	}
	archive := zip.NewWriter(out)
	err = errors.Join(writeArchive(ctx, archive, ledger, stateDir, size, info, files), archive.Close())
	if err == nil {
		var n int64
		n, err = out.Seek(0, io.SeekEnd)
		if err == nil && n > maxBackupBytes {
			err = errors.New("backup ZIP exceeds the size limit")
		}
		if err == nil {
			_, err = out.Seek(0, io.SeekStart)
		}
	}
	if err != nil {
		return nil, errors.Join(err, out.Close())
	}
	return out, nil
}

func prepareSnapshot(ctx context.Context, ledger string) (_ []backupAttachment, err error) {
	database, err := sql.Open("sqlite", sqliteFileURI(ledger, "rw"))
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, database.Close()) }()
	// The live configuration is untouched; the ZIP omits machine-local secrets.
	if err := sanitizeAIConfig(ctx, database); err != nil {
		return nil, err
	}
	if err := sanitizeUpdateConfig(ctx, database, false); err != nil {
		return nil, err
	}
	// Rebuild pages so removed secrets cannot survive in free cells/pages.
	if _, err := database.ExecContext(ctx, "VACUUM"); err != nil {
		return nil, err
	}
	return attachmentRows(ctx, database)
}

// Both export and restore use this recursive scrubber. Endpoint configuration
// can add nested objects or arrays without extending a fixed list of JSON paths.
func sanitizeAIConfig(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}) error {
	var raw string
	if err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='ai_config'").Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	var value map[string]any
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return fmt.Errorf("decode portable AI settings: %w", err)
	}
	stripAISecrets(value)
	clean, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = q.ExecContext(ctx, "UPDATE app_settings SET value_json=? WHERE key='ai_config'", string(clean))
	return err
}

// Portable update settings never include machine-local credentials. Restore
// always clears the opt-in permission to restart the application automatically.
func sanitizeUpdateConfig(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, restore bool) error {
	var raw string
	if err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='update_config'").Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	cfg, err := updater.DecodePortableConfig([]byte(raw))
	if err != nil {
		return err
	}
	if restore {
		cfg.AutoApplyIdle = false
	}
	clean, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	_, err = q.ExecContext(ctx, "UPDATE app_settings SET value_json=? WHERE key='update_config'", string(clean))
	return err
}

func stripAISecrets(value any) {
	switch node := value.(type) {
	case map[string]any:
		for key, child := range node {
			lower := strings.ToLower(key)
			if strings.Contains(lower, "api_key") || strings.Contains(lower, "sealed_") {
				delete(node, key)
			} else {
				stripAISecrets(child)
			}
		}
	case []any:
		for _, child := range node {
			stripAISecrets(child)
		}
	}
}

func writeArchive(ctx context.Context, archive *zip.Writer, ledger, stateDir string, ledgerSize int64, info manifest, files []backupAttachment) error {
	manifestOut, err := archive.Create(manifestName)
	if err != nil {
		return err
	}
	if err := json.NewEncoder(manifestOut).Encode(info); err != nil {
		return err
	}
	ledgerOut, err := archive.Create(ledgerName)
	if err != nil {
		return err
	}
	file, err := os.Open(ledger)
	if err != nil {
		return err
	}
	_, err = io.Copy(ledgerOut, contextReader{ctx, file})
	if err := errors.Join(err, file.Close()); err != nil {
		return err
	}
	total := ledgerSize
	for _, entry := range files {
		total += entry.Size
		if total > maxExtractBytes-maxManifestBytes {
			return errors.New("backup exceeds the uncompressed size limit")
		}
		if err := writeImage(ctx, archive, stateDir, entry); err != nil {
			return err
		}
	}
	return nil
}

func writeImage(ctx context.Context, archive *zip.Writer, stateDir string, entry backupAttachment) (err error) {
	file, err := attachments.OpenContent(stateDir, entry.Path, entry.SHA, entry.MIME)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	imageOut, err := archive.CreateHeader(&zip.FileHeader{Name: entry.Path, Method: zip.Store})
	if err != nil {
		return err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(imageOut, hash), io.LimitReader(contextReader{ctx, file}, entry.Size+1))
	if err != nil {
		return err
	}
	if n != entry.Size || hex.EncodeToString(hash.Sum(nil)) != entry.SHA {
		return errors.New("attachment integrity check failed during export")
	}
	return nil
}

func sqliteFileURI(name, mode string) string {
	p := filepath.ToSlash(name)
	if runtime.GOOS == "windows" && filepath.VolumeName(name) != "" && p[0] != '/' {
		p = "/" + p
	}
	uri := url.URL{Scheme: "file", Path: p}
	q := uri.Query()
	q.Set("mode", mode)
	if mode == "ro" {
		q.Set("immutable", "1")
	} else {
		q.Add("_pragma", "secure_delete(ON)")
	}
	q.Add("_pragma", "trusted_schema(OFF)")
	uri.RawQuery = q.Encode()
	return uri.String()
}

type rowQuery interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func attachmentRows(ctx context.Context, q rowQuery) ([]backupAttachment, error) {
	rows, err := q.QueryContext(ctx, "SELECT rel_path,mime_type,sha256,size_bytes FROM attachments ORDER BY rel_path LIMIT ?", maxAttachments+1)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []backupAttachment
	for rows.Next() {
		if len(out) == maxAttachments {
			return nil, errors.New("backup has too many attachments")
		}
		var file backupAttachment
		if err := rows.Scan(&file.Path, &file.MIME, &file.SHA, &file.Size); err != nil {
			return nil, err
		}
		expected, err := attachments.ContentPath(file.SHA, file.MIME)
		if err != nil || file.Path != expected || file.Size <= 0 || file.Size > attachments.MaxImageBytes {
			return nil, errors.New("invalid attachment metadata in ledger")
		}
		out = append(out, file)
	}
	return out, rows.Err()
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func fileHash(ctx context.Context, path string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	sum := sha256.New()
	size, err := io.Copy(sum, contextReader{ctx, file})
	return hex.EncodeToString(sum.Sum(nil)), size, errors.Join(err, file.Close())
}

func removeStage(ctx context.Context, dir string) {
	if err := os.RemoveAll(dir); err != nil {
		slog.WarnContext(ctx, "remove backup staging files", "error", err)
	}
}
