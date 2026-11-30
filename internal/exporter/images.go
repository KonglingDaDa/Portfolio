package exporter

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func (p *packageWriter) image(ctx context.Context, id string) (string, error) {
	if filename, ok := p.attachments[id]; ok {
		return filename, nil
	}
	var rel, mime, hash string
	var size int64
	err := p.q.QueryRowContext(ctx, `SELECT rel_path,mime_type,sha256,size_bytes FROM attachments WHERE id=?`, id).Scan(&rel, &mime, &hash, &size)
	if err != nil {
		return "", fmt.Errorf("read attachment %q: %w", id, err)
	}
	ext, ok := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}[mime]
	raw, err := hex.DecodeString(hash)
	if !ok || err != nil || len(raw) != sha256.Size || strings.ToLower(hash) != hash || rel != "attachments/"+hash+ext || size <= 0 || size > 64<<20 {
		return "", fmt.Errorf("invalid export attachment metadata for %q", id)
	}
	filename := "images/" + hash + ext
	if !p.images[filename] {
		if err := p.copyImage(ctx, filename, filepath.Base(filepath.FromSlash(rel)), hash, size); err != nil {
			return "", err
		}
		p.images[filename] = true
	}
	p.attachments[id] = filename
	return filename, nil
}

func (p *packageWriter) copyImage(ctx context.Context, name, rel, hash string, size int64) error {
	root, err := os.OpenRoot(p.stateDir)
	if err != nil {
		return err
	}
	defer root.Close()
	attachments, err := root.OpenRoot("attachments")
	if err != nil {
		return err
	}
	defer attachments.Close()
	f, err := attachments.Open(rel)
	if err != nil {
		return err
	}
	defer f.Close()
	stat, err := f.Stat()
	if err != nil {
		return err
	}
	if !stat.Mode().IsRegular() || stat.Size() != size {
		return fmt.Errorf("attachment %s has invalid type or size", hash)
	}
	dst := name
	if p.dir != "" {
		dst = p.dir + "/" + name
	}
	w, err := p.zip.CreateHeader(&zip.FileHeader{Name: dst, Method: zip.Store})
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(contextReader{ctx, f}, size+1))
	if err != nil {
		return err
	}
	if n != size || hex.EncodeToString(h.Sum(nil)) != hash {
		return fmt.Errorf("attachment %s does not match its stored size or hash", hash)
	}
	return nil
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r contextReader) Read(buf []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(buf)
}
