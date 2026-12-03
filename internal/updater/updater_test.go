package updater

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"portfolio/internal/buildinfo"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func testEngine(t *testing.T, options ...Option) *Engine {
	t.Helper()
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	e, err := New(database, dir, Options{}, options...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { e.Close() })
	return e
}
func TestRepositoryPolicy(t *testing.T) {
	for _, raw := range []string{"", buildinfo.DefaultRepoURL, "https://github.com/owner/repo.name-1"} {
		if err := ValidateRepo(raw); err != nil {
			t.Errorf("valid %q: %v", raw, err)
		}
	}
	for _, raw := range []string{"http://github.com/a/b", "https://github.com/a/b/", "https://github.com/a/..", "https://github.com/../b", "https://github.com/a/%2e%2e", "https://github.com/a/b?x=y", "https://github.com/a/b?", "https://github.com/a/b#", "https://github.com/a/b#x", "https://github.com@127.0.0.1/a/b", "https://github.com:443/a/b", "https://evil.example/a/b", "https://127.0.0.1/a/b", "https://github.com/a/b/c"} {
		if ValidateRepo(raw) == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	for _, raw := range []string{`{"repo_url":"http://127.0.0.1:9","check_interval_hours":3}`, `{"check_interval_hours":2}`, `{"check_interval_hours":null}`, `{"token":"secret"}`, `{} {}`} {
		if _, err := DecodePortableConfig([]byte(raw)); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}
func TestIPPolicyAndRedirectCredentials(t *testing.T) {
	for _, raw := range []string{"127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "::1", "fc00::1", "::ffff:127.0.0.1", "100.64.0.1", "224.0.0.1", "0.0.0.0"} {
		if publicIP(netip.MustParseAddr(raw)) {
			t.Errorf("accepted %s", raw)
		}
	}
	if !publicIP(netip.MustParseAddr("140.82.112.3")) {
		t.Fatal("public IP denied")
	}
	e := testEngine(t)
	client := e.client
	old, _ := http.NewRequest("GET", "https://api.github.com/repos/a/b/releases/assets/1", nil)
	old.Header.Set("Authorization", "Bearer secret")
	next, _ := http.NewRequest("GET", "https://release-assets.githubusercontent.com/object", nil)
	next.Header.Set("Authorization", "Bearer secret")
	if err := client.CheckRedirect(next, []*http.Request{old}); err != nil {
		t.Fatal(err)
	}
	if next.Header.Get("Authorization") != "" {
		t.Fatal("cross-host credentials leaked")
	}
	forbidden, _ := http.NewRequest("GET", "http://127.0.0.1:1234/", nil)
	if client.CheckRedirect(forbidden, []*http.Request{old}) == nil {
		t.Fatal("SSRF redirect accepted")
	}
	if client.CheckRedirect(next, []*http.Request{old, old, old, old, old, old}) == nil {
		t.Fatal("redirect limit ignored")
	}
}
func TestConfigTokenIsolation(t *testing.T) {
	e := testEngine(t)
	token := "github-private-token-abcd"
	hours := 6
	auto := true
	if err := e.Patch(context.Background(), c.UpdateConfigInput{Token: &token, CheckIntervalHours: &hours, AutoApplyIdle: &auto}); err != nil {
		t.Fatal(err)
	}
	var raw string
	if err := e.db.QueryRow("SELECT value_json FROM app_settings WHERE key='update_config'").Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, "token") || strings.Contains(raw, token) {
		t.Fatal("credential persisted in ledger")
	}
	st, err := os.Stat(filepath.Join(e.stateDir, ".update-token"))
	if err != nil {
		t.Fatal(err)
	}
	assertOwnerFileMode(t, st, 0600)
	got := e.Status().Config
	if !got.HasToken || got.TokenPreview != "••••abcd" || got.CheckIntervalHours != 6 {
		t.Fatalf("config: %+v", got)
	}
	clear := true
	if err := e.Patch(context.Background(), c.UpdateConfigInput{ClearToken: &clear}); err != nil {
		t.Fatal(err)
	}
	if e.Status().Config.HasToken {
		t.Fatal("token not cleared")
	}
	invalid := 2
	if err := e.Patch(context.Background(), c.UpdateConfigInput{CheckIntervalHours: &invalid}); err == nil {
		t.Fatal("invalid interval accepted")
	}
}
func TestSignedManifestBeforeParseAndConditionalCache(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(rand.Reader)
	var raw, sig []byte
	requests := 0
	assets := 0
	conditional := 0
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		switch r.URL.Path {
		case "/releases/latest/download/latest.json":
			if r.Header.Get("If-None-Match") == `"v2"` {
				conditional++
				w.WriteHeader(304)
				return
			}
			w.Header().Set("ETag", `"v2"`)
			w.Write(raw)
		case "/releases/latest/download/latest.json.sig":
			w.Write(sig)
		default:
			assets++
			http.NotFound(w, r)
		}
	}))
	defer source.Close()
	m := Manifest{Schema: 1, Version: "v0.2.0", PublishedAt: time.Now().UTC(), MinSchemaVersion: 1, LedgerSchemaVersion: db.SchemaVersion, Assets: map[string]Asset{"linux/amd64": {Name: "portfolio.zip", URL: source.URL + "/releases/download/v0.2.0/portfolio.zip", SizeBytes: 1, SHA256: strings.Repeat("0", 64)}}}
	raw, _ = json.Marshal(m)
	sig = []byte(hex.EncodeToString(ed25519.Sign(private, raw)))
	e := testEngine(t, WithTestSource(source.URL, public))
	cfg := DefaultConfig()
	if _, _, err := e.latest(context.Background(), cfg, ""); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.latest(context.Background(), cfg, ""); err != nil {
		t.Fatal(err)
	}
	if conditional != 1 || requests != 3 || assets != 0 {
		t.Fatal(requests, conditional, assets)
	}
	e.etag = ""
	raw = []byte(`{"url":"http://127.0.0.1:1/",BROKEN`)
	if _, _, err := e.latest(context.Background(), cfg, ""); err == nil || !strings.Contains(err.Error(), "signature") {
		t.Fatalf("must reject signature before parsing: %v", err)
	}
	if assets != 0 {
		t.Fatal("downloaded unsigned asset")
	}
}
func TestZIPExtractionBoundaries(t *testing.T) {
	for _, tc := range []struct {
		name  string
		mode  os.FileMode
		extra bool
	}{
		{"../portfolio", 0700, false}, {"/portfolio", 0700, false}, {"a\\portfolio", 0700, false}, {"portfolio", os.ModeSymlink | 0777, false}, {"portfolio", 0700, true},
	} {
		t.Run(tc.name+tc.mode.String(), func(t *testing.T) {
			dir := t.TempDir()
			var data bytes.Buffer
			zw := zip.NewWriter(&data)
			h := &zip.FileHeader{Name: tc.name, Method: zip.Store}
			h.SetMode(tc.mode)
			w, _ := zw.CreateHeader(h)
			w.Write([]byte("candidate"))
			if tc.extra {
				duplicate := &zip.FileHeader{Name: tc.name, Method: zip.Store}
				duplicate.SetMode(tc.mode)
				w, err := zw.CreateHeader(duplicate)
				if err != nil {
					t.Fatal(err)
				}
				w.Write([]byte("duplicate"))
			}
			zw.Close()
			name := filepath.Join(dir, "p.zip")
			os.WriteFile(name, data.Bytes(), 0600)
			if _, err := extractExecutable(name, dir, "linux"); err == nil {
				t.Fatal("unsafe archive accepted")
			}
		})
	}
	dir := t.TempDir()
	var data bytes.Buffer
	zw := zip.NewWriter(&data)
	w, _ := zw.Create("portfolio")
	w.Write([]byte("valid"))
	zw.Close()
	name := filepath.Join(dir, "p.zip")
	os.WriteFile(name, data.Bytes(), 0600)
	exec, err := extractExecutable(name, dir, "linux")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(exec)
	if string(b) != "valid" {
		t.Fatal(string(b))
	}
	st, err := os.Stat(exec)
	if err != nil {
		t.Fatal(err)
	}
	assertOwnerFileMode(t, st, 0700)
}
func TestApplyActiveJobAndTOCTOU(t *testing.T) {
	e := testEngine(t)
	e.opts.HasActiveJobs = func() bool { return true }
	e.status.CanSelfUpdate = true
	e.status.State = c.UpdateStateReadyToRestart
	e.status.Available = &c.UpdateReleaseInfo{Version: "v0.2.0"}
	if _, err := e.Apply(context.Background()); err == nil || !strings.Contains(err.Error(), "AI") {
		t.Fatal(err)
	}
	e.opts.HasActiveJobs = func() bool { return false }
	e.staged = filepath.Join(t.TempDir(), "candidate")
	os.WriteFile(e.staged, []byte("before"), 0700)
	e.verifiedHash, _ = fileSHA(e.staged)
	os.WriteFile(e.staged, []byte("tampered"), 0700)
	if _, err := e.Apply(context.Background()); err == nil || !strings.Contains(err.Error(), "校验") {
		t.Fatal(err)
	}
	if e.applying {
		t.Fatal("invalid update marked applying")
	}
}
func TestBoundedRead(t *testing.T) {
	if _, err := readBounded(strings.NewReader("12345"), 4); err == nil {
		t.Fatal("overflow accepted")
	}
	b, err := readBounded(strings.NewReader("1234"), 4)
	if err != nil || string(b) != "1234" {
		t.Fatal(string(b), err)
	}
}
func TestPolicyChangesPreserveVerifiedCandidate(t *testing.T) {
	e := testEngine(t)
	e.status.State = c.UpdateStateReadyToRestart
	e.status.Available = &c.UpdateReleaseInfo{Version: "v0.2.0", SelfCheckPassed: true}
	on := true
	if err := e.Patch(context.Background(), c.UpdateConfigInput{AutoApplyIdle: &on}); err != nil {
		t.Fatal(err)
	}
	if e.Status().State != c.UpdateStateReadyToRestart || !e.Status().Config.AutoApplyIdle {
		t.Fatal("policy change discarded candidate")
	}
	repo := "https://github.com/new/source"
	if err := e.Patch(context.Background(), c.UpdateConfigInput{RepoURL: &repo}); err != nil {
		t.Fatal(err)
	}
	if e.Status().Available != nil || e.Status().State != c.UpdateStateIdle {
		t.Fatal("changed source retained candidate")
	}
}

