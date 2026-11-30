package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

func launchDesktop(ctx context.Context, url string) error {
	// URLs come from the validated IPv4 TCP listener, never arbitrary CLI text.
	launch, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	switch runtime.GOOS {
	case "darwin":
		if err := exec.CommandContext(launch, "open", "-na", "Google Chrome", "--args", "--app="+url).Run(); err != nil {
			slog.Info("Chrome app window unavailable; opening default browser", "error", err)
			return exec.CommandContext(launch, "open", url).Run()
		}
		return nil
	case "windows":
		// Edge is not normally on PATH. Launch it directly without cmd.exe so
		// the generated local URL is never interpreted by a command shell.
		for _, key := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
			if base := os.Getenv(key); filepath.IsAbs(base) {
				edge := filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe")
				info, err := os.Stat(edge)
				if err == nil && !info.IsDir() {
					return exec.CommandContext(launch, edge, "--app="+url).Run()
				}
			}
		}
		return errors.New("Microsoft Edge was not found in standard installation directories")
	default:
		return exec.CommandContext(launch, "xdg-open", url).Run()
	}
}
