package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"portfolio/internal/buildinfo"
	"portfolio/internal/updater"
)

func TestKeygenPrivateKeyNeverPrinted(t *testing.T) {
	name := filepath.Join(t.TempDir(), "key")
	var out bytes.Buffer
	if err := run([]string{"keygen", "--out", name}, &out); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	key, err := hex.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(key) != 64 {
		t.Fatal("invalid private key")
	}
	if bytes.Contains(out.Bytes(), bytes.TrimSpace(raw)) {
		t.Fatal("private key leaked to terminal")
	}
	st, err := os.Stat(name)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		if !st.Mode().IsRegular() || st.Mode().Perm()&0200 == 0 {
			t.Fatal(st.Mode())
		}
	} else if st.Mode().Perm() != 0600 {
		t.Fatal(st.Mode())
	}
	if !strings.Contains(out.String(), hex.EncodeToString(ed25519.PrivateKey(key).Public().(ed25519.PublicKey))) {
		t.Fatal("public key not printed")
	}
	if run([]string{"keygen", "--out", name}, &out) == nil {
		t.Fatal("existing key overwritten")
	}
}
func TestPackageDeterministicSignedAssets(t *testing.T) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	original := buildinfo.PublicKeyHex
	buildinfo.PublicKeyHex = hex.EncodeToString(public)
	t.Cleanup(func() { buildinfo.PublicKeyHex = original })
	t.Setenv("PORTFOLIO_RELEASE_PRIVATE_KEY", hex.EncodeToString(private))
	t.Setenv("SOURCE_DATE_EPOCH", "1735689600")
	bin := t.TempDir()
	out := t.TempDir()
	for _, p := range []string{"windows-amd64/portfolio.exe", "windows-arm64/portfolio.exe", "macos-arm64/Portfolio.app/Contents/MacOS/portfolio-service", "macos-amd64/Portfolio.app/Contents/MacOS/portfolio-service", "linux-amd64/portfolio"} {
		name := filepath.Join(bin, p)
		os.MkdirAll(filepath.Dir(name), 0755)
		os.WriteFile(name, []byte("executable-"+p), 0755)
	}
	o := packageOptions{Bin: bin, Out: out, Version: "v0.2.0", Repo: buildinfo.DefaultRepoURL, Notes: "test notes"}
	if err := packageRelease(o); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(out, "latest.json"))
	sigHex, _ := os.ReadFile(filepath.Join(out, "latest.json.sig"))
	sig, err := hex.DecodeString(strings.TrimSpace(string(sigHex)))
	if err != nil || !ed25519.Verify(public, raw, sig) {
		t.Fatal("signature mismatch")
	}
	var m updater.Manifest
	if err = json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if len(m.Assets) != 5 || m.Version != "v0.2.0" {
		t.Fatal(m)
	}
	hashes := map[string]string{}
	for platform, a := range m.Assets {
		b, err := os.ReadFile(filepath.Join(out, a.Name))
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(b)
		if hex.EncodeToString(sum[:]) != a.SHA256 || int64(len(b)) != a.SizeBytes {
			t.Fatal("asset mismatch", platform)
		}
		hashes[a.Name] = a.SHA256
		zr, err := zip.OpenReader(filepath.Join(out, a.Name))
		if err != nil {
			t.Fatal(err)
		}
		if len(zr.File) != 1 || zr.File[0].Mode().Perm() != 0755 {
			t.Fatal("executable permissions missing", platform)
		}
		zr.Close()
	}
	if err := packageRelease(o); err != nil {
		t.Fatal(err)
	}
	raw2, _ := os.ReadFile(filepath.Join(out, "latest.json"))
	if !bytes.Equal(raw, raw2) {
		t.Fatal("deterministic release changed")
	}
	for name, want := range hashes {
		b, _ := os.ReadFile(filepath.Join(out, name))
		sum := sha256.Sum256(b)
		if hex.EncodeToString(sum[:]) != want {
			t.Fatal("ZIP changed", name)
		}
	}
	_, wrong, _ := ed25519.GenerateKey(rand.Reader)
	t.Setenv("PORTFOLIO_RELEASE_PRIVATE_KEY", hex.EncodeToString(wrong))
	if packageRelease(o) == nil {
		t.Fatal("wrong signing key accepted")
	}
}
func TestZIPRejectsSymlink(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "link")
	if err := os.Symlink("missing", src); err != nil {
		t.Skip(err)
	}
	if makeZIP(src, "portfolio", filepath.Join(dir, "p.zip")) == nil {
		t.Fatal("symlink accepted")
	}
}
