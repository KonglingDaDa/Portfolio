// portfolio-release packages already-built desktop artifacts and signs their manifest.
package main

import (
	"archive/zip"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"portfolio/internal/buildinfo"
	"portfolio/internal/db"
	"portfolio/internal/updater"
)

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "release:", err)
		os.Exit(1)
	}
}
func run(args []string, out io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: portfolio-release keygen|package")
	}
	switch args[0] {
	case "keygen":
		f := flag.NewFlagSet("keygen", flag.ContinueOnError)
		name := f.String("out", "portfolio-release.key", "private key output file (never printed)")
		if err := f.Parse(args[1:]); err != nil {
			return err
		}
		if f.NArg() != 0 {
			return errors.New("unexpected arguments")
		}
		public, private, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		file, err := os.OpenFile(*name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, err = file.WriteString(hex.EncodeToString(private) + "\n")
		if err == nil {
			err = file.Sync()
		}
		err = errors.Join(err, file.Close())
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "Public key: %s\nPrivate key saved with mode 0600. Set GitHub Actions secret PORTFOLIO_RELEASE_PRIVATE_KEY to the file contents. Compile this public key into internal/buildinfo.PublicKeyHex before publishing.\n", hex.EncodeToString(public))
		return err
	case "package":
		f := flag.NewFlagSet("package", flag.ContinueOnError)
		bin := f.String("bin-dir", "bin", "compiled artifact directory")
		dest := f.String("out", "dist/release", "release output directory")
		version := f.String("version", buildinfo.EffectiveVersion(), "release version")
		repo := f.String("repo", buildinfo.DefaultRepoURL, "GitHub repository URL")
		keyFile := f.String("key-file", "", "private key file (otherwise PORTFOLIO_RELEASE_PRIVATE_KEY)")
		notesFile := f.String("notes-file", "", "UTF-8 release notes file")
		published := f.String("published-at", "", "RFC3339 publication time (or SOURCE_DATE_EPOCH)")
		if err := f.Parse(args[1:]); err != nil {
			return err
		}
		if f.NArg() != 0 {
			return errors.New("unexpected arguments")
		}
		opts := packageOptions{Bin: *bin, Out: *dest, Version: *version, Repo: *repo, KeyFile: *keyFile, Published: *published}
		if *notesFile != "" {
			raw, err := os.ReadFile(*notesFile)
			if err != nil {
				return err
			}
			if len(raw) > 64<<10 {
				return errors.New("release notes too large")
			}
			opts.Notes = string(raw)
		}
		if err := packageRelease(opts); err != nil {
			return err
		}
		_, err := fmt.Fprintln(out, "Release packages, latest.json and latest.json.sig verified and ready.")
		return err
	default:
		return errors.New("unknown command; use keygen or package")
	}
}

type packageOptions struct{ Bin, Out, Version, Repo, KeyFile, Notes, Published string }

