package updater

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func fileSHA(name string) (string, error) {
	f, err := os.Open(name)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	err = errors.Join(err, f.Close())
	return hex.EncodeToString(h.Sum(nil)), err
}
func copyFile(src, dst string, mode os.FileMode) (err error) {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	return errors.Join(err, out.Close())
}

type progressWriter struct{ e *Engine }

func (p progressWriter) Write(b []byte) (int, error) {
	p.e.downloaded.Add(int64(len(b)))
	return len(b), nil
}

func (e *Engine) stage(ctx context.Context, m *Manifest, a Asset, downloadURL, token string) (err error) {
	root := filepath.Join(e.stateDir, ".update-stage")
	if err = os.MkdirAll(root, 0700); err != nil {
		return err
	}
	if err = os.Chmod(root, 0700); err != nil {
		return err
	}
	dir := filepath.Join(root, m.Version)
	if err = os.RemoveAll(dir); err != nil {
		return err
	}
	if err = os.Mkdir(dir, 0700); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = os.RemoveAll(dir)
		}
	}()
	e.setState(c.UpdateStateDownloading)
	e.downloaded.Store(0)
	e.total.Store(a.SizeBytes)
	resp, err := e.request(ctx, downloadURL, token, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return errors.New("unexpected download response")
	}
	if resp.ContentLength >= 0 && resp.ContentLength != a.SizeBytes {
		return errors.New("release size mismatch")
	}
	archive := filepath.Join(dir, "package.zip")
	out, err := os.OpenFile(archive, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, hash, progressWriter{e}), io.LimitReader(resp.Body, a.SizeBytes+1))
	err = errors.Join(err, out.Close())
	if err != nil {
		return err
	}
	if n != a.SizeBytes || !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), a.SHA256) {
		return errors.New("release size or SHA-256 mismatch")
	}
	e.setState(c.UpdateStateVerifying)
	executable, err := extractExecutable(archive, dir, runtime.GOOS)
	if err != nil {
		return err
	}
	digest, err := fileSHA(executable)
	if err != nil {
		return err
	}
	if err = checkExecutable(ctx, executable, m.Version); err != nil {
		return err
	}
	// Catch accidental mutation while the candidate was running its self-check.
	after, err := fileSHA(executable)
	if err != nil || after != digest {
		return errors.New("candidate changed during self-check")
	}
	e.mu.Lock()
	e.staged = executable
	e.verifiedHash = digest
	e.status.State = c.UpdateStateReadyToRestart
	e.status.Available.SelfCheckPassed = true
	e.mu.Unlock()
	return nil
}
func extractExecutable(archive, dir, platform string) (string, error) {
	zr, err := zip.OpenReader(archive)
	if err != nil {
		return "", err
	}
	defer zr.Close()
	if len(zr.File) > 64 {
		return "", errors.New("ZIP has too many entries")
	}
	var total uint64
	seen := map[string]bool{}
	candidate := ""
	for _, f := range zr.File {
		name := f.Name
		clean := strings.TrimSuffix(name, "/")
		if name == "" || strings.ContainsAny(name, "\\\x00:") || strings.HasPrefix(name, "/") || path.Clean(clean) != clean || clean == "." || strings.HasPrefix(clean, "../") || strings.Contains("/"+clean+"/", "/../") || seen[clean] {
			return "", errors.New("unsafe ZIP path")
		}
		seen[clean] = true
		if f.Mode().IsDir() && f.Mode().Type() == os.ModeDir {
			if f.UncompressedSize64 != 0 {
				return "", errors.New("ZIP directory contains data")
			}
			continue
		}
		if !f.Mode().IsRegular() {
			return "", errors.New("ZIP links and special files are forbidden")
		}
		if f.UncompressedSize64 > uint64(maxPackageBytes) || total > uint64(maxPackageBytes)-f.UncompressedSize64 {
			return "", errors.New("ZIP expands beyond size limit")
		}
		total += f.UncompressedSize64
		match := platform == "windows" && name == "portfolio.exe" || platform == "linux" && name == "portfolio" || platform == "darwin" && (name == "portfolio" || name == "Portfolio.app/Contents/MacOS/portfolio-service")
		if match {
			if candidate != "" {
				return "", errors.New("ambiguous ZIP executable")
			}
			candidate = name
		}
	}
	if candidate == "" {
		return "", errors.New("platform executable missing from ZIP")
	}
	// Validate every entry's stream and CRC; extract only the executable. Bundle
	// resources/launchers are stable, and code/resources are embedded in the service.
	target := filepath.Join(dir, "candidate"+exeSuffix())
	for _, f := range zr.File {
		if f.Mode().IsDir() {
			continue
		}
		r, err := f.Open()
		if err != nil {
			return "", err
		}
		var out *os.File
		var w io.Writer = io.Discard
		if f.Name == candidate {
			out, err = os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
			if err != nil {
				r.Close()
				return "", err
			}
			w = out
		}
		n, err := io.Copy(w, io.LimitReader(r, int64(f.UncompressedSize64)+1))
		err = errors.Join(err, r.Close())
		if out != nil {
			err = errors.Join(err, out.Close())
		}
		if err != nil {
			return "", err
		}
		if uint64(n) != f.UncompressedSize64 {
			return "", errors.New("ZIP entry size mismatch")
		}
	}
	return target, nil
}
func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}
func cleanEnv() []string {
	env := []string{"PATH=" + os.Getenv("PATH")}
	for _, k := range []string{"SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR"} {
		if v := os.Getenv(k); v != "" {
			env = append(env, k+"="+v)
		}
	}
	return env
}

type boundedOutput struct{ b []byte }

func (b *boundedOutput) Write(p []byte) (int, error) {
	if len(b.b)+len(p) > 4096 {
		return 0, errors.New("self-check output exceeds limit")
	}
	b.b = append(b.b, p...)
	return len(p), nil
}
func checkExecutable(ctx context.Context, name, version string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, "--self-check")
	// Bound pipe draining too, even if a broken candidate spawns a descendant.
	cmd.WaitDelay = 100 * time.Millisecond
	cmd.Env = cleanEnv()
	cmd.Dir = filepath.Dir(name)
	var stdout boundedOutput
	cmd.Stdout = &stdout
	cmd.Stderr = io.Discard
	if err := cmd.Run(); err != nil {
		return errors.New("candidate self-check failed or timed out")
	}
	var result struct {
		OK      bool   `json:"ok"`
		Version string `json:"version"`
	}
	if err := strictJSON(stdout.b, &result); err != nil || !result.OK || result.Version != version {
		return errors.New("candidate self-check version mismatch")
	}
	return nil
}
