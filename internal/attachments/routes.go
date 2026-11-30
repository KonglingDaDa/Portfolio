// Package attachments owns immutable, content-addressed journal screenshots.
package attachments

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	const prefix = c.APIPrefix + "/attachments"
	mux.HandleFunc("POST "+prefix, func(w http.ResponseWriter, r *http.Request) { upload(w, r, database, stateDir) })
	mux.HandleFunc("GET "+prefix+"/{id}", func(w http.ResponseWriter, r *http.Request) { get(w, r, database, stateDir) })
}

const columns = "id, filename, mime_type, rel_path, size_bytes, sha256, created_at"

func scan(row *sql.Row) (v c.Attachment, path string, err error) {
	var created string
	if err = row.Scan(&v.ID, &v.Filename, &v.MimeType, &path, &v.SizeBytes, &v.SHA256, &created); err == nil {
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
		v.URL = c.APIPrefix + "/attachments/" + url.PathEscape(v.ID)
	}
	return v, path, err
}

func upload(w http.ResponseWriter, r *http.Request, database *sql.DB, stateDir string) {
	file, err := os.CreateTemp(stateDir, ".attachment-*")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	stage := file.Name()
	defer func() {
		if err := os.Remove(stage); err != nil {
			slog.WarnContext(r.Context(), "remove attachment staging file", "error", err)
		}
	}()
	image, err := receiveImage(w, r, file)
	if err != nil {
		WriteUploadError(w, r, err)
		return
	}
	result, created, err := commitImage(r.Context(), database, stateDir, stage, image)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	c.WriteJSON(w, status, result)
}

type stagedImage struct {
	filename, mime, sha string
	size                int64
}

func receiveImage(w http.ResponseWriter, r *http.Request, file *os.File) (image stagedImage, err error) {
	defer func() {
		if e := file.Close(); e != nil {
			err = &uploadWriteError{errors.Join(err, e)}
		}
	}()
	filename, err := ReceiveFile(w, r, file, MaxImageBytes)
	if err != nil {
		return image, err
	}
	image.filename = strings.TrimSpace(filename[strings.LastIndexAny(filename, "/\\")+1:])
	if image.filename == "" || image.filename == "." || image.filename == ".." || len(image.filename) > 255 || strings.ContainsAny(image.filename, "\r\n\x00") {
		return image, errors.New("invalid attachment filename")
	}
	image.mime, image.sha, image.size, err = Inspect(file)
	if err != nil {
		return image, err
	}
	if err := file.Sync(); err != nil {
		return image, &uploadWriteError{err}
	}
	return image, nil
}

func commitImage(ctx context.Context, database *sql.DB, stateDir, stage string, image stagedImage) (result c.Attachment, created bool, err error) {
	path, err := ContentPath(image.sha, image.mime)
	if err != nil {
		return result, false, err
	}
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	result, existingPath, err := scan(tx.QueryRowContext(ctx, "SELECT "+columns+" FROM attachments WHERE sha256=?", image.sha))
	switch {
	case errors.Is(err, sql.ErrNoRows):
		created = true
		result, _, err = scan(tx.QueryRowContext(ctx, "INSERT INTO attachments (id,filename,mime_type,rel_path,size_bytes,sha256) VALUES (?,?,?,?,?,?) RETURNING "+columns, "att_"+rand.Text(), image.filename, image.mime, path, image.size, image.sha))
	case err == nil && (result.MimeType != image.mime || existingPath != path || result.SizeBytes != image.size):
		err = errors.New("attachment metadata does not match uploaded content")
	}
	if err != nil {
		return result, false, err
	}
	if err := Publish(stateDir, stage, path, image.sha, image.mime, image.size); err != nil {
		return result, false, err
	}
	return result, created, tx.Commit()
}

func get(w http.ResponseWriter, r *http.Request, database *sql.DB, stateDir string) {
	v, path, err := scan(database.QueryRowContext(r.Context(), "SELECT "+columns+" FROM attachments WHERE id=?", r.PathValue("id")))
	if errors.Is(err, sql.ErrNoRows) {
		c.WriteError(w, http.StatusNotFound, c.CodeNotFound, "Attachment not found")
		return
	}
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	file, err := OpenContent(stateDir, path, v.SHA256, v.MimeType)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer file.Close()
	st, err := file.Stat()
	if err != nil || st.Size() != v.SizeBytes || v.SizeBytes > MaxImageBytes {
		c.InternalError(w, r, errors.Join(err, errors.New("attachment size does not match metadata")))
		return
	}
	w.Header().Set("Content-Type", v.MimeType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// Restore can change which bytes an ID points to; use the digest to revalidate.
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", `"`+v.SHA256+`"`)
	http.ServeContent(w, r, v.Filename, time.Time{}, file)
}

func WriteUploadError(w http.ResponseWriter, r *http.Request, err error) {
	var writeError *uploadWriteError
	switch {
	case errors.As(err, &writeError):
		c.InternalError(w, r, err)
	case errors.Is(err, ErrUploadTooLarge):
		c.WriteError(w, http.StatusRequestEntityTooLarge, c.CodeInvalidRequest, err.Error())
	default:
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, err.Error())
	}
}
