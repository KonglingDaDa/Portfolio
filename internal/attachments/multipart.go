package attachments

import (
	"errors"
	"io"
	"net/http"
)

var ErrUploadTooLarge = errors.New("upload exceeds the size limit")

// ReceiveFile copies one multipart file part without buffering large uploads in memory.
func ReceiveFile(w http.ResponseWriter, r *http.Request, dst io.Writer, limit int64) (string, error) {
	r.Body = http.MaxBytesReader(w, r.Body, limit+(64<<10))
	multipart, err := r.MultipartReader()
	if err != nil {
		return "", errors.New("expected multipart/form-data with a file field")
	}
	part, err := multipart.NextRawPart()
	if err != nil {
		return "", multipartError(err)
	}
	name := part.FileName()
	if part.FormName() != "file" || name == "" || part.Header.Get("Content-Transfer-Encoding") != "" {
		return "", errors.New("expected exactly one multipart file field named file")
	}
	var writeErr error
	n, err := io.Copy(writerFunc(func(p []byte) (int, error) {
		n, e := dst.Write(p)
		writeErr = e
		return n, e
	}), io.LimitReader(part, limit+1))
	if writeErr != nil {
		return "", &uploadWriteError{writeErr}
	}
	if n > limit {
		return "", ErrUploadTooLarge
	}
	if err != nil {
		return "", multipartError(err)
	}
	if _, err := multipart.NextRawPart(); !errors.Is(err, io.EOF) {
		if err == nil {
			return "", errors.New("expected exactly one multipart file field named file")
		}
		return "", multipartError(err)
	}
	return name, nil
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

type uploadWriteError struct{ Err error }

func (e *uploadWriteError) Error() string { return "write uploaded file: " + e.Err.Error() }
func (e *uploadWriteError) Unwrap() error { return e.Err }

func multipartError(err error) error {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return ErrUploadTooLarge
	}
	return errors.New("invalid multipart upload")
}
