package attachments

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func TestUploadAndRead(t *testing.T) {
	state := t.TempDir()
	database, err := db.Open(state)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := database.Close(); err != nil {
			t.Error(err)
		}
	})
	mux := http.NewServeMux()
	RegisterRoutes(mux, database, state)
	img := image.NewRGBA(image.Rect(0, 0, 2, 3))
	img.Set(0, 0, color.White)
	var picture, jpg bytes.Buffer
	if err := png.Encode(&picture, img); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&jpg, img, nil); err != nil {
		t.Fatal(err)
	}
	webp, err := base64.StdEncoding.DecodeString("UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoCAAMAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==")
	if err != nil {
		t.Fatal(err)
	}
	lossless, err := base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAYAAEAcQERGIiP4HAA==")
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, mime string
		data       []byte
	}{
		{"png", "image/png", picture.Bytes()}, {"jpeg", "image/jpeg", jpg.Bytes()}, {"webp", "image/webp", webp}, {"webp_lossless", "image/webp", lossless},
	} {
		t.Run(tt.name, func(t *testing.T) {
			first := performUpload(t, mux, "file", "a.bin", tt.data, 201)
			second := performUpload(t, mux, "file", "b.bin", tt.data, 200)
			if first != second || first.MimeType != tt.mime || first.Filename != "a.bin" {
				t.Fatalf("dedupe or MIME mismatch: %+v / %+v", first, second)
			}
			req := httptest.NewRequest("GET", first.URL, nil)
			got := httptest.NewRecorder()
			mux.ServeHTTP(got, req)
			if got.Code != 200 || got.Header().Get("Content-Type") != tt.mime || !bytes.Equal(got.Body.Bytes(), tt.data) {
				t.Fatalf("GET %d (%s)", got.Code, got.Header().Get("Content-Type"))
			}
			req.Header.Set("If-None-Match", got.Header().Get("ETag"))
			got = httptest.NewRecorder()
			mux.ServeHTTP(got, req)
			if got.Code != 304 {
				t.Fatalf("cache validator: %d", got.Code)
			}
		})
	}
	entries, err := os.ReadDir(filepath.Join(state, Directory))
	if err != nil || len(entries) != 4 {
		t.Fatalf("blob set: %v %v", entries, err)
	}
	performUpload(t, mux, "file", "fake.png", []byte("<html>"), 400)
	performUpload(t, mux, "file", "fake.png", picture.Bytes()[:10], 400)
	performUpload(t, mux, "wrong", "real.png", picture.Bytes(), 400)
	performUpload(t, mux, "file", "large.png", make([]byte, MaxImageBytes+1), 413)
	var id string
	if err := database.QueryRow("SELECT id FROM attachments LIMIT 1").Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec("UPDATE attachments SET rel_path='../ledger.db' WHERE id=?", id); err != nil {
		t.Fatal(err)
	}
	got := httptest.NewRecorder()
	mux.ServeHTTP(got, httptest.NewRequest("GET", c.APIPrefix+"/attachments/"+id, nil))
	if got.Code != 500 {
		t.Fatalf("untrusted path returned %d", got.Code)
	}
}

func TestConcurrentUploadDeduplicates(t *testing.T) {
	state := t.TempDir()
	database, err := db.Open(state)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	mux := http.NewServeMux()
	RegisterRoutes(mux, database, state)
	var img bytes.Buffer
	if err := png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	const n = 8
	var wg sync.WaitGroup
	results := make(chan *httptest.ResponseRecorder, n)
	for i := 0; i < n; i++ {
		req := uploadRequest(t, "file", "same.png", img.Bytes())
		wg.Add(1)
		go func() { defer wg.Done(); got := httptest.NewRecorder(); mux.ServeHTTP(got, req); results <- got }()
	}
	wg.Wait()
	close(results)
	var id string
	var created int
	for got := range results {
		switch got.Code {
		case 201:
			created++
		case 200:
		default:
			t.Fatalf("upload returned %d: %s", got.Code, got.Body)
		}
		var a c.Attachment
		if err := json.Unmarshal(got.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		if id == "" {
			id = a.ID
		}
		if id != a.ID {
			t.Fatalf("duplicate attachment IDs: %q, %q", id, a.ID)
		}
	}
	if created != 1 || id == "" {
		t.Fatalf("expected just one attachment to be created, got %d", created)
	}
}

func performUpload(t *testing.T, mux *http.ServeMux, field, name string, data []byte, want int) c.Attachment {
	t.Helper()
	got := httptest.NewRecorder()
	mux.ServeHTTP(got, uploadRequest(t, field, name, data))
	if got.Code != want {
		t.Fatalf("upload: got %d want %d: %s", got.Code, want, got.Body)
	}
	var out c.Attachment
	if want < 300 {
		if err := json.Unmarshal(got.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func uploadRequest(t *testing.T, field, name string, data []byte) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	part, err := form.CreateFormFile(field, name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", c.APIPrefix+"/attachments", &buf)
	req.Header.Set("Content-Type", form.FormDataContentType())
	return req
}
