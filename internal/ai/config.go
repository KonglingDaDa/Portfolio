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
type endpointConfig struct {
	Enabled      bool     `json:"enabled"`
	BaseURL      string   `json:"base_url"`
	Model        string   `json:"model"`
	SealedKey    string   `json:"sealed_api_key,omitempty"`
	Provider     string   `json:"provider,omitempty"`
	AllowDomains []string `json:"allow_domains,omitempty"`
}
type storedConfig struct {
	ReasoningEffort string         `json:"reasoning_effort,omitempty"`
	BaseURL         string         `json:"base_url"`
	Model           string         `json:"model"`
	SealedKey       string         `json:"sealed_api_key,omitempty"`
	MaxTokens       int            `json:"max_tokens"`
	Jev             endpointConfig `json:"jev"`
	Embedding       endpointConfig `json:"embedding"`
	Search          endpointConfig `json:"search"`
}
type provider struct {
	storedConfig
	envKey  string
	purpose string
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
	if p.ReasoningEffort == "" {
		p.ReasoningEffort = "low"
	}
	if p.MaxTokens == 0 {
		p.MaxTokens = 8192
	}
	if p.Jev.BaseURL == "" {
		p.Jev.BaseURL = "https://api.typesafe.ai"
	}
	if p.Jev.Model == "" {
		p.Jev.Model = "jev-latest"
	}
	if p.Search.Provider == "" {
		p.Search.Provider = "EXA"
	}
	if p.Search.BaseURL == "" {
		p.Search.BaseURL = searchBaseURLs[p.Search.Provider]
	}
	if p.Search.AllowDomains == nil {
		p.Search.AllowDomains = append([]string(nil), defaultDomains...)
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
	public := c.AIConfig{BaseURL: p.BaseURL, Model: p.Model, HasAPIKey: hasKey, Configured: p.Model != "" && urlErr == nil && err == nil, MaxTokens: p.MaxTokens}
	public.ReasoningEffort = c.ReasoningEffort(p.ReasoningEffort)
	public.Jev = p.Jev.public(stateDir, "JEV")
	public.Embedding = p.Embedding.public(stateDir, "EMBEDDING")
	public.Search = c.AISearchConfig{AISubEndpointConfig: p.Search.public(stateDir, "SEARCH"), Provider: p.Search.Provider, AllowDomains: p.Search.AllowDomains}
	searchKey, reusesMain, keyErr := p.resolveSearchKey(stateDir)
	_, searchURLErr := validateProviderURL(p.Search.BaseURL)
	public.Search.ReusesMainKey = reusesMain
	public.Search.Configured = searchURLErr == nil && keyErr == nil && (p.Search.Provider != "DEEPSEEK" || searchKey != "")
	if hasKey {
		public.APIKeyPreview = "••••"
		// Never echo any part of short keys.
		if len(key) >= 12 {
			public.APIKeyPreview = "••••" + key[len(key)-4:]
		}
	}
	return public
}

var searchBaseURLs = map[string]string{"DEEPSEEK": "https://api.deepseek.com", "EXA": "https://api.exa.ai", "TAVILY": "https://api.tavily.com", "PERPLEXITY": "https://api.perplexity.ai"}

func isDeepSeekOrLoopback(raw string) (host string, deepseek, loopback, ok bool) {
	u, err := validateProviderURL(raw)
	if err != nil {
		return "", false, false, false
	}
	h := strings.ToLower(u.Hostname())
	ip := net.ParseIP(h)
	lb := strings.EqualFold(h, "localhost") || (ip != nil && ip.IsLoopback())
	ds := h == "api.deepseek.com" || strings.HasSuffix(h, ".deepseek.com")
	return strings.ToLower(u.Scheme + "://" + u.Host), ds, lb, true
}

func (p provider) resolveSearchKey(stateDir string) (string, bool, error) {
	if p.Search.SealedKey != "" {
		key, err := p.Search.provider("SEARCH").apiKey(stateDir)
		return key, false, err
	}
	if p.Search.Provider != "DEEPSEEK" || (p.SealedKey == "" && p.envKey == "") {
		return "", false, nil
	}
	mainOrigin, mainDS, mainLB, okMain := isDeepSeekOrLoopback(p.BaseURL)
	searchOrigin, searchDS, searchLB, okSearch := isDeepSeekOrLoopback(p.Search.BaseURL)
	if !okMain || !okSearch {
		return "", false, nil
	}
	// Never send the main API key to an unrelated third-party search host.
	mainEligible := mainDS || (mainLB && strings.HasPrefix(strings.ToLower(p.Model), "deepseek-"))
	targetSafe := searchDS || searchLB || (mainDS && searchOrigin == mainOrigin)
	if mainEligible && targetSafe {
		key, err := p.apiKey(stateDir)
		return key, true, err
	}
	return "", false, nil
}

func (p provider) apiKey(dir string) (string, error) {
	if p.SealedKey == "" {
		return p.envKey, nil
	}
	aead, err := localAEAD(dir, false)
	if err != nil {
		return "", err
	}
	aad := []byte(p.BaseURL)
	sealedText := p.SealedKey
	if strings.HasPrefix(sealedText, "v2:") {
		sealedText = strings.TrimPrefix(sealedText, "v2:")
		aad = []byte("v2:" + p.keyPurpose() + ":" + normalizeBaseURL(p.BaseURL))
	} else if p.keyPurpose() != "MAIN" {
		return "", errors.New("legacy credential is only valid for MAIN")
	}
	sealed, err := base64.RawStdEncoding.DecodeString(sealedText)
	if err != nil || len(sealed) < aead.NonceSize()+aead.Overhead() {
		return "", errors.New("invalid stored AI credential")
	}
	plaintext, err := aead.Open(nil, sealed[:aead.NonceSize()], sealed[aead.NonceSize():], aad)
	if err != nil {
		return "", errors.New("stored AI credential cannot be decrypted")
	}
	return string(plaintext), nil
}

func sealKey(dir, baseURL, key string) (string, error) {
	return sealPurposeKey(dir, "MAIN", baseURL, key)
}
func sealPurposeKey(dir, purpose, baseURL, key string) (string, error) {
	aead, err := localAEAD(dir, true)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aead.NonceSize())
	rand.Read(nonce)
	return "v2:" + base64.RawStdEncoding.EncodeToString(aead.Seal(nonce, nonce, []byte(key), []byte("v2:"+purpose+":"+normalizeBaseURL(baseURL)))), nil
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
	if in.BaseURL == "" && in.Model == "" && (in.MaxTokens != nil || in.ReasoningEffort != nil || in.Jev != nil || in.Embedding != nil || in.Search != nil) {
		old, err := loadProvider(r.Context(), s.database)
		if err != nil {
			c.InternalError(w, r, err)
			return
		}
		in.BaseURL = old.BaseURL
		in.Model = old.Model
	}
	in.BaseURL = normalizeBaseURL(in.BaseURL)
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
	p, err := s.saveConfigInput(r.Context(), *in, key, clear)
	var invalid *configInputError
	if errors.Is(err, errSavedKey) || errors.As(err, &invalid) {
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

func (s service) saveConfig(ctx context.Context, baseURL, model, key string, clear bool) (provider, error) {
	return s.saveConfigInput(ctx, c.AIConfigInput{BaseURL: baseURL, Model: model}, key, clear)
}
func (s service) saveConfigInput(ctx context.Context, in c.AIConfigInput, key string, clear bool) (out provider, err error) {
	baseURL, model := in.BaseURL, in.Model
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
		if normalizeBaseURL(old.BaseURL) != normalizeBaseURL(baseURL) {
			return out, errSavedKey
		}
		// Read legacy AAD using the original URL before normalizing persistence.
		// A successful save upgrades old MAIN ciphertext to purpose-bound v2.
		var existingKey string
		existingKey, err = old.apiKey(s.stateDir)
		if err == nil {
			sealed, err = sealKey(s.stateDir, baseURL, existingKey)
		}
	}
	if err != nil {
		return out, fmt.Errorf("store AI credential: %w", err)
	}
	out = old
	out.envKey = ""
	out.BaseURL, out.Model, out.SealedKey = baseURL, model, sealed
	if in.ReasoningEffort != nil {
		effort := strings.ToLower(strings.TrimSpace(string(*in.ReasoningEffort)))
		if effort != "low" && effort != "high" && effort != "none" {
			return out, &configInputError{"reasoning_effort 必须为 low、high 或 none"}
		}
		out.ReasoningEffort = effort
	}
	if in.MaxTokens != nil {
		if *in.MaxTokens < 512 || *in.MaxTokens > 131072 {
			return out, &configInputError{"max_tokens 必须为 512..131072"}
		}
		out.MaxTokens = *in.MaxTokens
	}
	if err := s.updateEndpoint(&out.Jev, in.Jev, "JEV"); err != nil {
		return out, err
	}
	if err := s.updateEndpoint(&out.Embedding, in.Embedding, "EMBEDDING"); err != nil {
		return out, err
	}
	if in.Search != nil {
		if in.Search.Provider != nil {
			providerName := strings.ToUpper(*in.Search.Provider)
			if _, ok := searchBaseURLs[providerName]; !ok {
				return out, &configInputError{"搜索 provider 无效"}
			}
			if providerName != out.Search.Provider && in.Search.BaseURL == nil {
				if out.Search.SealedKey != "" && in.Search.APIKey == nil && (in.Search.ClearAPIKey == nil || !*in.Search.ClearAPIKey) {
					return out, errSavedKey
				}
				base := searchBaseURLs[providerName]
				in.Search.BaseURL = &base
			}
			out.Search.Provider = providerName
		}
		if in.Search.AllowDomains != nil {
			if len(*in.Search.AllowDomains) > 64 {
				return out, &configInputError{"域名最多 64 个"}
			}
			out.Search.AllowDomains = []string{}
			for _, domain := range *in.Search.AllowDomains {
				domain = strings.ToLower(strings.TrimSpace(domain))
				if !validDomain(domain) {
					return out, &configInputError{"白名单必须为域名"}
				}
				out.Search.AllowDomains = append(out.Search.AllowDomains, domain)
			}
		}
		if err := s.updateEndpoint(&out.Search, &in.Search.AISubEndpointConfigInput, "SEARCH"); err != nil {
			return out, err
		}
	}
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
const PortableSettingsValue = `CASE WHEN key = 'ai_config' THEN json_remove(value_json, '$.sealed_api_key', '$.api_key', '$.jev.sealed_api_key', '$.jev.api_key', '$.embedding.sealed_api_key', '$.embedding.api_key', '$.search.sealed_api_key', '$.search.api_key') ELSE value_json END`

var defaultDomains = []string{"brookstradingcourse.com", "federalreserve.gov", "bls.gov", "cmegroup.com", "stlouisfed.org", "sec.gov", "reuters.com", "nasdaq.com"}

func normalizeBaseURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return strings.TrimRight(raw, "/")
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	return strings.TrimRight(u.String(), "/")
}
func (p provider) keyPurpose() string {
	if p.purpose == "" {
		return "MAIN"
	}
	return p.purpose
}
func (e endpointConfig) provider(purpose string) provider {
	return provider{storedConfig: storedConfig{BaseURL: e.BaseURL, Model: e.Model, SealedKey: e.SealedKey, MaxTokens: 8192}, purpose: purpose}
}
func (e endpointConfig) public(dir, purpose string) c.AISubEndpointConfig {
	p := e.provider(purpose)
	key, err := p.apiKey(dir)
	_, urlErr := validateProviderURL(e.BaseURL)
	out := c.AISubEndpointConfig{Enabled: e.Enabled, BaseURL: e.BaseURL, Model: e.Model, HasAPIKey: e.SealedKey != "", Configured: e.BaseURL != "" && urlErr == nil && err == nil && (e.Model != "" || purpose == "SEARCH")}
	if out.HasAPIKey {
		out.APIKeyPreview = "••••"
		if len(key) >= 12 {
			out.APIKeyPreview += key[len(key)-4:]
		}
	}
	return out
}

type configInputError struct{ message string }

func (e *configInputError) Error() string { return e.message }
func (s service) updateEndpoint(e *endpointConfig, in *c.AISubEndpointConfigInput, purpose string) error {
	if in == nil {
		return nil
	}
	oldURL := e.BaseURL
	if in.Enabled != nil {
		e.Enabled = *in.Enabled
	}
	if in.BaseURL != nil {
		e.BaseURL = normalizeBaseURL(*in.BaseURL)
	}
	if in.Model != nil {
		e.Model = strings.TrimSpace(*in.Model)
	}
	if e.BaseURL != "" {
		if _, err := validateProviderURL(e.BaseURL); err != nil {
			return &configInputError{err.Error()}
		}
	}
	if len(e.Model) > 256 || strings.ContainsAny(e.Model, "\r\n\x00") {
		return &configInputError{"模型名无效"}
	}
	key := ""
	if in.APIKey != nil {
		key = strings.TrimSpace(*in.APIKey)
	}
	clear := in.ClearAPIKey != nil && *in.ClearAPIKey
	if (clear && key != "") || !validAPIKey(key) {
		return &configInputError{"密钥无效"}
	}
	if clear {
		e.SealedKey = ""
	} else if key != "" {
		sealed, err := sealPurposeKey(s.stateDir, purpose, e.BaseURL, key)
		if err != nil {
			return err
		}
		e.SealedKey = sealed
	} else if e.SealedKey != "" && normalizeBaseURL(oldURL) != e.BaseURL {
		return errSavedKey
	}
	return nil
}
func validDomain(domain string) bool {
	if len(domain) > 253 || !strings.Contains(domain, ".") || net.ParseIP(domain) != nil {
		return false
	}
	for _, label := range strings.Split(domain, ".") {
		if label == "" || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}
