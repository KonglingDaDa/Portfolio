package ai

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"portfolio/internal/attachments"
	c "portfolio/internal/contracts"
)

const defaultBaseURL = "http://127.0.0.1:3425/v1"
const configKey = "ai_config"
const localKeyFile = ".ai-key"

// storedConfig is local persistence only. Public responses contain no secret.
type storedConfig struct {
	BaseURL   string `json:"base_url"`
	Model     string `json:"model"`
	SealedKey string `json:"sealed_api_key,omitempty"`
}
type provider struct {
	storedConfig
	envKey string
}

type configReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func loadProvider(ctx context.Context, q configReader) (p provider, err error) {
	var value string
	switch err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key=?", configKey).Scan(&value); {
	case errors.Is(err, sql.ErrNoRows):
		p.BaseURL = strings.TrimSpace(os.Getenv("PORTFOLIO_AI_BASE_URL"))
		p.Model = strings.TrimSpace(os.Getenv("PORTFOLIO_AI_MODEL"))
		p.envKey = strings.TrimSpace(os.Getenv("PORTFOLIO_AI_API_KEY"))
	case err != nil:
		return p, err
	default:
		if err := decodeStrict([]byte(value), &p.storedConfig); err != nil {
			return p, errors.New("stored AI configuration is invalid")
		}
	}
	if p.BaseURL == "" {
		p.BaseURL = defaultBaseURL
	}
	return p, nil
}

func validateProviderURL(raw string) (*url.URL, error) {
	bad := errors.New("AI base URL must be HTTPS or local loopback HTTP, without credentials, query or fragment")
	if len(raw) > 2048 {
		return nil, bad
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.Contains(raw, "#") || u.Opaque != "" {
		return nil, bad
	}
	if p := u.Port(); p != "" {
		if n, err := strconv.ParseUint(p, 10, 16); err != nil || n == 0 {
			return nil, bad
		}
	}
	if u.Scheme == "https" {
		return u, nil
	}
	host := u.Hostname()
	if ip := net.ParseIP(host); u.Scheme == "http" && (strings.EqualFold(host, "localhost") || (ip != nil && ip.IsLoopback())) {
		return u, nil
	}
	return nil, bad
}

func (p provider) public(stateDir string) c.AIConfig {
	_, urlErr := validateProviderURL(p.BaseURL)
	hasKey := p.SealedKey != "" || p.envKey != ""
	key, err := p.apiKey(stateDir)
	public := c.AIConfig{BaseURL: p.BaseURL, Model: p.Model, HasAPIKey: hasKey, Configured: p.Model != "" && urlErr == nil && err == nil}
	if hasKey {
		public.APIKeyPreview = "••••"
		// Never echo any part of short keys.
		if len(key) >= 12 {
			public.APIKeyPreview = "••••" + key[len(key)-4:]
		}
	}
	return public
}

func (p provider) apiKey(dir string) (string, error) {
	if p.SealedKey == "" {
		return p.envKey, nil
	}
	aead, err := localAEAD(dir, false)
	if err != nil {
		return "", err
	}
	sealed, err := base64.RawStdEncoding.DecodeString(p.SealedKey)
	if err != nil || len(sealed) < aead.NonceSize()+aead.Overhead() {
		return "", errors.New("invalid stored AI credential")
	}
	plaintext, err := aead.Open(nil, sealed[:aead.NonceSize()], sealed[aead.NonceSize():], []byte(p.BaseURL))
	if err != nil {
		return "", errors.New("stored AI credential cannot be decrypted")
	}
	return string(plaintext), nil
}

func sealKey(dir, baseURL, key string) (string, error) {
	aead, err := localAEAD(dir, true)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	rand.Read(nonce)
	return base64.RawStdEncoding.EncodeToString(aead.Seal(nonce, nonce, []byte(key), []byte(baseURL))), nil
}

func localAEAD(dir string, create bool) (cipher.AEAD, error) {
	name := filepath.Join(dir, localKeyFile)
	read := func() ([]byte, error) {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		st, err := root.Lstat(localKeyFile)
		if err != nil {
			return nil, err
		}
		if !st.Mode().IsRegular() || (runtime.GOOS != "windows" && st.Mode().Perm()&0077 != 0) {
			return nil, errors.New("local AI encryption key must be a private regular file")
		}
		file, err := root.Open(localKeyFile)
		if err != nil {
			return nil, err
		}
		data, err := io.ReadAll(io.LimitReader(file, 33))
		if err := errors.Join(err, file.Close()); err != nil {
			return nil, err
		}
		if len(data) != 32 {
			return nil, errors.New("invalid local AI encryption key")
		}
		return data, nil
	}
	secret, err := read()
	if create && errors.Is(err, os.ErrNotExist) {
		if err := installKey(dir, name); err != nil {
			return nil, err
		}
		secret, err = read()
	}
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(secret)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func installKey(dir, name string) error {
	file, err := os.CreateTemp(dir, ".ai-key-*")
	if err != nil {
		return err
	}
	stage := file.Name()
	defer func() {
		if e := os.Remove(stage); e != nil {
			slog.Warn("remove AI key staging file", "error", e)
		}
	}()
	secret := make([]byte, 32)
	rand.Read(secret)
	_, err = file.Write(secret)
	if err == nil {
		err = file.Sync()
	}
	if err := errors.Join(err, file.Close()); err != nil {
		return err
	}
	if err := os.Link(stage, name); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return attachments.SyncDirectory(dir)
}

func RegisterSettingsRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	const path = c.APIPrefix + "/settings/ai"
	a := newService(database, stateDir)
	mux.HandleFunc("GET "+path, a.getConfig)
	mux.HandleFunc("PUT "+path, a.putConfig)
	mux.HandleFunc("POST "+path+"/test", a.testConfig)
}

func (s service) getConfig(w http.ResponseWriter, r *http.Request) {
	p, err := loadProvider(r.Context(), s.database)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, p.public(s.stateDir))
}

