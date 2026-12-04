// Package db owns the SQLite schema and connection setup for the local ledger.
package db

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

const SchemaVersion = 4

const attachmentDDLStart = "-- schema v2: trade attachments\n"
const attachmentDDLEnd = "-- end schema v2: trade attachments\n"

// Use the exact same DDL as a fresh database: restore compares sqlite_schema SQL.
func tradeAttachmentDDL() (string, error) {
	_, tail, start := strings.Cut(schema, attachmentDDLStart)
	ddl, _, end := strings.Cut(tail, attachmentDDLEnd)
	if !start || !end || strings.TrimSpace(ddl) == "" {
		return "", errors.New("missing trade attachment schema")
	}
	return ddl, nil
}

const reviewDDLStart = "-- schema v3: journal review extensions, ai runs, and memory store\n"
const reviewDDLEnd = "-- end schema v3: journal review extensions, ai runs, and memory store\n"

func journalReviewDDL() (string, error) {
	_, tail, start := strings.Cut(schema, reviewDDLStart)
	ddl, _, end := strings.Cut(tail, reviewDDLEnd)
	if !start || !end || strings.TrimSpace(ddl) == "" {
		return "", errors.New("missing journal review extension schema")
	}
	return ddl, nil
}

const closeOutcomeDDLStart = "-- schema v4: trade close outcomes\n"
const closeOutcomeDDLEnd = "-- end schema v4: trade close outcomes\n"

func closeOutcomeDDL() (string, error) {
	_, tail, start := strings.Cut(schema, closeOutcomeDDLStart)
	ddl, _, end := strings.Cut(tail, closeOutcomeDDLEnd)
	if !start || !end || strings.TrimSpace(ddl) == "" {
		return "", errors.New("missing trade close outcome schema")
	}
	return ddl, nil
}

// Open opens the ledger, initializes its schema, and applies connection-local
// SQLite settings to every connection in the pool. The caller owns Close.
func Open(stateDir string) (_ *sql.DB, err error) {
	if stateDir == "" {
		return nil, errors.New("state directory is required")
	}
	dir, err := filepath.Abs(stateDir)
	if err != nil {
		return nil, fmt.Errorf("resolve state directory: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "attachments"), 0700); err != nil {
		return nil, fmt.Errorf("create attachments directory: %w", err)
	}
	path := filepath.ToSlash(filepath.Join(dir, "ledger.db"))
	if runtime.GOOS == "windows" && filepath.VolumeName(dir) != "" && path[0] != '/' {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path}
	q := uri.Query()
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(ON)")
	q.Set("_txlock", "immediate")
	uri.RawQuery = q.Encode()
	database, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, fmt.Errorf("open ledger: %w", err)
	}
	defer func() {
		if err != nil {
			err = errors.Join(err, database.Close())
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var mode string
	if err := database.QueryRowContext(ctx, "PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
		return nil, fmt.Errorf("enable WAL: %w", err)
	}
	if mode != "wal" {
		return nil, fmt.Errorf("expected WAL journal mode, got %q", mode)
	}
	if err := Migrate(ctx, database); err != nil {
		return nil, fmt.Errorf("migrate ledger: %w", err)
	}
	return database, nil
}

// Migrate initializes or upgrades a ledger in a single transaction.
func Migrate(ctx context.Context, database *sql.DB) (err error) {
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if rollbackErr := tx.Rollback(); rollbackErr != nil && !errors.Is(rollbackErr, sql.ErrTxDone) {
			err = errors.Join(err, rollbackErr)
		}
	}()
	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 0:
		if _, err := tx.ExecContext(ctx, schema); err != nil {
			return fmt.Errorf("apply schema: %w", err)
		}
		if err := seedV1(ctx, tx); err != nil {
			return fmt.Errorf("seed schema v1: %w", err)
		}
	case 1:
		ddl, err := tradeAttachmentDDL()
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("add trade attachment schema: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO trade_attachments (trade_id, attachment_id, category, caption, sort_order)
			SELECT id, screenshot_attachment_id, 'ENTRY', '', 0 FROM trades WHERE screenshot_attachment_id IS NOT NULL`); err != nil {
			return fmt.Errorf("backfill trade attachments: %w", err)
		}
		fallthrough
	case 2:
		ddl, err := journalReviewDDL()
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("add journal review extension schema: %w", err)
		}
		// Keep legacy titles and their order; never overwrite existing metadata.
		if _, err := tx.ExecContext(ctx, `INSERT INTO daily_review_meta
			(workbook_id, trading_day, worked_items_json, didnt_items_json, updated_at)
			SELECT workbook_id, trading_day,
			(SELECT json_group_array(json_object('title', value, 'detail', '')) FROM json_each(what_worked_json)),
			(SELECT json_group_array(json_object('title', value, 'detail', '')) FROM json_each(what_didnt_json)),
			updated_at FROM daily_reviews
			WHERE json_array_length(what_worked_json) > 0 OR json_array_length(what_didnt_json) > 0`); err != nil {
			return fmt.Errorf("backfill structured daily review items: %w", err)
		}
		fallthrough
	case 3:
		ddl, err := closeOutcomeDDL()
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("add trade close outcome schema: %w", err)
		}
	case SchemaVersion:
		// Seeds are a migration, not a reset: reopening preserves user edits/deletions.
	default:
		return fmt.Errorf("unsupported schema version %d (expected <= %d)", version, SchemaVersion)
	}
	if version < SchemaVersion {
		if _, err := tx.ExecContext(ctx, "PRAGMA user_version = 4"); err != nil {
			return err
		}
	}
	return tx.Commit()
}