func TestApplyRejectsWritesWithoutWaiting(t *testing.T) {
	e := testEngine(t)
	e.gate.RLock()
	defer e.gate.RUnlock()
	done := make(chan error, 1)
	go func() { _, err := e.Apply(context.Background()); done <- err }()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("accepted during write")
		}
	case <-time.After(time.Second):
		t.Fatal("apply waited behind a write request")
	}
}

func TestCleanupRetiredWorker(t *testing.T) {
	e := testEngine(t)
	root := filepath.Join(e.stateDir, ".update-stage")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(root, "worker-retired"+exeSuffix())
	if err := os.WriteFile(name, []byte("retired"), 0700); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-time.Hour)
	if err := os.Chtimes(name, past, past); err != nil {
		t.Fatal(err)
	}
	e.cleanupWorkers()
	if _, err := os.Stat(name); !os.IsNotExist(err) {
		t.Fatal("retired worker was not removed", err)
	}
}

func TestBackupRetention(t *testing.T) {
	e := testEngine(t)
	for i := 0; i < 7; i++ {
		name, err := e.backup(context.Background(), "v0.2.0")
		if err != nil {
			t.Fatal(err)
		}
		st, err := os.Stat(name)
		if err != nil {
			t.Fatal(err)
		}
		assertOwnerFileMode(t, st, 0600)
	}
	files, _ := filepath.Glob(filepath.Join(e.stateDir, "backups", "pre-update-*.db"))
	if len(files) != 5 {
		t.Fatal(len(files))
	}
}

