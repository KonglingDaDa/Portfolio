package ai

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func TestAISettingsAndGateway(t *testing.T) {
	t.Setenv("PORTFOLIO_AI_MAX_TOKENS", "-15") // Invalid overrides retain the per-operation defaults.
	t.Setenv("PORTFOLIO_AI_MODEL", "")
	t.Setenv("PORTFOLIO_AI_BASE_URL", "")
	t.Setenv("PORTFOLIO_AI_API_KEY", "")
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	const key = "fixture-only-" + "1234"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer "+key {
			t.Errorf("bad request method, path or Authorization header")
			w.WriteHeader(401)
			return
		}
		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) != 2 || req.Model != "mock-model" {
			t.Errorf("invalid completion request: %v", err)
			w.WriteHeader(400)
			return
		}
		content := "OK"
		switch system := req.Messages[0].Content; {
		case system == translatePrompt:
			if req.ResponseFormat["type"] != "json_object" || !strings.Contains(req.Messages[1].Content, "Always In") {
				t.Error("missing translation context")
			}
			if req.MaxTokens != 8192 {
				t.Errorf("translation token budget: got %d, want 8192", req.MaxTokens)
			}
			content = `{"chinese_translation":"保持 Always In 并观察 Wedge"}`
		case strings.HasPrefix(system, diagnosisPrompt):
			if req.MaxTokens != 8192 {
				t.Errorf("diagnosis token budget: got %d, want 8192", req.MaxTokens)
			}
			for _, s := range []string{`"id":"test-trade"`, `"net_pnl":"-10"`, `"danger_note":"Bad stop"`, `"max_daily_trades"`} {
				if !strings.Contains(req.Messages[1].Content, s) {
					t.Errorf("missing evidence: %s", s)
				}
			}
			content = `{"executive_summary":"总结","edge_note":"优势","danger_note":"风险","execution_notes":[{"category":"风控","comment":"调整止损","trade_id":"test-trade"}],"lessons":[{"title":"止损","action":"守纪律"}]}`
		default:
			if req.MaxTokens != 512 {
				t.Errorf("connection token budget: got %d, want 512", req.MaxTokens)
			}
		}
		if _, err := fmt.Fprintf(w, `{"choices":[{"finish_reason":"stop","message":{"content":%q}}]}`, content); err != nil {
			t.Error(err)
		}
	}))
	defer gateway.Close()
	mux := http.NewServeMux()
	RegisterRoutes(mux, database, dir)
	RegisterSettingsRoutes(mux, database, dir)
	const settings = c.APIPrefix + "/settings/ai"
	const translate = c.APIPrefix + "/ai/translate"
	const diagnose = c.APIPrefix + "/ai/diagnose-day"
	get := func() c.AIConfig { return decodeResponse[c.AIConfig](t, exchange(t, mux, "GET", settings, "", 200)) }
	if v := get(); v.Configured || v.HasAPIKey || v.BaseURL != defaultBaseURL {
		t.Fatalf("invalid defaults: %+v", v)
	}
	assertCode(t, exchange(t, mux, "POST", translate, `{"english_text":"Test"}`, 503), c.CodeAIUnconfigured)
	exchange(t, mux, "PUT", settings, `{"base_url":"http://example.invalid/v1","model":"mock-model"}`, 400)
	config := fmt.Sprintf(`{"base_url":%q,"model":"mock-model","api_key":%q}`, gateway.URL+"/v1", key)
	payload := exchange(t, mux, "PUT", settings, config, 200)
	if strings.Contains(string(payload), key) {
		t.Fatal("secret in API response")
	}
	v := decodeResponse[c.AIConfig](t, payload)
	if !v.HasAPIKey || !v.Configured || v.APIKeyPreview != "••••1234" {
		t.Fatalf("invalid public configuration: %+v", v)
	}
	var stored string
	if err := database.QueryRow("SELECT value_json FROM app_settings WHERE key='ai_config'").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, key) || !strings.Contains(stored, "sealed_api_key") {
		t.Fatal("plaintext or missing durable secret")
	}
	if _, err := os.Stat(filepath.Join(dir, localKeyFile)); err != nil {
		t.Fatal(err)
	}
	exchange(t, mux, "PUT", settings, fmt.Sprintf(`{"base_url":%q,"model":"mock-model","api_key":""}`, gateway.URL+"/v1"), 200)
	exchange(t, mux, "PUT", settings, `{"base_url":"http://127.0.0.1:1/v1","model":"mock-model"}`, 400)
	t.Setenv("PORTFOLIO_AI_MAX_TOKENS", "64")
	if v := decodeResponse[c.AIConnectionResult](t, exchange(t, mux, "POST", settings+"/test", "", 200)); !v.Reachable || v.Model != "mock-model" {
		t.Fatalf("bad connection result: %+v", v)
	}
	t.Setenv("PORTFOLIO_AI_MAX_TOKENS", "-15")
	if v := decodeResponse[c.TranslateResponse](t, exchange(t, mux, "POST", translate, `{"english_text":"Always In after a Wedge"}`, 200)); v.EnglishText != "Always In after a Wedge" || !strings.Contains(v.ChineseTranslation, "Wedge") {
		t.Fatalf("bad translation: %+v", v)
	}
	if _, err := database.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl) VALUES ('test-trade','wb_default_live','GC','2026-06-01','2026-06-01T01:00:00Z',1,'LONG','100','-10'); INSERT INTO daily_reviews(trading_day,workbook_id,danger_note) VALUES ('2026-06-01','wb_default_live','Bad stop')`); err != nil {
		t.Fatal(err)
	}
	exchange(t, mux, "POST", diagnose, `{"workbook_id":"missing","trading_day":"2026-06-01"}`, 404)
	exchange(t, mux, "POST", diagnose, `{"workbook_id":"wb_default_live","trading_day":"2026-02-30"}`, 400)
	out := decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", diagnose, `{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`, 200))
	if len(out.ExecutionNotes) != 1 || out.ExecutionNotes[0].TradeID == nil || *out.ExecutionNotes[0].TradeID != "test-trade" || len(out.Lessons) != 1 {
		t.Fatalf("bad diagnosis: %+v", out)
	}
	payload = exchange(t, mux, "PUT", settings, fmt.Sprintf(`{"base_url":%q,"model":"mock-model","clear_api_key":true}`, gateway.URL+"/v1"), 200)
	if v := decodeResponse[c.AIConfig](t, payload); v.HasAPIKey || v.APIKeyPreview != "" || !v.Configured {
		t.Fatalf("key did not clear: %+v", v)
	}
}

func TestGatewayFailures(t *testing.T) {
	const request = `{"english_text":"Always In"}`
	for _, tt := range []struct {
		name, content        string
		remoteStatus, status int
		code                 c.ErrorCode
	}{
		{"malformed_envelope", `{"choices":`, 200, 502, c.CodeUpstream},
		{"malformed_content", `{"choices":[{"message":{"content":"{oops"}}]}`, 200, 502, c.CodeUpstream},
		{"bad_shape", `{"choices":[{"message":{"content":"{\"chinese_translation\":\"Always In\",\"extra\":1}"}}]}`, 200, 502, c.CodeUpstream},
		{"missing_term", `{"choices":[{"message":{"content":"{\"chinese_translation\":\"无术语\"}"}}]}`, 200, 502, c.CodeUpstream},
		{"unauthorized", "provider-private-error", 401, 502, c.CodeUpstream},
		{"timeout", "", 0, 504, c.CodeTimeout},
	} {
		t.Run(tt.name, func(t *testing.T) {
			g := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tt.remoteStatus == 0 {
					if _, err := io.Copy(io.Discard, r.Body); err != nil {
						return
					}
					select {
					case <-r.Context().Done():
					case <-time.After(time.Second):
					}
					return
				}
				w.WriteHeader(tt.remoteStatus)
				if _, err := w.Write([]byte(tt.content)); err != nil {
					t.Error(err)
				}
			}))
			defer g.Close()
			t.Setenv("PORTFOLIO_AI_BASE_URL", g.URL+"/v1")
			t.Setenv("PORTFOLIO_AI_MODEL", "mock")
			t.Setenv("PORTFOLIO_AI_API_KEY", "")
			dir := t.TempDir()
			database, err := db.Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer database.Close()
			s := newService(database, dir)
			client := *s.client
			client.Timeout = 200 * time.Millisecond
			s.client = &client
			payload := exchange(t, http.HandlerFunc(s.translate), "POST", c.APIPrefix+"/ai/translate", request, tt.status)
			assertCode(t, payload, tt.code)
			if strings.Contains(string(payload), "provider-private-error") {
				t.Fatal("provider error body was exposed")
			}
		})
	}
}

func TestGatewayDoesNotFollowRedirect(t *testing.T) {
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("gateway redirect was followed")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer receiver.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, receiver.URL, http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	t.Setenv("PORTFOLIO_AI_BASE_URL", redirect.URL+"/v1")
	t.Setenv("PORTFOLIO_AI_MODEL", "mock")
	t.Setenv("PORTFOLIO_AI_API_KEY", "fixture-only-"+"1234")
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	s := newService(database, dir)
	payload := exchange(t, http.HandlerFunc(s.translate), "POST", c.APIPrefix+"/ai/translate", `{"english_text":"Example"}`, 502)
	assertCode(t, payload, c.CodeUpstream)
}

func exchange(t *testing.T, h http.Handler, method, path, body string, status int) []byte {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
	}
	return w.Body.Bytes()
}

func decodeResponse[T any](t *testing.T, raw []byte) (out T) {
	t.Helper()
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}
func assertCode(t *testing.T, raw []byte, code c.ErrorCode) {
	t.Helper()
	if got := decodeResponse[c.ErrorResponse](t, raw).Error.Code; got != code {
		t.Fatalf("error code got %s want %s", got, code)
	}
}
