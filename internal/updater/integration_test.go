package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

// This compiles cmd/portfolio itself, runs its real router, SQLite, self-check
// and detached worker. A Go build overlay injects the Go-only test-source Option
// and controlled startup faults; no test bypass is shipped in production CLI.
func TestRealBinaryUpgradeAndRollback(t *testing.T) {
	if testing.Short() {
		t.Skip("real multi-binary integration test")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(root, "internal/webdist/app/index.html")); err != nil {
		t.Skip("build embedded frontend with make build-web before real binary integration")
	}
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var manifest, signature, archive []byte
	assetRequests := 0
	release := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "latest.json.sig"):
			w.Write(signature)
		case strings.HasSuffix(r.URL.Path, "latest.json"):
			w.Write(manifest)
		case strings.HasSuffix(r.URL.Path, ".zip"):
			assetRequests++
			w.Header().Set("Content-Length", strconv.Itoa(len(archive)))
			w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	}))
	defer release.Close()
	buildDir := t.TempDir()
	original, err := os.ReadFile(filepath.Join(root, "cmd/portfolio/main.go"))
	if err != nil {
		t.Fatal(err)
	}
	build := func(name, version, fault string) string {
		t.Helper()
		source := string(original)
		needle := "routerHandler, closeRouter, err := server.NewRouterWithUpdater(database, stateDir, updater.Options{TargetExec: executable, Addr: listener.Addr().String(), Shutdown: cancel})"
		replacement := fmt.Sprintf("publicKey, _ := buildinfo.PublicKey()\nrouterHandler, closeRouter, err := server.NewRouterWithUpdater(database, stateDir, updater.Options{TargetExec: executable, Addr: listener.Addr().String(), Shutdown: cancel}, updater.WithTestSource(%q, publicKey))", release.URL)
		if !strings.Contains(source, needle) {
			t.Fatal("main integration seam changed")
		}
		source = strings.Replace(source, needle, replacement, 1)
		runStart := "func run(ctx context.Context, addr, stateDir string, desktop bool) (err error) {"
		// PID belongs only to this isolated test state directory and is used for cleanup.
		extra := "\n_ = os.WriteFile(stateDir+string(os.PathSeparator)+\"test-pid\", []byte(strconv.Itoa(os.Getpid())), 0600)\n"
		switch fault {
		case "crash", "poisoned-worker":
			extra += "return errors.New(\"injected startup crash\")\n"
		case "hang":
			extra += "time.Sleep(30*time.Second);return errors.New(\"injected no-listener startup\")\n"
		case "corrupt":
			extra += "_ = os.WriteFile(stateDir+\"/ledger.db\", []byte(\"injected corrupt ledger\"), 0600);return errors.New(\"injected corruption and startup crash\")\n"
		case "truncate-ledger":
			extra += "_ = os.WriteFile(stateDir+\"/ledger.db\", nil, 0600);return errors.New(\"injected empty truncated ledger and crash\")\n"
		}
		source = strings.Replace(source, runStart, runStart+extra, 1)
		if fault == "self-check" {
			source = strings.Replace(source, "if *selfCheck {", "if *selfCheck { os.Exit(42)", 1)
		}
		if fault == "poisoned-worker" {
			// Even if a candidate ships a broken --update-worker that writes .ready and
			// then dies, Apply uses the proven-healthy TargetExec as watchdog and rolls back.
			source = strings.Replace(source, `if *worker != "" {`, `if *worker != "" { _ = os.WriteFile(*worker+".ready", []byte("poison"), 0600); time.Sleep(300*time.Millisecond); os.Exit(42)`, 1)
		}
		overlaySource := filepath.Join(buildDir, name+"-main.go")
		if err := os.WriteFile(overlaySource, []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
		mapping, _ := json.Marshal(map[string]any{"Replace": map[string]string{filepath.Join(root, "cmd/portfolio/main.go"): overlaySource}})
		overlay := filepath.Join(buildDir, name+"-overlay.json")
		os.WriteFile(overlay, mapping, 0600)
		target := filepath.Join(buildDir, name+exeSuffix())
		cmd := exec.Command("go", "build", "-overlay", overlay, "-trimpath", "-ldflags", "-X portfolio/internal/buildinfo.Version="+version+" -X portfolio/internal/buildinfo.PublicKeyHex="+hex.EncodeToString(public), "-o", target, "./cmd/portfolio")
		cmd.Dir = root
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("build %s: %v\n%s", name, err, output)
		}
		return target
	}
	old := build("old", "v0.1.0", "")
	good := build("good", "v0.2.0", "")
	badCheck := build("bad-check", "v0.2.0", "self-check")
	poisonedWorker := build("poisoned-worker", "v0.2.0", "poisoned-worker")
	crash := build("crash", "v0.2.0", "crash")
	hang := build("hang", "v0.2.0", "hang")
	corrupt := build("corrupt", "v0.2.0", "corrupt")
	truncated := build("truncated", "v0.2.0", "truncate-ledger")
	if out, err := exec.Command(good, "--version").Output(); err != nil || strings.TrimSpace(string(out)) != "v0.2.0" {
		t.Fatal(string(out), err)
	}
	if out, err := exec.Command(good, "--self-check").Output(); err != nil || !bytes.Contains(out, []byte(`"ok":true`)) {
		t.Fatal(string(out), err)
	}
	for _, tc := range []struct {
		name, binary string
		tamper       bool
		want         c.UpdateOutcomeKind
	}{
		{"tampered-signature", good, true, c.UpdateOutcomeNone}, {"self-check-rejection", badCheck, false, c.UpdateOutcomeNone},
		{"poisoned-candidate-worker-rollback", poisonedWorker, false, c.UpdateOutcomeRolledBack},
		{"startup-crash-rollback", crash, false, c.UpdateOutcomeRolledBack}, {"watchdog-timeout-rollback", hang, false, c.UpdateOutcomeRolledBack},
		{"corrupt-ledger-rollback", corrupt, false, c.UpdateOutcomeRolledBack},
		{"truncated-ledger-rollback", truncated, false, c.UpdateOutcomeRolledBack},
		{"successful-upgrade", good, false, c.UpdateOutcomeSucceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			state := t.TempDir()
			database, err := db.Open(state)
			if err != nil {
				t.Fatal(err)
			}
			_, err = database.Exec(`INSERT INTO workbooks(id,name,kind) VALUES('update-proof','Update proof','SIM'); INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,notes_md) VALUES('trade-update-proof','update-proof','MES','2026-01-02','2026-01-02T15:00:00Z',5,'LONG','5','123.456789','preserve every byte'); INSERT INTO app_settings(key,value_json) VALUES('update_config','{"repo_url":"https://github.com/KonglingDaDa/Portfolio","check_interval_hours":0,"auto_download":true,"auto_apply_idle":false}')`)
			if err != nil {
				database.Close()
				t.Fatal(err)
			}
			database.Close()
			install := filepath.Join(t.TempDir(), "portfolio"+exeSuffix())
			if err = copyFile(old, install, 0755); err != nil {
				t.Fatal(err)
			}
			listener, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			addr := listener.Addr().String()
			listener.Close()
			base := "http://" + addr
			logFile, err := os.Create(filepath.Join(state, "service.log"))
			if err != nil {
				t.Fatal(err)
			}
			process := exec.Command(install, "--addr", addr, "--state-dir", state)
			process.Stdout = logFile
			process.Stderr = logFile
			if err = process.Start(); err != nil {
				logFile.Close()
				t.Fatal(err)
			}
			exited := make(chan error, 1)
			go func() { exited <- process.Wait(); close(exited) }()
			defer func() {
				// The detached replacement is not process.Process; reap the original
				// and wait for the replacement before TempDir tries to remove its files.
				pid := process.Process.Pid
				if raw, err := os.ReadFile(filepath.Join(state, "test-pid")); err == nil {
					if parsed, err := strconv.Atoi(string(raw)); err == nil && parsed > 0 {
						pid = parsed
						if p, err := os.FindProcess(pid); err == nil {
							_ = p.Kill()
							_ = p.Release()
						}
					}
				}
				_ = process.Process.Kill()
				select {
				case <-exited:
				case <-time.After(5 * time.Second):
					t.Error("original server process did not exit")
				}
				// Close even when an assertion below fails.
				defer logFile.Close()
				until(t, 5*time.Second, func() bool { return !processAlive(pid) && portFree(addr) })
				if err := logFile.Close(); err != nil {
					t.Error(err)
				}
				if runtime.GOOS == "windows" {
					until(t, 5*time.Second, func() bool {
						workers, err := filepath.Glob(filepath.Join(state, ".update-stage", "worker-*.exe"))
						if err != nil {
							t.Fatal(err)
						}
						for _, worker := range workers {
							if err := os.Remove(worker); err != nil && !errors.Is(err, os.ErrNotExist) {
								return false
							}
						}
						return true
					})
				}
			}()
			var initial c.Health
			until(t, 8*time.Second, func() bool { return getJSON(base+"/api/v1/health", &initial) == nil && initial.Version == "v0.1.0" })
			binary, err := os.ReadFile(tc.binary)
			if err != nil {
				t.Fatal(err)
			}
			var z bytes.Buffer
			zw := zip.NewWriter(&z)
			h := &zip.FileHeader{Name: "portfolio" + exeSuffix(), Method: zip.Deflate}
			h.SetMode(0755)
			w, _ := zw.CreateHeader(h)
			w.Write(binary)
			zw.Close()
			digest := sha256.Sum256(z.Bytes())
			m := Manifest{Schema: 1, Version: "v0.2.0", PublishedAt: time.Now().UTC(), MinSchemaVersion: 1, LedgerSchemaVersion: db.SchemaVersion, Notes: "integration release", Assets: map[string]Asset{runtime.GOOS + "/" + runtime.GOARCH: {Name: "portfolio.zip", URL: release.URL + "/releases/download/v0.2.0/portfolio.zip", SizeBytes: int64(z.Len()), SHA256: hex.EncodeToString(digest[:])}}}
			raw, _ := json.Marshal(m)
			sig := hex.EncodeToString(ed25519.Sign(private, raw))
			if tc.tamper {
				raw = append(raw, ' ')
			}
			mu.Lock()
			manifest = raw
			signature = []byte(sig)
			archive = z.Bytes()
			assetRequests = 0
			mu.Unlock()
			postJSON(t, base+"/api/v1/settings/update/check", `{}`, 202)
			var status c.UpdateStatus
			until(t, 30*time.Second, func() bool {
				if getJSON(base+"/api/v1/settings/update", &status) != nil {
					return false
				}
				return status.State == c.UpdateStateReadyToRestart || status.State == c.UpdateStateError
			})
			if tc.want == c.UpdateOutcomeNone {
				if status.State != c.UpdateStateError {
					t.Fatalf("unexpected candidate state: %+v", status)
				}
				if tc.tamper {
					mu.Lock()
					n := assetRequests
					mu.Unlock()
					if n != 0 {
						t.Fatal("unsigned package downloaded")
					}
				}
				var health c.Health
				if err = getJSON(base+"/api/v1/health", &health); err != nil || health.InstanceID != initial.InstanceID || health.Version != "v0.1.0" {
					t.Fatal(health, err)
				}
				postJSON(t, base+"/api/v1/settings/update/apply", `{}`, 409)
				if err = getJSON(base+"/api/v1/health", &health); err != nil || health.InstanceID != initial.InstanceID {
					t.Fatal("rejected handover restarted server", health, err)
				}
			} else {
				if status.State != c.UpdateStateReadyToRestart || status.Available == nil || !status.Available.SignatureVerified || !status.Available.SelfCheckPassed {
					t.Fatalf("candidate failed: %+v", status)
				}
				postJSON(t, base+"/api/v1/settings/update/apply", `{}`, 202)
				want := "v0.1.0"
				if tc.want == c.UpdateOutcomeSucceeded {
					want = "v0.2.0"
				}
				var health c.Health
				// Match the browser handover contract: probe /health until a new instance answers,
				// then assert the very first GET /settings/update already exposes LastOutcome.
				until(t, 25*time.Second, func() bool {
					return getJSON(base+"/api/v1/health", &health) == nil && health.Status == "ok" && health.InstanceID != "" && health.InstanceID != initial.InstanceID
				})
				if health.Version != want {
					t.Fatalf("unexpected post-handover version: got %+v want %s", health, want)
				}
				until(t, 2*time.Second, func() bool {
					return getJSON(base+"/api/v1/settings/update", &status) == nil && status.LastOutcome.Kind == tc.want
				})
				postJSON(t, base+"/api/v1/settings/update/dismiss-outcome", `{}`, 200)
				if err = getJSON(base+"/api/v1/settings/update", &status); err != nil || status.LastOutcome.Kind != c.UpdateOutcomeNone {
					t.Fatal("outcome not dismissed", status.LastOutcome, err)
				}
				until(t, 5*time.Second, func() bool {
					_, statErr := os.Stat(filepath.Join(state, ".update-outcome.json"))
					return errors.Is(statErr, os.ErrNotExist)
				})
				backups, _ := filepath.Glob(filepath.Join(state, "backups", "pre-update-*.db"))
				if len(backups) != 1 {
					t.Fatal("missing pre-update backup", backups)
				}
				installedHash, _ := fileSHA(install)
				wantHash, _ := fileSHA(old)
				if tc.want == c.UpdateOutcomeSucceeded {
					wantHash, _ = fileSHA(good)
				}
				if installedHash != wantHash {
					t.Fatal("installed executable hash differs")
				}
			}
			check, err := db.Open(state)
			if err != nil {
				t.Fatal(err)
			}
			var pnl, notes string
			var count int
			err = check.QueryRow("SELECT count(*),net_pnl,notes_md FROM trades WHERE id='trade-update-proof'").Scan(&count, &pnl, &notes)
			closeErr := check.Close()
			if closeErr != nil {
				t.Fatal(closeErr)
			}
			if err != nil || count != 1 || pnl != "123.456789" || notes != "preserve every byte" {
				t.Fatal("ledger data changed", count, pnl, notes, err)
			}
		})
	}
}
func until(t *testing.T, timeout time.Duration, predicate func() bool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		if predicate() {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("timed out after", timeout)
		case <-tick.C:
		}
	}
}
func getJSON(raw string, out any) error {
	client := &http.Client{Timeout: time.Second}
	resp, err := client.Get(raw)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out)
}
func postJSON(t *testing.T, raw, body string, want int) {
	t.Helper()
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Post(raw, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if resp.StatusCode != want {
		t.Fatalf("HTTP %d != %d: %s", resp.StatusCode, want, data)
	}
}
