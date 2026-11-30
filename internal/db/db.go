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
	"time"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schemaV1 string

const SchemaVersion = 1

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
	if err := migrate(ctx, database); err != nil {
		return nil, fmt.Errorf("migrate ledger: %w", err)
	}
	return database, nil
}

func migrate(ctx context.Context, database *sql.DB) (err error) {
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
		if _, err := tx.ExecContext(ctx, schemaV1); err != nil {
			return fmt.Errorf("apply schema v1: %w", err)
		}
		if err := seedV1(ctx, tx); err != nil {
			return fmt.Errorf("seed schema v1: %w", err)
		}
		if _, err := tx.ExecContext(ctx, "PRAGMA user_version = 1"); err != nil {
			return err
		}
	case SchemaVersion:
		// Seeds are a migration, not a reset: reopening preserves user edits/deletions.
	default:
		return fmt.Errorf("unsupported schema version %d (expected <= %d)", version, SchemaVersion)
	}
	return tx.Commit()
}
