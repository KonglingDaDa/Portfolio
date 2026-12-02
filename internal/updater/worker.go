package updater

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	_ "modernc.org/sqlite"
	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
)

func RunWorker(handoverPath string) (err error) {
	raw, err := os.ReadFile(handoverPath)
	if err != nil {
		return err
	}
	if len(raw) > 16384 {
		return errors.New("handover too large")
	}
	var h Handover
	if err = strictJSON(raw, &h); err != nil {
		return err
	}
	if err = validateHandover(h, handoverPath); err != nil {
		return err
	}
	outcomePath := filepath.Join(h.StateDir, ".update-outcome.json")
	outcome := c.UpdateOutcome{Kind: c.UpdateOutcomeFailed, FromVersion: h.FromVersion, TargetVersion: h.TargetVersion}
	writeOutcome := func(o c.UpdateOutcome) error {
		now := time.Now().UTC()
		o.CompletedAt = &now
		return saveJSON(outcomePath, o)
	}
	defer func() {
		if err != nil {
			outcome.Kind = c.UpdateOutcomeFailed
			outcome.Message = err.Error()
		}
		err = errors.Join(err, writeOutcome(outcome))
	}()
	for name, digest := range map[string]string{h.Candidate: h.SHA256, h.TargetExec: h.PreviousSHA256, h.Backup: h.BackupSHA256} {
		if err = verifyFile(name, digest); err != nil {
			return err
		}
	}
	if !ledgerIntactReadOnly(h.Backup, h.SchemaVersion) {
		return errors.New("pre-update ledger backup failed read-only verification")
	}
	if err = writeAtomic(handoverPath+".ready", []byte(h.OldInstanceID), 0600); err != nil {
		return err
	}
	defer os.Remove(handoverPath + ".ready")
	// Step 1: wait for the retiring process to exit. If it never exits, leave it
	// untouched rather than racing a second process onto its SQLite WAL or port.
	pidDeadline := time.Now().Add(10 * time.Second)
	for processAlive(h.OldPID) {
		if time.Now().After(pidDeadline) {
			return errors.New("旧服务进程未在 10 秒内退出，已取消替换并保持原进程")
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Step 2: OldPID has exited, so nobody is serving until we start either the
	// candidate or the previous executable. Arm pre-swap recovery BEFORE port wait.
	preSwap := true
	defer func() {
		if err == nil || !preSwap {
			return
		}
		cause := err
		if verifyFile(h.TargetExec, h.PreviousSHA256) != nil {
			return
		}
		if !ledgerIntactReadOnly(filepath.Join(h.StateDir, "ledger.db"), h.SchemaVersion) {
			if restoreErr := restorePreUpdateLedger(h); restoreErr != nil {
				err = errors.Join(err, restoreErr)
				return
			}
		}
		reason := "更新交接前失败，已恢复旧版：" + cause.Error()
		outcome.Kind = c.UpdateOutcomeRolledBack
		outcome.Message = reason
		_ = writeOutcome(outcome)
		if restartErr := restartServiceWithRetry(h, h.FromVersion); restartErr != nil {
			err = errors.Join(err, restartErr)
			return
		}
		err = nil
	}()
	portDeadline := time.Now().Add(8 * time.Second)
	for !portFree(h.Addr) {
		if time.Now().After(portDeadline) {
			return errors.New("监听端口在旧进程退出后仍被占用")
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err = verifyFile(h.Candidate, h.SHA256); err != nil {
		return err
	}
	if err = verifyFile(h.TargetExec, h.PreviousSHA256); err != nil {
		return err
	}
	prev := h.TargetExec + ".prev"
	if _, statErr := os.Lstat(prev); statErr == nil {
		if err = os.Remove(prev); err != nil {
			return err
		}
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return statErr
	}
	if err = os.Rename(h.TargetExec, prev); err != nil {
		return fmt.Errorf("preserve previous executable: %w", err)
	}
	preSwap = false
	installed := false
	candidateStarted := false
	var child *exec.Cmd
	var exited <-chan error
	installErr := installCandidate(h.Candidate, h.TargetExec, h.SHA256)
	if installErr == nil {
		installed = true
		child, exited, installErr = startService(h)
		if installErr == nil {
			candidateStarted = true
			installErr = waitHealthy(h, h.TargetVersion, exited, 8*time.Second)
		}
	}
	if installErr == nil {
		outcome.Kind = c.UpdateOutcomeSucceeded
		outcome.Message = "更新成功"
		_ = writeOutcome(outcome)
		// Only remove this candidate, never another in-flight update directory.
		if err = os.RemoveAll(filepath.Dir(h.Candidate)); err != nil {
			return err
		}
		_ = os.Remove(handoverPath)
		removeWorkerExecutable(h.StateDir)
		return nil
	}
	// Wait for termination before touching either the executable or SQLite WAL.
	if child != nil && child.Process != nil {
		if killErr := terminateChild(child, exited, 5*time.Second); killErr != nil {
			return killErr
		}
	}
	if installed {
		if err = os.Remove(h.TargetExec); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err = os.Rename(prev, h.TargetExec); err != nil {
		return fmt.Errorf("restore previous executable: %w", err)
	}
	if err = verifyFile(h.TargetExec, h.PreviousSHA256); err != nil {
		return err
	}
	// Whenever the failed candidate ran, restore the pre-update snapshot unconditionally:
	// Apply blocked all user writes before creating the snapshot, and the failed candidate
	// may have truncated, deleted, partially migrated, or dirtied ledger.db / WAL.
	if candidateStarted || !ledgerIntactReadOnly(filepath.Join(h.StateDir, "ledger.db"), h.SchemaVersion) {
		if err = restorePreUpdateLedger(h); err != nil {
			return err
		}
	}
	reason := "新版启动失败，已恢复旧版：" + installErr.Error()
	outcome.Kind = c.UpdateOutcomeRolledBack
	outcome.Message = reason
	// Persist ROLLED_BACK before restarting the old service so the browser's very
	// first GET /settings/update after /health comes up already carries the reason.
	_ = writeOutcome(outcome)
	if err = restartServiceWithRetry(h, h.FromVersion); err != nil {
		return fmt.Errorf("previous service did not recover: %w", err)
	}
	_ = os.Remove(handoverPath)
	_ = os.RemoveAll(filepath.Dir(h.Candidate))
	removeWorkerExecutable(h.StateDir)
	return nil
}

func terminateChild(child *exec.Cmd, exited <-chan error, timeout time.Duration) error {
	select {
	case <-exited:
		return nil
	default:
	}
	if killErr := child.Process.Kill(); killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
		return fmt.Errorf("cannot terminate failed candidate: %w", killErr)
	}
	select {
	case <-exited:
		return nil
	case <-time.After(timeout):
		return errors.New("failed candidate did not exit; rollback stopped to protect ledger")
	}
}

func restartServiceWithRetry(h Handover, version string) error {
	backoffs := []time.Duration{0, 250 * time.Millisecond, 600 * time.Millisecond, 1200 * time.Millisecond, 2000 * time.Millisecond}
	var lastErr error
	for attempt, delay := range backoffs {
		if delay > 0 {
			time.Sleep(delay)
		}
		waitEnd := time.Now().Add(1200 * time.Millisecond)
		for !portFree(h.Addr) && time.Now().Before(waitEnd) {
			time.Sleep(50 * time.Millisecond)
		}
		// Always attempt startService even if portFree was false so the target
		// binary itself attempts binding and surfaces an actionable error.
		child, exited, startErr := startService(h)
		if startErr != nil {
			lastErr = fmt.Errorf("attempt %d start: %w", attempt+1, startErr)
			continue
		}
		healthErr := waitHealthy(h, version, exited, 6*time.Second)
		if healthErr == nil {
			return nil
		}
		lastErr = fmt.Errorf("attempt %d health: %w", attempt+1, healthErr)
		if child != nil && child.Process != nil {
			_ = terminateChild(child, exited, 2*time.Second)
		}
	}
	return lastErr
}

// The new service retries cleanup because Windows cannot unlink a running
// worker image. The operation lock protects a not-yet-started worker copy.
func (e *Engine) cleanupWorkers() {
	if !e.op.TryLock() {
		return
	}
	defer e.op.Unlock()
	files, err := filepath.Glob(filepath.Join(e.stateDir, ".update-stage", "worker-*"+exeSuffix()))
	if err != nil {
		return
	}
	for _, name := range files {
		info, err := os.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || time.Since(info.ModTime()) < 30*time.Second {
			continue
		}
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Debug("update worker cleanup deferred", "error", err)
		}
	}
}

func removeWorkerExecutable(stateDir string) {
	name, err := os.Executable()
	if err == nil && filepath.Dir(name) == filepath.Join(stateDir, ".update-stage") && strings.HasPrefix(filepath.Base(name), "worker-") {
		// Unix permits deleting the executing file. The new server retries on
		// Windows after the OS releases the worker's image handle.
		_ = os.Remove(name)
	}
}

func validateHandover(h Handover, name string) error {
	for _, p := range []string{h.TargetExec, h.Candidate, h.StateDir, h.Backup, name} {
		if !filepath.IsAbs(p) || filepath.Clean(p) != p {
			return errors.New("handover paths must be absolute and clean")
		}
	}
	if filepath.Dir(name) != filepath.Join(h.StateDir, ".update-stage") || filepath.Dir(filepath.Dir(h.Candidate)) != filepath.Join(h.StateDir, ".update-stage") || filepath.Dir(h.Backup) != filepath.Join(h.StateDir, "backups") {
		return errors.New("handover paths escape staging directories")
	}
	for _, v := range []string{h.FromVersion, h.TargetVersion} {
		parsed, err := buildinfo.ParseSemVer(v)
		if err != nil || parsed.String() != v {
			return errors.New("invalid handover version")
		}
	}
	host, port, err := net.SplitHostPort(h.Addr)
	if err != nil || host != "127.0.0.1" || port == "" || port == "0" || h.OldPID <= 0 || h.OldInstanceID == "" || h.SchemaVersion < 1 {
		return errors.New("invalid handover process metadata")
	}
	return nil
}

func verifyFile(name, want string) error {
	st, err := os.Lstat(name)
	if err != nil || !st.Mode().IsRegular() {
		return errors.New("update file must be regular")
	}
	hash, err := fileSHA(name)
	if err != nil || hash != want || len(want) != 64 {
		return errors.New("update file integrity check failed")
	}
	return nil
}

func portFree(addr string) bool {
	l, err := net.Listen("tcp4", addr)
	if err != nil {
		return false
	}
	return l.Close() == nil
}

func installCandidate(src, target, digest string) error {
	tmp := filepath.Join(filepath.Dir(target), ".portfolio-install-"+nonce()+exeSuffix())
	defer os.Remove(tmp)
	if err := copyFile(src, tmp, 0755); err != nil {
		return err
	}
	if err := verifyFile(tmp, digest); err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		if tool, err := exec.LookPath("xattr"); err == nil {
			cmd := exec.Command(tool, "-d", "com.apple.quarantine", tmp)
			cmd.Stdout = io.Discard
			cmd.Stderr = io.Discard
			_ = cmd.Run()
		}
	}
	return os.Rename(tmp, target)
}

func startService(h Handover) (*exec.Cmd, <-chan error, error) {
	cmd := exec.Command(h.TargetExec, "--addr", h.Addr, "--state-dir", h.StateDir)
	cmd.Dir = filepath.Dir(h.TargetExec)
	cmd.Env = cleanEnv()
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return nil, nil, err
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait(); close(exited) }()
	return cmd, exited, nil
}

func waitHealthy(h Handover, version string, exited <-chan error, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	client := &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 300 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	defer client.CloseIdleConnections()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-exited:
			return errors.New("service exited before health confirmation")
		case <-ctx.Done():
			return errors.New("service health check timed out")
		case <-tick.C:
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+h.Addr+c.APIPrefix+"/health", nil)
			resp, err := client.Do(req)
			if err != nil {
				continue
			}
			var health c.Health
			decodeErr := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&health)
			resp.Body.Close()
			if resp.StatusCode == 200 && decodeErr == nil && health.Status == "ok" && health.Version == version && health.InstanceID != "" && health.InstanceID != h.OldInstanceID {
				return nil
			}
		}
	}
}

