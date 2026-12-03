package db_test

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

// These bytes were written by the published v0.1.0 executable, not by db.Open
// from the code under test. See testdata/generate_v010.py and provenance JSON.
func TestFrozenV010LedgerAndBackupCompatibility(t *testing.T) {
	read := func(name string) []byte {
		t.Helper()
		b, err := os.ReadFile(filepath.Join("testdata", name))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	ledger, backup := read("v0.1.0-ledger.db"), read("v0.1.0-backup.zip")
	if len(ledger)+len(backup) > 200*1024 {
		t.Fatal("frozen binary fixtures exceed 200 KiB")
	}
	var provenance struct {
		LedgerSHA    string `json:"ledger_sha256"`
		BackupSHA    string `json:"backup_sha256"`
		AttachmentID string `json:"attachment_id"`
	}
	if err := json.Unmarshal(read("v0.1.0-provenance.json"), &provenance); err != nil {
		t.Fatal(err)
	}
	for _, file := range []struct {
		data []byte
		sha  string
	}{{ledger, provenance.LedgerSHA}, {backup, provenance.BackupSHA}} {
		sum := sha256.Sum256(file.data)
		if hex.EncodeToString(sum[:]) != file.sha {
			t.Fatal("historical fixture changed without updating provenance")
		}
	}
	var expected map[string]json.RawMessage
	if err := json.Unmarshal(read("v0.1.0-expected.json"), &expected); err != nil {
		t.Fatal(err)
	}
	paths := make([]string, 0, len(expected))
	for path := range expected {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	for _, mode := range []string{"open-historical-ledger", "restore-historical-backup"} {
		t.Run(mode, func(t *testing.T) {
			state := t.TempDir()
			if mode == "open-historical-ledger" {
				if err := os.WriteFile(filepath.Join(state, "ledger.db"), ledger, 0600); err != nil {
					t.Fatal(err)
				}
				// Copy the original archived attachment alongside the standalone ledger.
				archive, err := zip.NewReader(bytes.NewReader(backup), int64(len(backup)))
				if err != nil {
					t.Fatal(err)
				}
				for _, file := range archive.File {
					if !strings.HasPrefix(file.Name, "attachments/") {
						continue
					}
					if !filepath.IsLocal(file.Name) {
						t.Fatalf("unsafe fixture path %q", file.Name)
					}
					reader, err := file.Open()
					if err != nil {
						t.Fatal(err)
					}
					data, readErr := io.ReadAll(reader)
					closeErr := reader.Close()
					if readErr != nil || closeErr != nil {
						t.Fatal(readErr, closeErr)
					}
					path := filepath.Join(state, filepath.FromSlash(file.Name))
					if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, data, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			database, err := db.Open(state)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := database.Close(); err != nil {
					t.Error(err)
				}
			})
			router, closeRouter, err := server.NewRouterWithCleanup(database, state)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := closeRouter(); err != nil {
					t.Error(err)
				}
			})
			srv := httptest.NewServer(router)
			t.Cleanup(srv.Close)
			request := func(method, path, mime string, body io.Reader) []byte {
				t.Helper()
				req, err := http.NewRequestWithContext(t.Context(), method, srv.URL+c.APIPrefix+path, body)
				if err != nil {
					t.Fatal(err)
				}
				if mime != "" {
					req.Header.Set("Content-Type", mime)
				}
				response, err := srv.Client().Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer response.Body.Close()
				data, err := io.ReadAll(response.Body)
				if err != nil {
					t.Fatal(err)
				}
				if response.StatusCode != 200 {
					t.Fatalf("%s %s: %d: %s", method, path, response.StatusCode, data)
				}
				return data
			}
			if mode == "restore-historical-backup" {
				var body bytes.Buffer
				form := multipart.NewWriter(&body)
				file, err := form.CreateFormFile("file", "v0.1.0-backup.zip")
				if err != nil {
					t.Fatal(err)
				}
				if _, err = file.Write(backup); err != nil {
					t.Fatal(err)
				}
				if err := form.Close(); err != nil {
					t.Fatal(err)
				}
				var restored c.BackupRestoreResult
				if err := json.Unmarshal(request("POST", "/settings/backup/restore", form.FormDataContentType(), &body), &restored); err != nil || !restored.Restored {
					t.Fatalf("restore=%+v err=%v", restored, err)
				}
			}
			var health c.Health
			if err := json.Unmarshal(request("GET", "/health", "", nil), &health); err != nil || health.Status != "ok" {
				t.Fatalf("health=%+v err=%v", health, err)
			}
			for _, path := range paths {
				t.Run(path, func(t *testing.T) {
					var want, got any
					if err := json.Unmarshal(expected[path], &want); err != nil {
						t.Fatal(err)
					}
					if err := json.Unmarshal(request("GET", path, "", nil), &got); err != nil {
						t.Fatal(err)
					}
					assertHistoricalJSON(t, path, want, got)
				})
			}
			// Independent arithmetic anchors make accidental wholesale golden regeneration visible.
			var overview c.Overview
			if err := json.Unmarshal(request("GET", "/analytics/overview", "", nil), &overview); err != nil {
				t.Fatal(err)
			}
			if overview.KPIs.NetPnL.String() != "97.403456789" || overview.KPIs.TradeCount != 2 || len(overview.Equity) != 2 {
				t.Fatalf("historical trade accounting changed: %+v", overview)
			}
			var holdings []c.HoldingPosition
			if err := json.Unmarshal(request("GET", "/stocks/holdings", "", nil), &holdings); err != nil {
				t.Fatal(err)
			}
			if len(holdings) != 1 || holdings[0].Qty.String() != "5" || holdings[0].CostBasis.String() != "30.01" || holdings[0].RealizedPnL.String() != "44.95" {
				t.Fatalf("historical FIFO changed: %+v", holdings)
			}
			var update c.UpdateStatus
			if err := json.Unmarshal(request("GET", "/settings/update", "", nil), &update); err != nil {
				t.Fatal(err)
			}
			wantAuto := mode == "open-historical-ledger"
			if update.Config.AutoApplyIdle != wantAuto || update.Config.HasToken {
				t.Fatalf("portable updater configuration: %+v; auto=%v", update.Config, wantAuto)
			}
			image := request("GET", "/attachments/"+provenance.AttachmentID, "", nil)
			if !bytes.Equal(image, read("v0.1.0-image.png")) {
				t.Fatal("historical image changed")
			}
			var integrity string
			if err := database.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
				t.Fatal(integrity, err)
			}
			rows, err := database.Query("PRAGMA foreign_key_check")
			if err != nil {
				t.Fatal(err)
			}
			invalid := rows.Next()
			err = rows.Close()
			if invalid || err != nil {
				t.Fatal("foreign key violation", err)
			}
		})
	}
}

// New response fields are compatible; every historical field and array element
// must retain its precise value (financial values are JSON decimal strings).
func assertHistoricalJSON(t *testing.T, path string, want, got any) {
	t.Helper()
	switch expected := want.(type) {
	case map[string]any:
		actual, ok := got.(map[string]any)
		if !ok {
			t.Fatalf("%s: expected object, got %T", path, got)
		}
		for key, value := range expected {
			next, ok := actual[key]
			if !ok {
				t.Fatalf("%s: missing %s", path, key)
			}
			assertHistoricalJSON(t, path+"."+key, value, next)
		}
	case []any:
		actual, ok := got.([]any)
		if !ok || len(actual) != len(expected) {
			t.Fatalf("%s: array changed: want %v got %v", path, want, got)
		}
		for i, value := range expected {
			assertHistoricalJSON(t, fmt.Sprintf("%s[%d]", path, i), value, actual[i])
		}
	default:
		if !reflect.DeepEqual(want, got) {
			t.Fatalf("%s: want %v, got %v", path, want, got)
		}
	}
}
