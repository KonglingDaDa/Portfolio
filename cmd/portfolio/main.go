package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"portfolio/internal/db"
	"portfolio/internal/server"
	_ "time/tzdata" // America/New_York is available on Windows and minimal installations.
)

func main() {
	stateDefault := os.Getenv("PORTFOLIO_STATE_DIR")
	if stateDefault == "" {
		stateDefault = "./state"
	}
	addr := flag.String("addr", "127.0.0.1:8791", "HTTP address (127.0.0.1 only)")
	stateDir := flag.String("state-dir", stateDefault, "directory for the SQLite ledger and attachments")
	desktop := flag.Bool("desktop", false, "open the local dashboard in a desktop browser window")
	flag.Parse()
	if flag.NArg() != 0 {
		slog.Error("unexpected positional arguments")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, *addr, *stateDir, *desktop); err != nil {
		slog.Error("portfolio stopped", "error", err)
		os.Exit(1)
	}
}

func validateAddr(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil || host != "127.0.0.1" {
		return errors.New("--addr must bind to 127.0.0.1:<port>")
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || strconv.FormatUint(n, 10) != port {
		return errors.New("--addr requires a numeric port between 0 and 65535")
	}
	return nil
}

func run(ctx context.Context, addr, stateDir string, desktop bool) (err error) {
	if err := validateAddr(addr); err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", addr)
	if err != nil {
		return fmt.Errorf("bind local service: %w", err)
	}
	database, err := db.Open(stateDir)
	if err != nil {
		return errors.Join(err, listener.Close())
	}
	defer func() { err = errors.Join(err, database.Close()) }()
	routerHandler, closeRouter, err := server.NewRouterWithCleanup(database, stateDir)
	if err != nil {
		return errors.Join(err, listener.Close())
	}
	defer func() { err = errors.Join(err, closeRouter()) }()
	httpServer := &http.Server{
		Handler:           routerHandler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	served := make(chan error, 1)
	go func() { served <- httpServer.Serve(listener) }()
	localURL := "http://" + listener.Addr().String()
	slog.Info("Portfolio ready", "url", localURL)
	if desktop {
		go func() {
			if err := launchDesktop(ctx, localURL); err != nil {
				slog.Warn("desktop launch failed; open local URL manually", "url", localURL, "error", err)
			}
		}()
	}
	select {
	case err := <-served:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdown); err != nil {
			return errors.Join(err, httpServer.Close())
		}
		return nil
	}
}