func sqliteReadOnlyURI(filePath string) string {
	abs, err := filepath.Abs(filePath)
	if err == nil {
		filePath = abs
	}
	slashed := filepath.ToSlash(filePath)
	if runtime.GOOS == "windows" && filepath.VolumeName(filePath) != "" && !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	u := url.URL{Scheme: "file", Path: slashed}
	q := u.Query()
	q.Set("mode", "ro")
	q.Add("_pragma", "busy_timeout(2000)")
	u.RawQuery = q.Encode()
	return u.String()
}

// ledgerIntactReadOnly inspects an existing SQLite file strictly with mode=ro,
// never creating, migrating, or seeding an empty or truncated file.
func ledgerIntactReadOnly(filePath string, expectedSchema int) bool {
	st, err := os.Lstat(filePath)
	if err != nil || !st.Mode().IsRegular() || st.Size() == 0 {
		return false
	}
	ro, err := sql.Open("sqlite", sqliteReadOnlyURI(filePath))
	if err != nil {
		return false
	}
	defer ro.Close()
	var check string
	var version, tables int
	if ro.QueryRow("PRAGMA quick_check").Scan(&check) != nil || strings.TrimSpace(check) != "ok" {
		return false
	}
	if ro.QueryRow("PRAGMA user_version").Scan(&version) != nil || version != expectedSchema {
		return false
	}
	if ro.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='workbooks'").Scan(&tables) != nil || tables != 1 {
		return false
	}
	return true
}

func restorePreUpdateLedger(h Handover) error {
	if err := verifyFile(h.Backup, h.BackupSHA256); err != nil {
		return err
	}
	if !ledgerIntactReadOnly(h.Backup, h.SchemaVersion) {
		return errors.New("pre-update backup ledger failed read-only integrity check")
	}
	target := filepath.Join(h.StateDir, "ledger.db")
	tmp := target + ".restore-" + nonce()
	defer os.Remove(tmp)
	if err := copyFile(h.Backup, tmp, 0600); err != nil {
		return err
	}
	if err := verifyFile(tmp, h.BackupSHA256); err != nil {
		return err
	}
	// Quarantine failed bytes and WAL/SHM sidecars so stale WAL frames can never merge into the restored backup.
	quarantineID := nonce()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if _, err := os.Lstat(target + suffix); err == nil {
			if err := os.Rename(target+suffix, target+".failed-"+quarantineID+suffix); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := os.Rename(tmp, target); err != nil {
		return err
	}
	if !ledgerIntactReadOnly(target, h.SchemaVersion) {
		return errors.New("restored pre-update ledger is corrupt")
	}
	return nil
}
