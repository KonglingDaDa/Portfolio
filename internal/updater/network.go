package updater

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"time"

	"portfolio/internal/buildinfo"
	"portfolio/internal/db"
)

const maxPackageBytes int64 = 512 << 20

type Asset struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	SizeBytes int64  `json:"size_bytes"`
	SHA256    string `json:"sha256"`
}
type Manifest struct {
	Schema              int              `json:"schema"`
	Version             string           `json:"version"`
	PublishedAt         time.Time        `json:"published_at"`
	MinSchemaVersion    int              `json:"min_schema_version"`
	LedgerSchemaVersion int              `json:"ledger_schema_version"`
	Notes               string           `json:"notes"`
	Assets              map[string]Asset `json:"assets"`
}

// All DNS results are checked and the selected IP is dialed directly: a second
// resolution cannot rebind the hostname between validation and connect.
func publicDial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, errors.New("release DNS lookup failed")
	}
	for _, ip := range ips {
		if !publicIP(ip) {
			return nil, errors.New("release address is not public")
		}
	}
	var last error
	for _, ip := range ips {
		conn, err := (&net.Dialer{Timeout: 15 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
		last = err
	}
	if last == nil {
		last = errors.New("no release addresses")
	}
	return nil, last
}
func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsMulticast() {
		return false
	}
	for _, raw := range []string{"100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4", "2001:db8::/32"} {
		if netip.MustParsePrefix(raw).Contains(ip) {
			return false
		}
	}
	return true
}
func (e *Engine) allowedURL(raw string, redirect bool) error {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Fragment != "" {
		return errors.New("invalid release URL")
	}
	if e.testSource != "" {
		t, _ := url.Parse(e.testSource)
		if u.Scheme == t.Scheme && u.Host == t.Host {
			return nil
		}
	}
	if u.Scheme != "https" || u.Port() != "" {
		return errors.New("release URL requires HTTPS")
	}
	switch u.Host {
	case "github.com", "api.github.com":
		return nil
	case "objects.githubusercontent.com", "release-assets.githubusercontent.com":
		if redirect {
			return nil
		}
	}
	return errors.New("release host is not allowed")
}
func (e *Engine) newClient() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	tr.DialContext = publicDial
	if e.testSource != "" {
		tr.DialContext = (&net.Dialer{Timeout: 5 * time.Second}).DialContext
	}
	return &http.Client{Transport: tr, Timeout: 3 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) > 5 {
			return errors.New("too many release redirects")
		}
		if err := e.allowedURL(req.URL.String(), true); err != nil {
			return err
		}
		if req.URL.Host != via[len(via)-1].URL.Host {
			req.Header.Del("Authorization")
		}
		// Never let a later redirect restore credentials from the original request.
		for _, p := range via {
			if p.URL.Host != req.URL.Host {
				req.Header.Del("Authorization")
				break
			}
		}
		return nil
	}}
}
func (e *Engine) request(ctx context.Context, raw, token, etag string) (*http.Response, error) {
	return e.requestAccept(ctx, raw, token, etag, "application/octet-stream")
}

func (e *Engine) requestAccept(ctx context.Context, raw, token, etag, accept string) (*http.Response, error) {
	if err := e.allowedURL(raw, false); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, errors.New("invalid release request")
	}
	req.Header.Set("User-Agent", "Portfolio-Updater")
	req.Header.Set("Accept", accept)
	if token != "" {
		u, _ := url.Parse(raw)
		if u.Host == "api.github.com" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return nil, errors.New("release request failed")
	}
	if resp.StatusCode != 200 && resp.StatusCode != 304 {
		resp.Body.Close()
		return nil, fmt.Errorf("release server returned HTTP %d", resp.StatusCode)
	}
	return resp, nil
}
func readBounded(r io.Reader, n int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, n+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > n {
		return nil, errors.New("release response exceeds size limit")
	}
	return b, nil
}
func (e *Engine) fetch(ctx context.Context, raw, token string, n int64) ([]byte, error) {
	return e.fetchAccept(ctx, raw, token, "application/octet-stream", n)
}

func (e *Engine) fetchAccept(ctx context.Context, raw, token, accept string, n int64) ([]byte, error) {
	resp, err := e.requestAccept(ctx, raw, token, "", accept)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errors.New("unexpected conditional response")
	}
	return readBounded(resp.Body, n)
}

type releaseAsset struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

