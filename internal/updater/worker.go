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
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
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
	outcome := c.UpdateOutcome{Kind: c.UpdateOutcomeFailed, FromVersion: h.FromVersion, TargetVersion: h.TargetVersion}
	defer func() {
		now := time.Now().UTC()
		outcome.CompletedAt = &now
		if err != nil {
			outcome.Message = err.Error()
		}
		err = errors.Join(err, saveJSON(filepath.Join(h.StateDir, ".update-outcome.json"), outcome))
	}()
	for name, digest := range map[string]string{h.Candidate: h.SHA256, h.TargetExec: h.PreviousSHA256, h.Backup: h.BackupSHA256} {
		if err = verifyFile(name, digest); err != nil {
			return err
		}
	}
	if err = writeAtomic(handoverPath+".ready", []byte(h.OldInstanceID), 0600); err != nil {
		return err
	}
	defer os.Remove(handoverPath + ".ready")
	// Both conditions must hold. A released socket alone does not prove SQLite
	// has closed; a recycled/occupied socket must never be treated as ready.
	deadline := time.Now().Add(10 * time.Second)
	for processAlive(h.OldPID) || !portFree(h.Addr) {
		if time.Now().After(deadline) {
			return errors.New("old process did not release the service within 10 seconds")
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Before the swap, every failure can still restart the untouched old binary.
	preSwap := true
	defer func() {
		if err == nil || !preSwap {
			return
		}
		cause := err
		if verifyFile(h.TargetExec, h.PreviousSHA256) != nil {
			return
		}
		_, exited, restartErr := startService(h)
		if restartErr == nil {
			restartErr = waitHealthy(h, h.FromVersion, exited, 8*time.Second)
		}
		if restartErr != nil {
			err = errors.Join(err, restartErr)
			return
		}
		outcome.Kind = c.UpdateOutcomeRolledBack
		outcome.Message = "更新交接失败，已恢复旧版：" + cause.Error()
		err = nil
	}()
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
	var child *exec.Cmd
	var exited <-chan error
	installErr := installCandidate(h.Candidate, h.TargetExec, h.SHA256)
	if installErr == nil {
		installed = true
		child, exited, installErr = startService(h)
		if installErr == nil {
			installErr = waitHealthy(h, h.TargetVersion, exited, 8*time.Second)
		}
	}
	if installErr == nil {
		outcome.Kind = c.UpdateOutcomeSucceeded
		outcome.Message = "更新成功"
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
		select {
		case <-exited:
		default:
			if killErr := child.Process.Kill(); killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
				return fmt.Errorf("cannot terminate failed candidate: %w", killErr)
			}
			select {
			case <-exited:
			case <-time.After(5 * time.Second):
				return errors.New("failed candidate did not exit; rollback stopped to protect ledger")
			}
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
	if err = ensureRollbackLedger(h); err != nil {
		return err
	}
	_, oldExited, err := startService(h)
	if err != nil {
		return fmt.Errorf("restart previous service: %w", err)
	}
	if err = waitHealthy(h, h.FromVersion, oldExited, 8*time.Second); err != nil {
		return fmt.Errorf("previous service did not recover: %w", err)
	}
	outcome.Kind = c.UpdateOutcomeRolledBack
	outcome.Message = "新版启动失败，已恢复旧版：" + installErr.Error()
	_ = os.Remove(handoverPath)
	_ = os.RemoveAll(filepath.Dir(h.Candidate))
	removeWorkerExecutable(h.StateDir)
	return nil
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
	tick := time.NewTicker(75 * time.Millisecond)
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
func ensureRollbackLedger(h Handover) error {
	// Open with the old schema contract. Candidate migrations can make a healthy
	// ledger unreadable by the previous executable and require restoring backup.
	ledger, err := db.Open(h.StateDir)
	healthy := false
	if err == nil {
		var check string
		var version int
		checkErr := ledger.QueryRow("PRAGMA quick_check").Scan(&check)
		versionErr := ledger.QueryRow("PRAGMA user_version").Scan(&version)
		closeErr := ledger.Close()
		healthy = checkErr == nil && versionErr == nil && closeErr == nil && check == "ok" && version == h.SchemaVersion
	}
	if healthy {
		return nil
	}
	if err = verifyFile(h.Backup, h.BackupSHA256); err != nil {
		return err
	}
	target := filepath.Join(h.StateDir, "ledger.db")
	// Quarantine failed bytes for diagnosis; never merge stale WAL into backup.
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if _, err = os.Lstat(target + suffix); err == nil {
			if err = os.Rename(target+suffix, target+".failed-"+nonce()+suffix); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err = copyFile(h.Backup, target, 0600); err != nil {
		return err
	}
	// A raw integrity check does not migrate the restored old-version snapshot.
	uri := "file:" + filepath.ToSlash(target) + "?mode=ro"
	restored, err := sql.Open("sqlite", uri)
	if err != nil {
		return err
	}
	defer restored.Close()
	var result string
	if err = restored.QueryRow("PRAGMA quick_check").Scan(&result); err != nil {
		return err
	}
	if strings.TrimSpace(result) != "ok" {
		return errors.New("restored pre-update ledger is corrupt")
	}
	return nil
}
