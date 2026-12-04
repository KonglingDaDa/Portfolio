package memory

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestDOCXNearMarkdownLimitWithEmptyTables(t *testing.T) {
	body := `<document><body><p><r><t>` + strings.Repeat("a", maxDOCXMarkdownBytes-3) + `</t></r></p>`
	for _, tc := range []struct {
		name, tables string
		wantError    bool
	}{
		{"at limit", "<tbl/>", false},
		{"over limit", "<tbl/><tbl/>", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			archive := docxFixture(t, body+tc.tables+`</body></document>`, true)
			file, err := os.CreateTemp(t.TempDir(), "limit-*.docx")
			if err != nil {
				t.Fatal(err)
			}
			defer file.Close()
			if _, err = file.Write(archive); err != nil {
				t.Fatal(err)
			}
			md, err := docxMarkdown(context.Background(), file)
			if tc.wantError {
				if err == nil || !strings.Contains(err.Error(), "exceeds 4 MiB") {
					t.Fatal("empty table bypassed Markdown limit", err)
				}
			} else if err != nil || len(md) != maxDOCXMarkdownBytes {
				t.Fatal("exact limit rejected", len(md), err)
			}
		})
	}
}

func TestDOCXEmbeddingBatchesAndIdempotency(t *testing.T) {
	db, _, root := fixture(t)
	mux := http.NewServeMux()
	calls, embedded := 0, 0
	engine, err := RegisterRoutes(mux, db, root, WithEmbedder(func(_ context.Context, texts []string) (string, [][]float32, error) {
		if len(texts) > 32 || len(texts) == 0 {
			t.Errorf("embedding batch %d", len(texts))
		}
		calls++
		embedded += len(texts)
		vectors := make([][]float32, len(texts))
		for i := range vectors {
			vectors[i] = []float32{1, 2}
		}
		return "fixture", vectors, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	var xml strings.Builder
	xml.WriteString("<document><body>")
	for i := 0; i < 70; i++ {
		fmt.Fprintf(&xml, "<p><r><t>record %d %s</t></r></p>", i, strings.Repeat("review ", 150))
	}
	xml.WriteString("</body></document>")
	archive := docxFixture(t, xml.String(), true)
	first := docxRequest(t, mux, archive, 200)
	var result c.MemoryImportMarkdownResult
	if err = json.Unmarshal(first.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if calls < 2 || embedded != result.Imported {
		t.Fatal("batch coverage", calls, embedded, result.Imported)
	}
	before := calls
	second := docxRequest(t, mux, archive, 200)
	var again c.MemoryImportMarkdownResult
	if err = json.Unmarshal(second.Body.Bytes(), &again); err != nil {
		t.Fatal(err)
	}
	if result.Skipped == 0 || again.Imported != 0 || again.Skipped != result.Imported+result.Skipped || calls != before {
		t.Fatal("idempotency", again, calls, before)
	}
	status, err := engine.Status(context.Background(), db)
	if err != nil || status.EmbeddingCount != result.Imported || status.IndexedCount != result.Imported {
		t.Fatal(status, err)
	}
}

func docxFixture(t *testing.T, xmlText string, includeDocument bool) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	media, err := z.Create("word/media/dummy.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = media.Write(bytes.Repeat([]byte("DO_NOT_EXTRACT_IMAGE"), 1<<15)); err != nil {
		t.Fatal(err)
	}
	if includeDocument {
		w, err := z.Create("word/document.xml")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.WriteString(w, xmlText); err != nil {
			t.Fatal(err)
		}
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}
func docxRequest(t *testing.T, mux *http.ServeMux, data []byte, want int) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", "book.docx")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = file.Write(data); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"title": "交易手册", "tags": "[\"纪律\",\"结构\"]", "workbook_id": live} {
		if err = form.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	if err = form.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", c.APIPrefix+"/memory/import-docx", &body)
	r.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("docx %d want %d: %s", w.Code, want, w.Body.String())
	}
	return w
}
func TestDOCXHTTPTextOnlyHeadingsTablesAndLimits(t *testing.T) {
	db, _, root := fixture(t)
	mux := http.NewServeMux()
	engine, err := RegisterRoutes(mux, db, root)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	xmlText := `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一篇 结构</w:t></w:r></w:p><w:p><w:r><w:t>第二章 执行</w:t></w:r></w:p><w:p><w:r><w:t>` + strings.Repeat("等待确认再记录，遵守复盘纪律。", 160) + `</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>2.1 实例</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>形态</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>动作</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>楔形</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>核查证据</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`
	archive := docxFixture(t, xmlText, true)
	response := docxRequest(t, mux, archive, 200)
	var result c.MemoryImportMarkdownResult
	if err = json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Imported < 3 {
		t.Fatal("not chunked", result.Imported)
	}
	tableFound := false
	for _, entry := range result.Entries {
		if entry.SourceType != "DOCX_IMPORT" || entry.Kind != c.MemoryKindBookNote || entry.WorkbookID == nil || *entry.WorkbookID != live || !strings.HasPrefix(entry.ContentMD, "> 出处：《交易手册》") || strings.Contains(entry.ContentMD, "DO_NOT_EXTRACT_IMAGE") {
			t.Fatal(entry)
		}
		if strings.Contains(entry.ContentMD, "| 楔形") && strings.Contains(entry.ContentMD, "--- |") && strings.Contains(entry.ContentMD, "第一篇 结构 / 第二章 执行 / 2.1 实例") {
			tableFound = true
		}
	}
	if !tableFound {
		t.Fatal("missing Markdown table/heading ancestry")
	}
	repeated := docxRequest(t, mux, archive, 200)
	var again c.MemoryImportMarkdownResult
	if err = json.Unmarshal(repeated.Body.Bytes(), &again); err != nil {
		t.Fatal(err)
	}
	if again.Imported != 0 || again.Skipped != result.Imported {
		t.Fatal(again)
	}
	docxRequest(t, mux, []byte("not zip"), 400)
	docxRequest(t, mux, docxFixture(t, "", false), 400)
	docxRequest(t, mux, docxFixture(t, "<w:document>", true), 400)
	docxRequest(t, mux, docxFixture(t, "<document>"+strings.Repeat("a", int(maxDocumentXMLBytes))+"</document>", true), 400)
	// R1 P1-3: wide sparse table (>32 cols) must be rejected immediately without quadratic Markdown amplification.
	wideCells := strings.Repeat("<w:tc><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc>", 40)
	sparseWideXML := `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr>` + wideCells + `</w:tr></w:tbl></w:body></w:document>`
	docxRequest(t, mux, docxFixture(t, sparseWideXML, true), 400)
	// R2 P2-2: pre-cancelled context must fail immediately even on a tiny DOCX.
	cancelledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	tmpDocx := filepath.Join(t.TempDir(), "tiny.docx")
	if err = os.WriteFile(tmpDocx, archive, 0600); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(tmpDocx)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = docxMarkdown(cancelledCtx, f); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	// R1-Audit P1-2: 1 MiB Heading1 + 2 MiB ASCII body must stay tightly bounded (no GiB breadcrumb amplification).
	hugeHeading := strings.Repeat("H", 1<<20)
	var twoMiBBody strings.Builder
	for i := 0; i < 2048; i++ {
		fmt.Fprintf(&twoMiBBody, "<w:p><w:r><w:t>block-%04d-%s</w:t></w:r></w:p>", i, strings.Repeat("x", 1000))
	}
	hugeHeadingXML := `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>` + hugeHeading + `</w:t></w:r></w:p>` + twoMiBBody.String() + `</w:body></w:document>`
	boundedResp := docxRequest(t, mux, docxFixture(t, hugeHeadingXML, true), 200)
	var boundedRes c.MemoryImportMarkdownResult
	if err = json.Unmarshal(boundedResp.Body.Bytes(), &boundedRes); err != nil {
		t.Fatal(err)
	}
	totalStored := 0
	for _, e := range boundedRes.Entries {
		if len(e.Title) > 4096 {
			t.Fatalf("oversized chunk title %d", len(e.Title))
		}
		totalStored += len(e.Title) + len(e.ContentMD)
	}
	if totalStored > maxChunkedOutputBytes {
		t.Fatalf("amplified output %d > %d", totalStored, maxChunkedOutputBytes)
	}

	// Sibling sweep on /import-markdown: 1 MiB Markdown heading + 2 MiB body stays bounded, and >4096 tiny sections returns error.
	mdHuge := "# " + hugeHeading + "\n\n" + strings.Repeat(strings.Repeat("y", 900)+"\n\n", 2100)
	mdRes, err := engine.ImportMarkdown(context.Background(), db, c.MemoryImportMarkdownRequest{Title: "Markdown 手册", Markdown: mdHuge})
	if err != nil || mdRes.Imported == 0 {
		t.Fatalf("expected bounded Markdown import success, got %+v err=%v", mdRes, err)
	}
	manySections := strings.Repeat("# S\na\n", maxImportChunks+10)
	if _, err = engine.ImportMarkdown(context.Background(), db, c.MemoryImportMarkdownRequest{Title: "过多小节", Markdown: manySections}); err == nil {
		t.Fatal("expected >maxImportChunks rejection")
	}
	if _, err = chunkMarkdown(cancelledCtx, "已取消", "# 标题\n正文"); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected chunkMarkdown context.Canceled, got %v", err)
	}

	if err = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if strings.HasPrefix(d.Name(), ".docx-") || strings.HasSuffix(d.Name(), ".png") {
			return fmt.Errorf("left extracted/temp file: %s", path)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
