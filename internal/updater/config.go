// Package updater verifies signed releases and coordinates recoverable local updates.
package updater

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
)

type Config struct {
	RepoURL            string `json:"repo_url"`
	CheckIntervalHours int    `json:"check_interval_hours"`
	AutoDownload       bool   `json:"auto_download"`
	AutoApplyIdle      bool   `json:"auto_apply_idle"`
}

func DefaultConfig() Config { return Config{buildinfo.DefaultRepoURL, 3, true, false} }

var repoPart = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

func ValidateRepo(raw string) error {
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Contains(raw, "#") || u.RawPath != "" {
		return errors.New("repository must be https://github.com/<owner>/<repo>")
	}
	parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
	if len(parts) != 2 {
		return errors.New("repository requires exactly owner/repo")
	}
	for _, p := range parts {
		if !repoPart.MatchString(p) || p == "." || p == ".." {
			return errors.New("invalid repository name")
		}
	}
	return nil
}
func (cfg Config) Validate() error {
	if err := ValidateRepo(cfg.RepoURL); err != nil {
		return err
	}
	switch cfg.CheckIntervalHours {
	case 0, 1, 3, 6:
	default:
		return errors.New("check_interval_hours must be 0, 1, 3 or 6")
	}
	return nil
}
func strictJSON(raw []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(out); err != nil {
		return err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return errors.New("unexpected trailing JSON")
	}
	return nil
}

// DecodePortableConfig is also used before importing an untrusted ledger backup.
func DecodePortableConfig(raw []byte) (Config, error) {
	cfg := DefaultConfig()
	if err := strictJSON(raw, &cfg); err != nil {
		return cfg, errors.New("invalid update configuration")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return cfg, errors.New("update configuration must be an object")
	}
	for _, value := range fields {
		if bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return cfg, errors.New("update configuration fields cannot be null")
		}
	}
	return cfg, cfg.Validate()
}

type configReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func ReadConfig(ctx context.Context, q configReader) (Config, error) {
	var raw string
	err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='update_config'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultConfig(), nil
	}
	if err != nil {
		return Config{}, err
	}
	return DecodePortableConfig([]byte(raw))
}
func writeAtomic(name string, data []byte, mode os.FileMode) (err error) {
	f, err := os.CreateTemp(filepath.Dir(name), ".update-tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = f.Chmod(mode); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), name)
}
func (e *Engine) token() (string, error) {
	b, err := os.ReadFile(filepath.Join(e.stateDir, ".update-token"))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", errors.New("cannot read update token")
	}
	if len(b) > 4096 {
		return "", errors.New("invalid update token")
	}
	return strings.TrimSpace(string(b)), nil
}
func (e *Engine) configView(cfg Config) c.UpdateConfig {
	v := c.UpdateConfig{RepoURL: cfg.RepoURL, CheckIntervalHours: cfg.CheckIntervalHours, AutoDownload: cfg.AutoDownload, AutoApplyIdle: cfg.AutoApplyIdle}
	token, err := e.token()
	if err == nil && token != "" {
		v.HasToken = true
		v.TokenPreview = "••••"
		if len(token) > 4 {
			v.TokenPreview += token[len(token)-4:]
		}
	}
	return v
}
func (e *Engine) Patch(ctx context.Context, in c.UpdateConfigInput) error {
	e.op.Lock()
	defer e.op.Unlock()
	if e.Status().State == c.UpdateStateApplying {
		return errors.New("update is applying")
	}
	cfg, err := ReadConfig(ctx, e.db)
	if err != nil {
		return err
	}
	previousRepo := cfg.RepoURL
	if in.RepoURL != nil {
		cfg.RepoURL = *in.RepoURL
		if cfg.RepoURL == "" {
			cfg.RepoURL = buildinfo.DefaultRepoURL
		}
	}
	if in.CheckIntervalHours != nil {
		cfg.CheckIntervalHours = *in.CheckIntervalHours
	}
	if in.AutoDownload != nil {
		cfg.AutoDownload = *in.AutoDownload
	}
	if in.AutoApplyIdle != nil {
		cfg.AutoApplyIdle = *in.AutoApplyIdle
	}
	if err = cfg.Validate(); err != nil {
		return err
	}
	if in.Token != nil && (len(*in.Token) > 4096 || strings.ContainsAny(*in.Token, "\r\n\x00") || strings.TrimSpace(*in.Token) != *in.Token) {
		return errors.New("invalid update token")
	}
	if in.Token != nil && in.ClearToken != nil && *in.ClearToken {
		return errors.New("token and clear_token are mutually exclusive")
	}
	old, err := e.token()
	if err != nil {
		return err
	}
	token := old
	if in.Token != nil {
		token = *in.Token
	}
	if in.ClearToken != nil && *in.ClearToken {
		token = ""
	}
	tokenPath := filepath.Join(e.stateDir, ".update-token")
	if token != old {
		if err = writeAtomic(tokenPath, []byte(token), 0600); err != nil {
			return errors.New("cannot save update token")
		}
	}
	raw, _ := json.Marshal(cfg)
	_, err = e.db.ExecContext(ctx, "INSERT INTO app_settings(key,value_json) VALUES('update_config',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", string(raw))
	if err != nil {
		if token != old {
			err = errors.Join(err, writeAtomic(tokenPath, []byte(old), 0600))
		}
		return err
	}
	if cfg.RepoURL != previousRepo || token != old {
		e.invalidate(cfg)
	} else {
		// Scheduling/consent changes preserve an already verified candidate.
		e.mu.Lock()
		e.status.Config = e.configView(cfg)
		e.mu.Unlock()
		select {
		case e.reschedule <- struct{}{}:
		default:
		}
	}
	return nil
}
func (e *Engine) invalidate(cfg Config) {
	e.mu.Lock()
	e.status.Config = e.configView(cfg)
	e.status.State = c.UpdateStateIdle
	e.status.Available = nil
	e.status.LastError = ""
	e.staged = ""
	e.verifiedHash = ""
	e.cached = nil
	e.etag = ""
	e.etagURL = ""
	e.mu.Unlock()
	select {
	case e.reschedule <- struct{}{}:
	default:
	}
}
func (e *Engine) Reload(ctx context.Context) error {
	e.op.Lock()
	defer e.op.Unlock()
	cfg, err := ReadConfig(ctx, e.db)
	if err == nil {
		e.invalidate(cfg)
	}
	return err
}
