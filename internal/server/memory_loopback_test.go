package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

// Use the production router: isolated memory tests without the injected AI
// adapter cannot catch a disabled optional provider blocking lexical storage.
func TestMemoryOptionalEmbeddingLoopback(t *testing.T) {
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	handler, cleanup, err := server.NewRouterWithCleanup(database, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cleanup() })
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	call := func(method, path, body string, status int) []byte {
		return exchange(t, srv, method, c.APIPrefix+path, body, nil, status)
	}
	imported := decode[c.MemoryImportMarkdownResult](t, call("POST", "/memory/import-markdown", `{"title":"执行笔记","markdown":"## 反手\n止损后秒反手与逆价亏损加仓","tags":[]}`, 200))
	if imported.Imported != 1 || imported.Entries[0].EmbeddingDims != 0 {
		t.Fatalf("lexical import: %+v", imported)
	}
	entry := decode[c.MemoryEntry](t, call("POST", "/memory/entries", `{"kind":"BOOK_NOTE","title":"反手证据","content_md":"反手前核对成交","tags":[]}`, 201))
	if entry.EmbeddingModel != "" || entry.EmbeddingDims != 0 {
		t.Fatalf("unexpected embedding: %+v", entry)
	}
	searchPath := "/memory/search?q=" + url.QueryEscape("反手")
	assertLexical := func() {
		t.Helper()
		found := decode[c.MemorySearchResponse](t, call("GET", searchPath, "", 200))
		if found.RetrievalMode != "FTS5_LEXICAL" || len(found.Hits) != 2 {
			t.Fatalf("lexical search: %+v", found)
		}
	}
	assertLexical()

	// Enabling an unhealthy provider is a real error, never silently lexical.
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "fixture embedding outage", http.StatusServiceUnavailable)
	}))
	t.Cleanup(upstream.Close)
	config, err := json.Marshal(map[string]any{"embedding": map[string]any{"enabled": true, "base_url": upstream.URL + "/v1", "model": "fixture-vector"}})
	if err != nil {
		t.Fatal(err)
	}
	call("PUT", "/settings/ai", string(config), 200)
	call("GET", searchPath, "", 500)
	call("POST", "/memory/import-markdown", `{"title":"不应写入","markdown":"上游失败时不能部分保存","tags":[]}`, 500)
	call("POST", "/memory/entries", `{"kind":"BOOK_NOTE","title":"不应写入","content_md":"上游失败时不能部分保存","tags":[]}`, 500)
	status := decode[c.MemoryStatus](t, call("GET", "/memory/status", "", 200))
	if status.EntryCount != 2 {
		t.Fatalf("failed embedding persisted partial entries: %+v", status)
	}
	// Runtime disable must take effect without restarting the router.
	call("PUT", "/settings/ai", `{"embedding":{"enabled":false}}`, 200)
	assertLexical()
}
