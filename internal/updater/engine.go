package updater

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
)

type Options struct {
	TargetExec    string
	Addr          string
	Shutdown      func()
	HasActiveJobs func() bool
}
type Option func(*Engine) error

// WithTestSource is deliberately a Go-only option; there is no CLI, environment,
// configuration or HTTP bypass of the production network policy.
func WithTestSource(raw string, key ed25519.PublicKey) Option {
	return func(e *Engine) error {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.Path != "" || u.RawQuery != "" || u.User != nil || len(key) != ed25519.PublicKeySize {
			return errors.New("test source requires http://127.0.0.1:<port> and a public key")
		}
		e.testSource = raw
		e.publicKey = append(ed25519.PublicKey(nil), key...)
		return nil
	}
}

type Engine struct {
	db                                  *sql.DB
	stateDir                            string
	opts                                Options
	publicKey                           ed25519.PublicKey
	testSource                          string
	client                              *http.Client
	op                                  sync.Mutex
	mu                                  sync.Mutex
	status                              c.UpdateStatus
	staged, verifiedHash, etag, etagURL string
	cached                              *Manifest
	downloaded, total                   atomic.Int64
	// Writers hold a shared gate for their entire request, including AI job
	// registration. Apply holds the exclusive gate before its active-job check.
	gate         sync.RWMutex
	applying     bool
	lastWrite    time.Time
	activeWrites int
	activity     sync.Mutex
	reschedule   chan struct{}
	ctx          context.Context
	cancel       context.CancelFunc
	wg           sync.WaitGroup
}