func (e *Engine) latest(ctx context.Context, cfg Config, token string) (*Manifest, map[string]string, error) {
	repo := cfg.RepoURL
	if repo == "" {
		repo = buildinfo.DefaultRepoURL
	}
	if e.testSource != "" {
		repo = e.testSource
	}
	manifestURL := repo + "/releases/latest/download/latest.json"
	sigURL := manifestURL + ".sig"
	privateAssets := map[string]string{}
	if token != "" {
		if e.testSource != "" {
			return nil, nil, errors.New("test source does not accept credentials")
		}
		slug := strings.TrimPrefix(repo, "https://github.com/")
		// GitHub REST API rejects Accept: application/octet-stream on release metadata with HTTP 415.
		raw, err := e.fetchAccept(ctx, "https://api.github.com/repos/"+slug+"/releases/latest", token, "application/vnd.github+json", 1<<20)
		if err != nil {
			return nil, nil, err
		}
		var release struct {
			Assets []releaseAsset `json:"assets"`
		}
		if err = json.Unmarshal(raw, &release); err != nil {
			return nil, nil, errors.New("invalid release metadata")
		}
		for _, a := range release.Assets {
			u, err := url.Parse(a.URL)
			if err != nil || u.Host != "api.github.com" || u.Scheme != "https" || u.RawQuery != "" || u.User != nil || !strings.HasPrefix(u.Path, "/repos/"+slug+"/releases/assets/") {
				return nil, nil, errors.New("invalid private asset URL")
			}
			if _, ok := privateAssets[a.Name]; ok {
				return nil, nil, errors.New("duplicate release asset")
			}
			privateAssets[a.Name] = a.URL
		}
		manifestURL = privateAssets["latest.json"]
		sigURL = privateAssets["latest.json.sig"]
		if manifestURL == "" || sigURL == "" {
			return nil, nil, errors.New("signed manifest assets missing")
		}
	}
	e.mu.Lock()
	etag := ""
	var cached *Manifest
	if e.etagURL == manifestURL {
		etag = e.etag
		cached = e.cached
	}
	e.mu.Unlock()
	resp, err := e.request(ctx, manifestURL, token, etag)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 304 {
		if cached == nil {
			return nil, nil, errors.New("missing cached manifest")
		}
		return cached, privateAssets, nil
	}
	raw, err := readBounded(resp.Body, 256<<10)
	if err != nil {
		return nil, nil, err
	}
	sigRaw, err := e.fetch(ctx, sigURL, token, 4<<10)
	if err != nil {
		return nil, nil, err
	}
	sig, err := hex.DecodeString(strings.TrimSpace(string(sigRaw)))
	if err != nil || len(sig) != ed25519.SignatureSize || !ed25519.Verify(e.publicKey, raw, sig) {
		return nil, nil, errors.New("release signature verification failed")
	}
	// Parsing is deliberately after signature verification.
	var m Manifest
	if err = strictJSON(raw, &m); err != nil {
		return nil, nil, errors.New("invalid signed manifest JSON")
	}
	if err = e.validateManifest(ctx, &m, cfg); err != nil {
		return nil, nil, err
	}
	e.mu.Lock()
	e.etag = resp.Header.Get("ETag")
	e.etagURL = manifestURL
	e.cached = &m
	e.mu.Unlock()
	return &m, privateAssets, nil
}
func (e *Engine) validateManifest(ctx context.Context, m *Manifest, cfg Config) error {
	ver, err := buildinfo.ParseSemVer(m.Version)
	if err != nil || ver.String() != m.Version || len(m.Version) > 128 {
		return errors.New("invalid manifest version")
	}
	var schema int
	if err = e.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&schema); err != nil {
		return err
	}
	if m.Schema != 1 || m.MinSchemaVersion < 1 || m.MinSchemaVersion > db.SchemaVersion || m.LedgerSchemaVersion < schema || m.PublishedAt.IsZero() {
		return errors.New("incompatible release schema")
	}
	if len(m.Assets) == 0 || len(m.Assets) > 16 {
		return errors.New("invalid release assets")
	}
	repo := cfg.RepoURL
	if repo == "" {
		repo = buildinfo.DefaultRepoURL
	}
	if e.testSource != "" {
		repo = e.testSource
	}
	for _, a := range m.Assets {
		h, err := hex.DecodeString(a.SHA256)
		if err != nil || len(h) != 32 || a.SizeBytes <= 0 || a.SizeBytes > maxPackageBytes || path.Base(a.Name) != a.Name || strings.ContainsAny(a.Name, "\\\x00") || !strings.HasSuffix(a.Name, ".zip") {
			return errors.New("invalid release asset")
		}
		if a.URL != repo+"/releases/download/"+m.Version+"/"+a.Name {
			return errors.New("asset URL does not match repository and version")
		}
		if err = e.allowedURL(a.URL, false); err != nil {
			return err
		}
	}
	return nil
}
