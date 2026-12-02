package updater

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func TestRestorePreUpdateLedgerRejectsTruncatedAndDeletedLedger(t *testing.T) {
	for _, mode := range []string{"truncated-zero-bytes", "deleted-missing-file"} {
		t.Run(mode, func(t *testing.T) {
			state := t.TempDir()
			database, err := db.Open(state)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = database.Exec(`INSERT INTO workbooks(id,name,kind) VALUES('review-proof','Must survive rollback','SIM')`); err != nil {
				_ = database.Close()
				t.Fatal(err)
			}
			backupDir := filepath.Join(state, "backups")
			if err = os.MkdirAll(backupDir, 0700); err != nil {
				_ = database.Close()
				t.Fatal(err)
			}
			backup := filepath.Join(backupDir, "pre-update.db")
			if _, err = database.ExecContext(context.Background(), "VACUUM INTO ?", backup); err != nil {
				_ = database.Close()
				t.Fatal(err)
			}
			if err = database.Close(); err != nil {
				t.Fatal(err)
			}
			digest, err := fileSHA(backup)
			if err != nil {
				t.Fatal(err)
			}
			ledgerPath := filepath.Join(state, "ledger.db")
			if mode == "truncated-zero-bytes" {
				if err = os.WriteFile(ledgerPath, nil, 0600); err != nil {
					t.Fatal(err)
				}
			} else {
				if err = os.Remove(ledgerPath); err != nil {
					t.Fatal(err)
				}
			}
			if ledgerIntactReadOnly(ledgerPath, db.SchemaVersion) {
				t.Fatalf("expected %s ledger to fail read-only intact check", mode)
			}
			h := Handover{StateDir: state, Backup: backup, BackupSHA256: digest, SchemaVersion: db.SchemaVersion}
			if err = restorePreUpdateLedger(h); err != nil {
				t.Fatalf("restorePreUpdateLedger failed: %v", err)
			}
			check, err := db.Open(state)
			if err != nil {
				t.Fatal(err)
			}
			defer check.Close()
			var count int
			if err = check.QueryRow(`SELECT count(*) FROM workbooks WHERE id='review-proof'`).Scan(&count); err != nil {
				t.Fatal(err)
			}
			if count != 1 {
				t.Fatalf("expected restored workbook count 1, got %d", count)
			}
		})
	}
}

func TestWorkerPreSwapPortBusyStillAttemptsAndRecoversOldService(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell stub used for lightweight port-recovery unit test")
	}
	state := t.TempDir()
	database, err := db.Open(state)
	if err != nil {
		t.Fatal(err)
	}
	backupDir := filepath.Join(state, "backups")
	stage := filepath.Join(state, ".update-stage")
	if err = os.MkdirAll(filepath.Join(stage, "v0.2.0"), 0700); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if err = os.MkdirAll(backupDir, 0700); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	backup := filepath.Join(backupDir, "pre-update.db")
	if _, err = database.ExecContext(context.Background(), "VACUUM INTO ?", backup); err != nil {
		_ = database.Close()
		t.Fatal(err)
	}
	if err = database.Close(); err != nil {
		t.Fatal(err)
	}

	// Hold a TCP port past the 8s pre-swap port wait, then release it during recovery backoff
	// so the previous executable's retry succeeds and brings /api/v1/health back online.
	holdListener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := holdListener.Addr().String()
	go func() {
		time.Sleep(8600 * time.Millisecond)
		_ = holdListener.Close()
	}()

	// Build a tiny helper Go HTTP server acting as the known-good v0.1.0 executable.
	srcDir := t.TempDir()
	helperSrc := filepath.Join(srcDir, "stub.go")
	stubCode := `package main
import (
	"flag"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
)
func main() {
	addr := flag.String("addr", "", "")
	dir := flag.String("state-dir", "", "")
	flag.Parse()
	_ = os.WriteFile(filepath.Join(*dir, "stub.pid"), []byte(strconv.Itoa(os.Getpid())), 0600)
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{\"status\":\"ok\",\"api_version\":1,\"version\":\"v0.1.0\",\"instance_id\":\"recovered-inst\"}"))
	})
	_ = http.ListenAndServe(*addr, mux)
}
`
	if err = os.WriteFile(helperSrc, []byte(stubCode), 0600); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(srcDir, "portfolio")
	buildCmd := exec.Command("go", "build", ".")
	buildCmd.Dir = srcDir
	if err = os.WriteFile(filepath.Join(srcDir, "go.mod"), []byte("module stub\n\ngo 1.24\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("build stub server: %v\n%s", err, out)
	}
	if err = os.Rename(filepath.Join(srcDir, "stub"+exeSuffix()), target); err != nil {
		t.Fatal(err)
	}
	candidate := filepath.Join(stage, "v0.2.0", "candidate")
	if err = copyFile(target, candidate, 0700); err != nil {
		t.Fatal(err)
	}

	repoOld := exec.Command("go", "version")
	if err = repoOld.Run(); err != nil {
		t.Fatal(err)
	}
	hash, err := fileSHA(target)
	if err != nil {
		t.Fatal(err)
	}
	bh, err := fileSHA(backup)
	if err != nil {
		t.Fatal(err)
	}
	h := Handover{
		TargetExec: target, Candidate: candidate, SHA256: hash, PreviousSHA256: hash,
		StateDir: state, Addr: addr, OldPID: repoOld.Process.Pid, OldInstanceID: "prior-instance",
		FromVersion: "v0.1.0", TargetVersion: "v0.2.0", Backup: backup, BackupSHA256: bh, SchemaVersion: db.SchemaVersion,
	}
	handoverFile := filepath.Join(stage, "handover.json")
	if err = saveJSON(handoverFile, h); err != nil {
		t.Fatal(err)
	}

	if err = RunWorker(handoverFile); err != nil {
		t.Fatalf("expected pre-swap recovery retry to restore v0.1.0 service, got err=%v", err)
	}
	defer func() {
		if rawPID, readErr := os.ReadFile(filepath.Join(state, "stub.pid")); readErr == nil {
			if pid, convErr := strconv.Atoi(strings.TrimSpace(string(rawPID))); convErr == nil {
				if proc, findErr := os.FindProcess(pid); findErr == nil {
					_ = proc.Kill()
				}
			}
		}
	}()

	var health c.Health
	if err = getJSON("http://"+addr+"/api/v1/health", &health); err != nil || health.Version != "v0.1.0" || health.InstanceID != "recovered-inst" {
		t.Fatalf("expected recovered v0.1.0 health, got %+v err=%v", health, err)
	}
	rawOutcome, err := os.ReadFile(filepath.Join(state, ".update-outcome.json"))
	if err != nil {
		t.Fatal(err)
	}
	var outcome c.UpdateOutcome
	if err = json.Unmarshal(rawOutcome, &outcome); err != nil || outcome.Kind != c.UpdateOutcomeRolledBack {
		t.Fatalf("expected ROLLED_BACK outcome on disk immediately, got %+v err=%v", outcome, err)
	}
}