// Windows os.Stat synthesizes 0666 for writable regular files (os/types_windows.go);
// Unix platforms preserve exact owner-only mode bits.
func assertOwnerFileMode(t *testing.T, st os.FileInfo, wantUnix os.FileMode) {
	t.Helper()
	if !st.Mode().IsRegular() {
		t.Fatalf("expected regular file, got %v", st.Mode())
	}
	if runtime.GOOS == "windows" {
		if st.Mode().Perm()&0200 == 0 {
			t.Fatalf("expected writable file on windows, got %v", st.Mode())
		}
		return
	}
	if st.Mode().Perm() != wantUnix {
		t.Fatalf("mode=%v want %v", st.Mode().Perm(), wantUnix)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestPrivateReleaseAPI(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(rand.Reader)
	e := testEngine(t)
	e.publicKey = public
	m := Manifest{Schema: 1, Version: "v0.2.0", PublishedAt: time.Now().UTC(), MinSchemaVersion: 1, LedgerSchemaVersion: db.SchemaVersion, Assets: map[string]Asset{"linux/amd64": {Name: "p.zip", URL: buildinfo.DefaultRepoURL + "/releases/download/v0.2.0/p.zip", SizeBytes: 1, SHA256: strings.Repeat("0", 64)}}}
	raw, _ := json.Marshal(m)
	sig := hex.EncodeToString(ed25519.Sign(private, raw))
	base := "https://api.github.com/repos/KonglingDaDa/Portfolio/releases/"
	calls := 0
	e.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			t.Error("private authorization header missing")
		}
		var body string
		switch r.URL.String() {
		case base + "latest":
			if r.Header.Get("Accept") != "application/vnd.github+json" {
				return &http.Response{StatusCode: 415, Body: io.NopCloser(strings.NewReader("unsupported media type")), Header: make(http.Header)}, nil
			}
			body = `{"assets":[{"name":"latest.json","url":"` + base + `assets/1"},{"name":"latest.json.sig","url":"` + base + `assets/2"},{"name":"p.zip","url":"` + base + `assets/3"}]}`
		case base + "assets/1":
			if r.Header.Get("Accept") != "application/octet-stream" {
				t.Error("asset download must request application/octet-stream")
			}
			body = string(raw)
		case base + "assets/2":
			if r.Header.Get("Accept") != "application/octet-stream" {
				t.Error("signature download must request application/octet-stream")
			}
			body = sig
		default:
			t.Error(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})
	_, assets, err := e.latest(context.Background(), DefaultConfig(), "test-secret")
	if err != nil {
		t.Fatal(err)
	}
	if calls != 3 || assets["p.zip"] != base+"assets/3" {
		t.Fatal(calls, assets)
	}
}