var errSavedKey = errors.New("Re-enter or clear the API key when changing the provider URL")

func (s service) putConfig(w http.ResponseWriter, r *http.Request) {
	var in *c.AIConfigInput
	if err := c.DecodeJSON(w, r, &in, 8192); err != nil || in == nil {
		badRequest(w, "Expected a JSON AI configuration")
		return
	}
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	in.Model = strings.TrimSpace(in.Model)
	if in.BaseURL == "" {
		in.BaseURL = defaultBaseURL
	}
	if _, err := validateProviderURL(in.BaseURL); err != nil {
		badRequest(w, err.Error())
		return
	}
	if len(in.Model) > 256 || strings.ContainsAny(in.Model, "\r\n\x00") {
		badRequest(w, "Invalid AI model name")
		return
	}
	key := ""
	if in.APIKey != nil {
		key = strings.TrimSpace(*in.APIKey)
	}
	clear := in.ClearAPIKey != nil && *in.ClearAPIKey
	if (clear && key != "") || (key != "" && !validAPIKey(key)) {
		badRequest(w, "Invalid API key or conflicting clear_api_key instruction")
		return
	}
	p, err := s.saveConfig(r.Context(), in.BaseURL, in.Model, key, clear)
	if errors.Is(err, errSavedKey) {
		badRequest(w, err.Error())
		return
	}
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, p.public(s.stateDir))
}

func validAPIKey(key string) bool {
	if len(key) > 4096 {
		return false
	}
	for _, r := range key {
		if r < '!' || r > '~' {
			return false
		}
	}
	return true
}

func (s service) saveConfig(ctx context.Context, baseURL, model, key string, clear bool) (out provider, err error) {
	tx, err := s.database.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	old, err := loadProvider(ctx, tx)
	if err != nil {
		return out, err
	}
	var sealed string
	switch {
	case clear:
	case key != "":
		sealed, err = sealKey(s.stateDir, baseURL, key)
	case old.SealedKey != "" || old.envKey != "":
		if strings.TrimRight(old.BaseURL, "/") != baseURL {
			return out, errSavedKey
		}
		sealed = old.SealedKey
		if old.envKey != "" {
			sealed, err = sealKey(s.stateDir, baseURL, old.envKey)
		}
	}
	if err != nil {
		return out, fmt.Errorf("store AI credential: %w", err)
	}
	out.storedConfig = storedConfig{BaseURL: baseURL, Model: model, SealedKey: sealed}
	raw, err := json.Marshal(out.storedConfig)
	if err != nil {
		return out, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", configKey, string(raw)); err != nil {
		return out, errors.New("unable to save AI configuration")
	}
	return out, tx.Commit()
}

// PortableSettingsValue is an SQL expression for exporting/importing app_settings.
// AI keys are machine-local, and must never accompany a portable ZIP.
const PortableSettingsValue = `CASE WHEN key = 'ai_config' THEN json_remove(value_json, '$.sealed_api_key', '$.api_key') ELSE value_json END`