func New(database *sql.DB, stateDir string, opts Options, extra ...Option) (*Engine, error) {
	abs, err := filepath.Abs(stateDir)
	if err != nil {
		return nil, err
	}
	key, err := buildinfo.PublicKey()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	e := &Engine{db: database, stateDir: abs, opts: opts, publicKey: key, reschedule: make(chan struct{}, 1), ctx: ctx, cancel: cancel, lastWrite: time.Now()}
	for _, o := range extra {
		if err = o(e); err != nil {
			cancel()
			return nil, err
		}
	}
	cfg, err := ReadConfig(ctx, database)
	if err != nil {
		cancel()
		return nil, err
	}
	e.status = c.UpdateStatus{CurrentVersion: buildinfo.EffectiveVersion(), InstanceID: buildinfo.InstanceID(), Platform: runtime.GOOS, Arch: runtime.GOARCH, State: c.UpdateStateIdle, Config: e.configView(cfg), LastOutcome: c.UpdateOutcome{Kind: c.UpdateOutcomeNone}}
	if opts.TargetExec != "" && opts.Shutdown != nil {
		host, port, err := net.SplitHostPort(opts.Addr)
		if err != nil || host != "127.0.0.1" || port == "0" {
			cancel()
			return nil, errors.New("updater requires a bound loopback address")
		}
		e.opts.TargetExec, err = filepath.Abs(opts.TargetExec)
		if err != nil {
			cancel()
			return nil, err
		}
		e.status.CanSelfUpdate = true
	} else {
		e.status.DisabledReason = "此服务未启用独立进程更新交接"
	}
	e.client = e.newClient()
	if raw, err := os.ReadFile(filepath.Join(abs, ".update-outcome.json")); err == nil {
		if err = strictJSON(raw, &e.status.LastOutcome); err != nil {
			cancel()
			return nil, errors.New("invalid persisted update outcome")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		cancel()
		return nil, err
	}
	return e, nil
}
func (e *Engine) Start()       { e.wg.Add(1); go func() { defer e.wg.Done(); e.schedule() }() }
func (e *Engine) Close() error { e.cancel(); e.wg.Wait(); e.client.CloseIdleConnections(); return nil }
func (e *Engine) Status() c.UpdateStatus {
	e.mu.Lock()
	defer e.mu.Unlock()
	v := e.status
	// The worker writes its outcome after the new router has already started.
	// Read the atomic file here so success/rollback is visible without another restart.
	if raw, err := os.ReadFile(filepath.Join(e.stateDir, ".update-outcome.json")); err == nil {
		if len(raw) > 16384 || strictJSON(raw, &v.LastOutcome) != nil {
			v.LastError = "invalid persisted update outcome"
		}
	} else if errors.Is(err, os.ErrNotExist) {
		v.LastOutcome = c.UpdateOutcome{Kind: c.UpdateOutcomeNone}
	}
	if v.Available != nil {
		r := *v.Available
		v.Available = &r
	}
	v.DownloadedBytes = e.downloaded.Load()
	v.TotalBytes = e.total.Load()
	return v
}
func (e *Engine) setState(s c.UpdateState) { e.mu.Lock(); e.status.State = s; e.mu.Unlock() }
func (e *Engine) fail(err error) {
	e.mu.Lock()
	e.status.State = c.UpdateStateError
	e.status.LastError = err.Error()
	e.mu.Unlock()
}
func (e *Engine) Check(ctx context.Context, download *bool) error {
	if !e.op.TryLock() {
		return errors.New("update operation already in progress")
	}
	defer e.op.Unlock()
	if e.Status().State == c.UpdateStateApplying {
		return errors.New("update is applying")
	}
	cfg, err := ReadConfig(ctx, e.db)
	if err != nil {
		e.fail(err)
		return err
	}
	token, err := e.token()
	if err != nil {
		e.fail(err)
		return err
	}
	e.mu.Lock()
	e.status.State = c.UpdateStateChecking
	e.status.LastError = ""
	e.status.Available = nil
	e.staged = ""
	e.verifiedHash = ""
	e.status.Config = e.configView(cfg)
	now := time.Now().UTC()
	e.status.LastCheckedAt = &now
	e.mu.Unlock()
	e.downloaded.Store(0)
	e.total.Store(0)
	m, private, err := e.latest(ctx, cfg, token)
	if err != nil {
		e.fail(err)
		return err
	}
	// A cached signature does not cache ledger compatibility across restore.
	if err = e.validateManifest(ctx, m, cfg); err != nil {
		e.fail(err)
		return err
	}
	current, err := buildinfo.ParseSemVer(buildinfo.EffectiveVersion())
	if err != nil {
		e.fail(err)
		return err
	}
	next, _ := buildinfo.ParseSemVer(m.Version)
	if buildinfo.CompareSemVer(next, current) <= 0 {
		e.setState(c.UpdateStateUpToDate)
		return nil
	}
	asset, ok := m.Assets[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		err = errors.New("no release package for this platform")
		e.fail(err)
		return err
	}
	e.mu.Lock()
	e.status.Available = &c.UpdateReleaseInfo{Version: m.Version, PublishedAt: m.PublishedAt, Notes: m.Notes, AssetName: asset.Name, SizeBytes: asset.SizeBytes, SHA256: asset.SHA256, SignatureVerified: true}
	e.status.State = c.UpdateStateAvailable
	e.mu.Unlock()
	doDownload := cfg.AutoDownload
	if download != nil {
		doDownload = *download
	}
	if doDownload {
		raw := asset.URL
		if token != "" {
			raw = private[asset.Name]
			if raw == "" {
				err = errors.New("private release package missing")
				e.fail(err)
				return err
			}
		}
		if err = e.stage(ctx, m, asset, raw, token); err != nil {
			e.fail(err)
			return err
		}
	}
	return nil
}
func (e *Engine) schedule() {
	timer := time.NewTimer(30 * time.Second)
	defer timer.Stop()
	idle := time.NewTicker(time.Minute)
	defer idle.Stop()
	for {
		select {
		case <-e.ctx.Done():
			return
		case <-e.reschedule:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			cfg, err := ReadConfig(e.ctx, e.db)
			if err != nil {
				e.fail(err)
				continue
			}
			if cfg.CheckIntervalHours > 0 {
				timer.Reset(time.Duration(cfg.CheckIntervalHours) * time.Hour)
			}
		case <-timer.C:
			e.cleanupWorkers()
			cfg, err := ReadConfig(e.ctx, e.db)
			if err != nil {
				e.fail(err)
				continue
			}
			if cfg.CheckIntervalHours > 0 {
				_ = e.Check(e.ctx, nil)
				timer.Reset(time.Duration(cfg.CheckIntervalHours) * time.Hour)
			}
		case <-idle.C:
			e.cleanupWorkers()
			cfg, err := ReadConfig(e.ctx, e.db)
			if err != nil {
				e.fail(err)
				continue
			}
			if cfg.AutoApplyIdle && e.Status().State == c.UpdateStateReadyToRestart {
				_, _ = e.apply(e.ctx, true)
			}
		}
	}
}
func isWrite(r *http.Request) bool {
	return r.Method != "GET" && r.Method != "HEAD" && r.Method != "OPTIONS"
}
func (e *Engine) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := isWrite(r)
		if !write || r.URL.Path == c.APIPrefix+"/settings/update/apply" {
			next.ServeHTTP(w, r)
			return
		}
		e.gate.RLock()
		defer e.gate.RUnlock()
		if e.applying {
			c.WriteError(w, http.StatusConflict, c.CodeConflict, "软件正在更新，请稍后重试")
			return
		}
		e.activity.Lock()
		e.activeWrites++
		e.lastWrite = time.Now()
		e.activity.Unlock()
		defer func() { e.activity.Lock(); e.activeWrites--; e.lastWrite = time.Now(); e.activity.Unlock() }()
		next.ServeHTTP(w, r)
		if r.URL.Path == c.APIPrefix+"/settings/backup/restore" {
			if err := e.Reload(r.Context()); err != nil {
				e.fail(err)
			}
		}
	})
}
func (e *Engine) RegisterRoutes(mux *http.ServeMux) {
	const p = c.APIPrefix + "/settings/update"
	mux.HandleFunc("GET "+p, func(w http.ResponseWriter, r *http.Request) { c.WriteJSON(w, 200, e.Status()) })
	mux.HandleFunc("PATCH "+p, func(w http.ResponseWriter, r *http.Request) {
		var in c.UpdateConfigInput
		if c.DecodeJSON(w, r, &in, 8192) != nil {
			return
		}
		if err := e.Patch(r.Context(), in); err != nil {
			c.WriteError(w, 400, c.CodeInvalidRequest, err.Error())
			return
		}
		c.WriteJSON(w, 200, e.Status())
	})
	mux.HandleFunc("POST "+p+"/check", func(w http.ResponseWriter, r *http.Request) {
		var in c.UpdateCheckRequest
		if r.ContentLength != 0 {
			if c.DecodeJSON(w, r, &in, 1024) != nil {
				return
			}
		}
		e.wg.Add(1)
		go func() { defer e.wg.Done(); _ = e.Check(e.ctx, in.Download) }()
		c.WriteJSON(w, 202, e.Status())
	})
	mux.HandleFunc("POST "+p+"/apply", func(w http.ResponseWriter, r *http.Request) {
		result, err := e.Apply(r.Context())
		if err != nil {
			c.WriteError(w, 409, c.CodeConflict, err.Error())
			return
		}
		c.WriteJSON(w, 202, result)
	})
	mux.HandleFunc("POST "+p+"/dismiss-outcome", func(w http.ResponseWriter, r *http.Request) {
		e.op.Lock()
		defer e.op.Unlock()
		name := filepath.Join(e.stateDir, ".update-outcome.json")
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			c.InternalError(w, r, err)
			return
		}
		e.mu.Lock()
		e.status.LastOutcome = c.UpdateOutcome{Kind: c.UpdateOutcomeNone}
		e.mu.Unlock()
		c.WriteJSON(w, 200, e.Status())
	})
}

// Marshal helpers intentionally use concrete public DTOs, never tokens or raw HTTP errors.
func saveJSON(name string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeAtomic(name, raw, 0600)
}
func safeVersion(v string) string { return strings.ReplaceAll(v, "/", "_") }
