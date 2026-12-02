package updater

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"time"

	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
)

type Handover struct {
	TargetExec     string `json:"target_exec"`
	Candidate      string `json:"candidate"`
	SHA256         string `json:"sha256"`
	PreviousSHA256 string `json:"previous_sha256"`
	StateDir       string `json:"state_dir"`
	Addr           string `json:"addr"`
	OldPID         int    `json:"old_pid"`
	OldInstanceID  string `json:"old_instance_id"`
	FromVersion    string `json:"from_version"`
	TargetVersion  string `json:"target_version"`
	Backup         string `json:"backup"`
	BackupSHA256   string `json:"backup_sha256"`
	SchemaVersion  int    `json:"schema_version"`
}

func nonce() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (e *Engine) Apply(ctx context.Context) (c.UpdateApplyResult, error) { return e.apply(ctx, false) }
func (e *Engine) apply(ctx context.Context, idle bool) (c.UpdateApplyResult, error) {
	var result c.UpdateApplyResult
	// Check before acquiring the gate: a long-running diagnostic HTTP request
	// must receive an immediate conflict, not silently finish then restart.
	if e.opts.HasActiveJobs != nil && e.opts.HasActiveJobs() {
		return result, errors.New("当前有正在运行的 AI 诊断任务，请等待完成或取消后再更新")
	}
	// Lock ordering is gate -> op everywhere, including request middleware.
	if !e.gate.TryLock() {
		return result, errors.New("当前有正在进行的写入请求，请稍后再更新")
	}
	defer e.gate.Unlock()
	if !e.op.TryLock() {
		return result, errors.New("update operation already in progress")
	}
	defer e.op.Unlock()
	status := e.Status()
	if e.applying || status.State != c.UpdateStateReadyToRestart || !status.CanSelfUpdate || status.Available == nil {
		return result, errors.New("没有已通过校验的可安装更新")
	}
	if e.opts.HasActiveJobs != nil && e.opts.HasActiveJobs() {
		return result, errors.New("当前有正在运行的 AI 诊断任务，请等待完成或取消后再更新")
	}
	if idle {
		e.activity.Lock()
		busy := e.activeWrites > 0 || time.Since(e.lastWrite) < 10*time.Minute
		e.activity.Unlock()
		if busy {
			return result, errors.New("application is not idle")
		}
	}
	e.mu.Lock()
	candidate, digest := e.staged, e.verifiedHash
	e.mu.Unlock()
	actual, err := fileSHA(candidate)
	if err != nil || actual != digest {
		return result, errors.New("候选程序校验失败，需重新下载")
	}
	previousHash, err := fileSHA(e.opts.TargetExec)
	if err != nil {
		return result, err
	}
	backup, err := e.backup(ctx, status.Available.Version)
	if err != nil {
		return result, err
	}
	backupHash, err := fileSHA(backup)
	if err != nil {
		return result, err
	}
	var schema int
	if err = e.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&schema); err != nil {
		return result, err
	}
	handover := Handover{TargetExec: e.opts.TargetExec, Candidate: candidate, SHA256: digest, PreviousSHA256: previousHash, StateDir: e.stateDir, Addr: e.opts.Addr, OldPID: os.Getpid(), OldInstanceID: buildinfo.InstanceID(), FromVersion: buildinfo.EffectiveVersion(), TargetVersion: status.Available.Version, Backup: backup, BackupSHA256: backupHash, SchemaVersion: schema}
	stage := filepath.Join(e.stateDir, ".update-stage")
	id := nonce()
	worker := filepath.Join(stage, "worker-"+id+exeSuffix())
	handoverPath := filepath.Join(stage, "handover-"+id+".json")
	// Always copy the currently running, proven-healthy executable as the rescue
	// watchdog so a faulty candidate can never destroy its own rollback supervisor.
	if err = copyFile(e.opts.TargetExec, worker, 0700); err != nil {
		return result, err
	}
	hash, err := fileSHA(worker)
	if err != nil || hash != previousHash {
		_ = os.Remove(worker)
		return result, errors.New("update worker hash mismatch")
	}
	if err = saveJSON(handoverPath, handover); err != nil {
		_ = os.Remove(worker)
		return result, err
	}
	cmd := exec.Command(worker, "--update-worker", handoverPath)
	cmd.Env = cleanEnv()
	cmd.Dir = e.stateDir
	detach(cmd)
	if err = cmd.Start(); err != nil {
		_ = os.Remove(worker)
		_ = os.Remove(handoverPath)
		return result, errors.New("cannot start update worker")
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait(); close(exited) }()
	if err = waitWorkerReady(ctx, handoverPath+".ready", handover.OldInstanceID, exited); err != nil {
		_ = cmd.Process.Kill()
		select {
		case <-exited:
		case <-time.After(3 * time.Second):
		}
		_ = os.Remove(worker)
		_ = os.Remove(handoverPath)
		_ = os.Remove(handoverPath + ".ready")
		return result, err
	}
	_ = os.Remove(handoverPath + ".ready")
	e.applying = true
	e.setState(c.UpdateStateApplying)
	result = c.UpdateApplyResult{Applying: true, TargetVersion: handover.TargetVersion, OldInstanceID: handover.OldInstanceID, PreBackupPath: backup}
	time.AfterFunc(150*time.Millisecond, e.opts.Shutdown)
	return result, nil
}
func waitWorkerReady(ctx context.Context, name, instance string, exited <-chan error) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return errors.New("update worker did not acknowledge handover")
		case <-exited:
			return errors.New("update worker exited before handover")
		case <-tick.C:
			if raw, err := os.ReadFile(name); err == nil && string(raw) == instance {
				return nil
			}
		}
	}
}

func (e *Engine) backup(ctx context.Context, next string) (string, error) {
	dir := filepath.Join(e.stateDir, "backups")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0700); err != nil {
		return "", err
	}
	name := filepath.Join(dir, fmt.Sprintf("pre-update-%s-to-%s-%s.db", safeVersion(buildinfo.EffectiveVersion()), safeVersion(next), time.Now().UTC().Format("20060102T150405.000000000Z")))
	// Precreate with 0600. VACUUM INTO permits an existing empty file.
	f, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	if err = f.Close(); err != nil {
		return "", err
	}
	if _, err = e.db.ExecContext(ctx, "VACUUM INTO ?", name); err != nil {
		_ = os.Remove(name)
		return "", err
	}
	files, err := filepath.Glob(filepath.Join(dir, "pre-update-*.db"))
	if err != nil {
		return "", err
	}
	sort.Slice(files, func(i, j int) bool {
		a, ea := os.Stat(files[i])
		b, eb := os.Stat(files[j])
		if ea != nil || eb != nil {
			return files[i] < files[j]
		}
		return a.ModTime().After(b.ModTime())
	})
	for _, old := range files[min(5, len(files)):] {
		if err = os.Remove(old); err != nil {
			return "", err
		}
	}
	return name, nil
}
