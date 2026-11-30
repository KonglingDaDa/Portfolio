package attachments

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const MaxImageBytes = 20 << 20
const Directory = "attachments"

var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

// ContentPath defines the sole valid representation of attachments.rel_path.
func ContentPath(sha, mime string) (string, error) {
	var ext string
	switch mime {
	case "image/png":
		ext = ".png"
	case "image/jpeg":
		ext = ".jpg"
	case "image/webp":
		ext = ".webp"
	default:
		return "", errors.New("unsupported attachment type")
	}
	if !digestPattern.MatchString(sha) {
		return "", errors.New("invalid attachment digest")
	}
	return Directory + "/" + sha + ext, nil
}

func OpenContent(stateDir, path, sha, mime string) (*os.File, error) {
	expected, err := ContentPath(sha, mime)
	if err != nil || path != expected {
		return nil, errors.New("invalid attachment storage path")
	}
	root, err := os.OpenRoot(stateDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	folder, err := root.OpenRoot(Directory)
	if err != nil {
		return nil, err
	}
	defer folder.Close()
	name := strings.TrimPrefix(path, Directory+"/")
	st, err := folder.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, errors.New("attachment is not a regular file")
	}
	file, err := folder.Open(name)
	if err != nil {
		return nil, err
	}
	st, err = file.Stat()
	if err != nil || !st.Mode().IsRegular() {
		return nil, errors.Join(err, errors.New("attachment is not a regular file"), file.Close())
	}
	return file, nil
}

// Inspect validates headers and size, and hashes the whole file (not just its header).
func Inspect(file *os.File) (mime, sha string, size int64, err error) {
	info, err := file.Stat()
	if err != nil {
		return "", "", 0, err
	}
	size = info.Size()
	if size <= 0 || size > MaxImageBytes {
		return "", "", 0, errors.New("invalid image size")
	}
	header := make([]byte, min(512, size))
	if _, err := file.ReadAt(header, 0); err != nil {
		return "", "", 0, err
	}
	mime = http.DetectContentType(header)
	var width, height int
	switch mime {
	case "image/png", "image/jpeg":
		config, format, err := image.DecodeConfig(io.NewSectionReader(file, 0, size))
		if err != nil || (mime == "image/png" && format != "png") || (mime == "image/jpeg" && format != "jpeg") {
			return "", "", 0, errors.New("invalid PNG or JPEG header")
		}
		width, height = config.Width, config.Height
	case "image/webp":
		width, height = webpDimensions(header, size)
	default:
		return "", "", 0, errors.New("expected PNG, JPEG or WebP")
	}
	if width <= 0 || height <= 0 || int64(width)*int64(height) > 64_000_000 {
		return "", "", 0, errors.New("invalid or excessive image dimensions")
	}
	h := sha256.New()
	if n, err := io.Copy(h, io.NewSectionReader(file, 0, size)); err != nil || n != size {
		return "", "", 0, errors.Join(err, errors.New("incomplete image"))
	}
	return mime, hex.EncodeToString(h.Sum(nil)), size, nil
}

func webpDimensions(h []byte, size int64) (int, int) {
	if len(h) < 25 || int64(binary.LittleEndian.Uint32(h[4:8]))+8 != size {
		return 0, 0
	}
	n := int64(binary.LittleEndian.Uint32(h[16:20]))
	if n < 5 || 20+n+(n%2) > size {
		return 0, 0
	}
	switch string(h[12:16]) {
	case "VP8 ":
		if n >= 10 && len(h) >= 30 && h[20]&1 == 0 && string(h[23:26]) == "\x9d\x01\x2a" {
			return int(binary.LittleEndian.Uint16(h[26:28]) & 0x3fff), int(binary.LittleEndian.Uint16(h[28:30]) & 0x3fff)
		}
	case "VP8L":
		if h[20] == 0x2f && h[24]&0xe0 == 0 {
			bits := binary.LittleEndian.Uint32(h[21:25])
			return int(bits&0x3fff) + 1, int((bits>>14)&0x3fff) + 1
		}
	case "VP8X":
		if n == 10 && len(h) >= 38 && h[20]&0xc1 == 0 && h[21]|h[22]|h[23] == 0 {
			uint24 := func(b []byte) int { return int(b[0]) | int(b[1])<<8 | int(b[2])<<16 }
			return 1 + uint24(h[24:27]), 1 + uint24(h[27:30])
		}
	}
	return 0, 0
}

// Publish makes a synced, validated, immutable file visible before its database
// row is committed. Content is never overwritten: existing bytes must match.
func Publish(stateDir, staging, path, sha, mime string, size int64) error {
	expected, err := ContentPath(sha, mime)
	if err != nil || path != expected {
		return errors.New("invalid attachment storage path")
	}
	dir := filepath.Join(stateDir, Directory)
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("attachment store must be a directory, not a symlink")
	}
	dest := filepath.Join(stateDir, filepath.FromSlash(path))
	if err := os.Link(staging, dest); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return fmt.Errorf("publish attachment: %w", err)
		}
		existing, err := OpenContent(stateDir, path, sha, mime)
		if err != nil {
			return err
		}
		actualMime, actualSHA, actualSize, inspectErr := Inspect(existing)
		if err := errors.Join(inspectErr, existing.Close()); err != nil {
			return err
		}
		if actualMime != mime || actualSHA != sha || actualSize != size {
			return errors.New("existing attachment content does not match its digest")
		}
	}
	return SyncDirectory(dir)
}

func SyncDirectory(dir string) error {
	// Windows does not support fsync on a directory handle.
	if runtime.GOOS == "windows" {
		return nil
	}
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(f.Sync(), f.Close())
}