func loadPrivate(name string) (ed25519.PrivateKey, error) {
	raw := os.Getenv("PORTFOLIO_RELEASE_PRIVATE_KEY")
	if name != "" {
		b, err := os.ReadFile(name)
		if err != nil {
			return nil, errors.New("cannot read signing key file")
		}
		raw = string(b)
	}
	key, err := hex.DecodeString(strings.TrimSpace(raw))
	if err != nil || len(key) != ed25519.PrivateKeySize {
		return nil, errors.New("signing key must contain 64-byte Ed25519 private key hex")
	}
	private := ed25519.NewKeyFromSeed(key[:ed25519.SeedSize])
	if !private.Equal(ed25519.PrivateKey(key)) {
		return nil, errors.New("invalid Ed25519 private key")
	}
	public, err := buildinfo.PublicKey()
	if err != nil {
		return nil, err
	}
	if !private.Public().(ed25519.PublicKey).Equal(public) {
		return nil, errors.New("signing key does not match the compiled verification public key")
	}
	return private, nil
}
func packageRelease(o packageOptions) error {
	v, err := buildinfo.ParseSemVer(o.Version)
	if err != nil || v.String() != o.Version {
		return errors.New("version must be canonical vMAJOR.MINOR.PATCH")
	}
	if err = updater.ValidateRepo(o.Repo); err != nil || o.Repo == "" {
		return errors.New("invalid GitHub repository")
	}
	private, err := loadPrivate(o.KeyFile)
	if err != nil {
		return err
	}
	published := time.Now().UTC().Truncate(time.Second)
	if o.Published != "" {
		published, err = time.Parse(time.RFC3339, o.Published)
		if err != nil {
			return err
		}
	} else if epoch := os.Getenv("SOURCE_DATE_EPOCH"); epoch != "" {
		seconds, err := strconv.ParseInt(epoch, 10, 64)
		if err != nil {
			return errors.New("invalid SOURCE_DATE_EPOCH")
		}
		published = time.Unix(seconds, 0).UTC()
	}
	if err = os.MkdirAll(o.Out, 0755); err != nil {
		return err
	}
	m := updater.Manifest{Schema: 1, Version: o.Version, PublishedAt: published, MinSchemaVersion: 1, LedgerSchemaVersion: db.SchemaVersion, Notes: o.Notes, Assets: map[string]updater.Asset{}}
	platforms := []struct{ platform, arch, source, root string }{
		{"windows", "amd64", "windows-amd64/portfolio.exe", "portfolio.exe"}, {"windows", "arm64", "windows-arm64/portfolio.exe", "portfolio.exe"},
		{"darwin", "arm64", "macos-arm64/Portfolio.app", "Portfolio.app"}, {"darwin", "amd64", "macos-amd64/Portfolio.app", "Portfolio.app"},
	}
	for _, arch := range []string{"amd64", "arm64"} {
		p := "linux-" + arch + "/portfolio"
		if _, err := os.Stat(filepath.Join(o.Bin, p)); err == nil {
			platforms = append(platforms, struct{ platform, arch, source, root string }{"linux", arch, p, "portfolio"})
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	for _, p := range platforms {
		name := "portfolio-" + p.platform + "-" + p.arch + ".zip"
		target := filepath.Join(o.Out, name)
		if err = makeZIP(filepath.Join(o.Bin, p.source), p.root, target); err != nil {
			return fmt.Errorf("package %s/%s: %w", p.platform, p.arch, err)
		}
		file, err := os.Open(target)
		if err != nil {
			return err
		}
		hash := sha256.New()
		size, err := io.Copy(hash, file)
		err = errors.Join(err, file.Close())
		if err != nil {
			return err
		}
		m.Assets[p.platform+"/"+p.arch] = updater.Asset{Name: name, URL: o.Repo + "/releases/download/" + o.Version + "/" + name, SizeBytes: size, SHA256: hex.EncodeToString(hash.Sum(nil))}
	}
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	if len(raw) > 256<<10 {
		return errors.New("manifest too large")
	}
	sig := ed25519.Sign(private, raw)
	public, err := buildinfo.PublicKey()
	if err != nil {
		return err
	}
	if !ed25519.Verify(public, raw, sig) {
		return errors.New("local signature verification failed")
	}
	if err = os.WriteFile(filepath.Join(o.Out, "latest.json"), raw, 0644); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(o.Out, "latest.json.sig"), []byte(hex.EncodeToString(sig)+"\n"), 0644); err != nil {
		return err
	}
	// Verify bytes read from disk, including the exact trailing newline.
	saved, err := os.ReadFile(filepath.Join(o.Out, "latest.json"))
	if err != nil {
		return err
	}
	encoded, err := os.ReadFile(filepath.Join(o.Out, "latest.json.sig"))
	if err != nil {
		return err
	}
	decoded, err := hex.DecodeString(strings.TrimSpace(string(encoded)))
	if err != nil || !ed25519.Verify(public, saved, decoded) {
		return errors.New("written manifest failed signature verification")
	}
	return nil
}
func makeZIP(source, root, target string) (err error) {
	f, err := os.Create(target)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = os.Remove(target)
		}
	}()
	zw := zip.NewWriter(f)
	var count int
	var total int64
	err = filepath.WalkDir(source, func(name string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			return errors.New("symlinks are not allowed in release packages")
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("release entry must be regular")
		}
		count++
		total += info.Size()
		if count > 64 || total > 512<<20 {
			return errors.New("release exceeds updater extraction limits")
		}
		rel, err := filepath.Rel(source, name)
		if err != nil {
			return err
		}
		zipName := root
		if rel != "." {
			zipName += "/" + filepath.ToSlash(rel)
		}
		h := &zip.FileHeader{Name: zipName, Method: zip.Deflate}
		h.SetModTime(time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC))
		mode := os.FileMode(0644)
		if info.Mode()&0111 != 0 || strings.HasSuffix(zipName, ".exe") || strings.Contains(zipName, "/Contents/MacOS/") || zipName == "portfolio" {
			mode = 0755
		}
		h.SetMode(mode)
		w, err := zw.CreateHeader(h)
		if err != nil {
			return err
		}
		input, err := os.Open(name)
		if err != nil {
			return err
		}
		_, err = io.Copy(w, input)
		return errors.Join(err, input.Close())
	})
	return errors.Join(err, zw.Close(), f.Close())
}
