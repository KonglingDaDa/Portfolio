package ai

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

func isolatedAI(t *testing.T) service {
	t.Helper()
	for _, key := range []string{"PORTFOLIO_AI_BASE_URL", "PORTFOLIO_AI_MODEL", "PORTFOLIO_AI_API_KEY", "PORTFOLIO_AI_MAX_TOKENS"} {
		t.Setenv(key, "")
	}
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	return newService(database, dir)
}
func configMain(t *testing.T, s service, url, model string) provider {
	t.Helper()
	p, err := s.saveConfig(context.Background(), url, model, "fixture-only-main-key", false)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func completion(w http.ResponseWriter, content string) {
	json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"content": content, "reasoning_content": "private chain must never be stored"}}}})
}
func setZen(t *testing.T, s service, on bool) {
	t.Helper()
	_, err := s.database.Exec("INSERT INTO app_settings(key,value_json) VALUES ('zen_mode',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", fmt.Sprint(on))
	if err != nil {
		t.Fatal(err)
	}
}
func addEvidenceTrade(t *testing.T, s service) {
	t.Helper()
	_, err := s.database.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,multiplier_snapshot,net_pnl,gross_pnl,total_qty,avg_entry_price,initial_risk_1r,realized_r,notes_md) VALUES ('trade-1','wb_default_live','GC','2026-06-01','2026-06-01T14:00:00Z','2026-06-01T14:30:00Z',1,'LONG','100','903.75','910','7','2111.25','300','3.0125','Profit $903.75 at 2111.25 with 7 contracts'); INSERT INTO trade_review_meta(trade_id,revision) VALUES('trade-1',3)`)
	if err != nil {
		t.Fatal(err)
	}
}

func TestReasoningProtocolsAndFallback(t *testing.T) {
	for _, model := range []string{"deepseek-v4-pro", "deepseek-reasoner", "o1-mini", "o3", "o4-mini", "gpt-5.1"} {
		t.Run(model, func(t *testing.T) {
			s := isolatedAI(t)
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				var budget int
				field := "max_tokens"
				other := "max_completion_tokens"
				if !strings.HasPrefix(model, "deepseek") {
					field, other = other, field
				}
				if _, ok := body[other]; ok {
					t.Errorf("unexpected %s", other)
				}
				json.Unmarshal(body[field], &budget)
				if budget != 8192 {
					t.Errorf("budget %d", budget)
				}
				n := calls.Add(1)
				if n == 1 {
					if body["response_format"] == nil {
						t.Error("missing structured format")
					}
					w.WriteHeader(400)
					io.WriteString(w, `{"error":{"message":"response_format json_object is not supported"}}`)
					return
				}
				if body["response_format"] != nil {
					t.Error("fallback retained format")
				}
				completion(w, "```json\n{\"ok\":true}\n```")
			}))
			defer upstream.Close()
			p := configMain(t, s, upstream.URL+"/v1", model)
			text, err := s.complete(context.Background(), p, "JSON only", `{"test":true}`, true, 0)
			if err != nil || text != `{"ok":true}` || calls.Load() != 2 {
				t.Fatalf("response %q calls %d err %v", text, calls.Load(), err)
			}
		})
	}
}
func TestReasoningFailureMessages(t *testing.T) {
	for _, tt := range []struct{ name, finish, content, reasoning, want string }{
		{"reasoning_budget", "length", "", "thinking", "思考链耗尽"},
		{"output_budget", "length", `{"partial":`, "", "输出被截断"},
		{"refusal", "content_filter", "", "", "拒绝"},
		{"reasoning_only", "stop", "", "thinking", "未返回正文"},
		{"broken_fence", "stop", "```json\n{}", "", "未闭合"},
		{"broken_json", "stop", "```json\n{\n```", "", "不完整"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"finish_reason": tt.finish, "message": map[string]any{"content": tt.content, "reasoning_content": tt.reasoning}}}})
			_, err := readCompletion(context.Background(), strings.NewReader(string(raw)))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("got %v want %s", err, tt.want)
			}
		})
	}
}
func TestVersionedCredentialPurposeAndPortableBackup(t *testing.T) {
	s := isolatedAI(t)
	ctx := context.Background()
	base := "https://example.com/v1"
	key := "fixture-only-old-key"
	aead, err := localAEAD(s.stateDir, true)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, aead.NonceSize())
	rand.Read(nonce)
	legacy := base64.RawStdEncoding.EncodeToString(aead.Seal(nonce, nonce, []byte(key), []byte(base)))
	p := provider{storedConfig: storedConfig{BaseURL: base, Model: "deepseek-v4-pro", SealedKey: legacy}}
	got, err := p.apiKey(s.stateDir)
	if err != nil || got != key {
		t.Fatalf("legacy unavailable: %v", err)
	}
	raw, _ := json.Marshal(p.storedConfig)
	if _, err = s.database.Exec("INSERT INTO app_settings(key,value_json) VALUES ('ai_config',?)", string(raw)); err != nil {
		t.Fatal(err)
	}
	loaded, err := loadProvider(ctx, s.database)
	if err != nil {
		t.Fatal(err)
	}
	if got, err = loaded.apiKey(s.stateDir); err != nil || got != key {
		t.Fatal("stored legacy unavailable")
	}
	sealed, err := sealPurposeKey(s.stateDir, "JEV", base, key)
	if err != nil || !strings.HasPrefix(sealed, "v2:") {
		t.Fatalf("v2 %v", err)
	}
	p.SealedKey = sealed
	p.purpose = "JEV"
	if got, err = p.apiKey(s.stateDir); err != nil || got != key {
		t.Fatalf("v2 unavailable: %v", err)
	}
	for _, purpose := range []string{"MAIN", "SEARCH", "EMBEDDING"} {
		p.purpose = purpose
		if _, err = p.apiKey(s.stateDir); err == nil {
			t.Fatalf("credential transplant accepted: %s", purpose)
		}
	}
	p.purpose = "JEV"
	p.BaseURL = "https://different.example/v1"
	if _, err = p.apiKey(s.stateDir); err == nil {
		t.Fatal("URL transplant accepted")
	}
	mux := http.NewServeMux()
	RegisterSettingsRoutes(mux, s.database, s.stateDir)
	response := exchange(t, mux, "PUT", c.APIPrefix+"/settings/ai", `{"max_tokens":16384,"jev":{"enabled":true,"api_key":"fixture-only-jev-key"},"embedding":{"enabled":true,"base_url":"https://embedding.example","model":"e","api_key":"fixture-only-embed-key"},"search":{"enabled":true,"api_key":"fixture-only-search-key"}}`, 200)
	public := decodeResponse[c.AIConfig](t, response)
	if public.MaxTokens != 16384 || public.Model != "deepseek-v4-pro" || public.Jev.Model != "jev-latest" || len(public.Search.AllowDomains) != 8 {
		t.Fatalf("bad config %+v", public)
	}
	if strings.Contains(string(response), "fixture-only") {
		t.Fatal("secret leaked")
	}
	upgraded, err := loadProvider(ctx, s.database)
	if err != nil || !strings.HasPrefix(upgraded.SealedKey, "v2:") {
		t.Fatalf("legacy save did not migrate: %v", err)
	}
	if got, err := upgraded.apiKey(s.stateDir); err != nil || got != key {
		t.Fatalf("migrated key lost: %v", err)
	}
	var portable string
	if err = s.database.QueryRow("SELECT " + PortableSettingsValue + " FROM app_settings WHERE key='ai_config'").Scan(&portable); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(portable, "sealed_api_key") || strings.Contains(portable, "api_key") {
		t.Fatal("backup retained credential")
	}
	exchange(t, mux, "PUT", c.APIPrefix+"/settings/ai", `{"max_tokens":511}`, 400)
}
func TestZenEveryOutboundClient(t *testing.T) {
	s := isolatedAI(t)
	setZen(t, s, true)
	evidence := `{"net_pnl":"903.75","gross_pnl":"910","avg_entry_price":"2111.25","initial_risk_1r":"300","total_qty":"7","realized_r":"3.0125","hold_minutes":30,"notes":"$903.75 at 2111.25 with 7 contracts","max_daily_loss":{"threshold":"999"},"nested":{"note":"entry 2111.25 size 7"}}`
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		text := string(raw)
		for _, secret := range []string{"903.75", "2111.25", "\"net_pnl\"", "\"total_qty\"", "\"initial_risk_1r\"", "999", "910"} {
			if strings.Contains(text, secret) {
				t.Errorf("privacy leak on %s: %s", r.URL.Path, secret)
			}
		}
		paths = append(paths, r.URL.Path)
		switch r.URL.Path {
		case "/v1/chat/completions":
			completion(w, `{"ok":true}`)
		case "/v1/systemone":
			io.WriteString(w, `{"answers":{"ok":{"noul":0.9}}}`)
		case "/v1/embeddings":
			io.WriteString(w, `{"data":[{"index":0,"embedding":[0.5,1]}]}`)
		case "/search":
			io.WriteString(w, `{"results":[]}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer server.Close()
	p := configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	if _, err := s.complete(context.Background(), p, "System evidence: $903.75", evidence, true, 0); err != nil {
		t.Fatal(err)
	}
	e := endpointConfig{BaseURL: server.URL, Model: "jev-latest"}
	if _, err := s.evaluateJev(context.Background(), e, json.RawMessage(evidence), map[string]JevQuestion{"ok": {Type: "noul", Instructions: "Has evidence?"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.embed(context.Background(), e, []string{evidence}); err != nil {
		t.Fatal(err)
	}
	e.Provider = "EXA"
	e.AllowDomains = defaultDomains
	if _, err := s.search(context.Background(), e, evidence, "2026-06-01"); err != nil {
		t.Fatal(err)
	}
	if len(paths) != 4 {
		t.Fatalf("only %d outbound clients", len(paths))
	}
	redacted, err := RedactZenJSON([]byte(evidence))
	if err != nil || !strings.Contains(string(redacted), "3.0125") {
		t.Fatalf("lost R evidence %s %v", redacted, err)
	}
}
func TestJevRetryAndDegradation(t *testing.T) {
	s := isolatedAI(t)
	ctx := context.Background()
	_, used, reason := s.jev(ctx, map[string]any{}, map[string]JevQuestion{})
	if used || reason != "" {
		t.Fatal("disabled is not degraded")
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/systemone" {
			t.Error(r.URL.Path)
		}
		if calls.Add(1) == 1 {
			w.WriteHeader(429)
			return
		}
		var body struct {
			Questions map[string]JevQuestion `json:"questions"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		if len(body.Questions) != 3 {
			t.Error("questions not batched")
		}
		io.WriteString(w, `{"answers":{"choice":{"choice":"yes","confidence":0.9},"noul":{"noul":0.8},"score":{"score":1.2}}}`)
	}))
	defer server.Close()
	questions := map[string]JevQuestion{"choice": {Type: "choice", Criteria: map[string]string{"yes": "yes", "no": "no"}}, "noul": {Type: "noul"}, "score": {Type: "score", Criteria: []string{"low", "mid", "high"}}}
	if _, err := s.evaluateJev(ctx, endpointConfig{BaseURL: server.URL, Model: "jev-latest"}, map[string]bool{"fixture": true}, questions); err != nil || calls.Load() != 2 {
		t.Fatalf("retry %v calls %d", err, calls.Load())
	}
	cfg := storedConfig{BaseURL: defaultBaseURL, Jev: endpointConfig{Enabled: true, BaseURL: "http://127.0.0.1:1", Model: "jev-latest"}}
	raw, _ := json.Marshal(cfg)
	s.database.Exec("INSERT INTO app_settings(key,value_json) VALUES ('ai_config',?)", string(raw))
	_, used, reason = s.jev(ctx, map[string]bool{}, questions)
	if used || reason == "" {
		t.Fatal("enabled failure was not degraded")
	}
}
func TestEmbeddingValidation(t *testing.T) {
	for _, body := range []string{`{"data":[{"index":0,"embedding":[0,0]}]}`, `{"data":[{"index":0,"embedding":[1,2]},{"index":1,"embedding":[1]}]}`, `{"data":[{"index":0,"embedding":[1e999,1]}]}`, `{"data":[{"index":1,"embedding":[1,2]}]}`} {
		s := isolatedAI(t)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) }))
		texts := []string{"fixture"}
		if strings.Contains(body, `},{`) {
			texts = append(texts, "second")
		}
		_, err := s.embed(context.Background(), endpointConfig{BaseURL: server.URL, Model: "embedding"}, texts)
		server.Close()
		if err == nil {
			t.Errorf("accepted invalid embedding: %s", body)
		}
	}
}

func TestAllBusinessRoutesAndChapterMerge(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	saveTestPlaybook(t, s, c.TradingPlaybook{Enabled: true, CoreLogic: "顺势回踩入场，破结构止损", ReviewFocus: "区分计划内正常止损与冲动开仓"})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		json.NewDecoder(r.Body).Decode(&req)
		prompt := req.Messages[0].Content
		intradayScope := strings.HasPrefix(prompt, diagnosisPrompt) || strings.HasPrefix(prompt, dayChatPrompt) || strings.HasPrefix(prompt, draftPrompt) || strings.Contains(prompt, "五个复盘维度")
		if intradayScope && (!strings.Contains(prompt, playbookOpenTag) || !strings.Contains(prompt, "顺势回踩入场，破结构止损")) {
			t.Error("intraday prompt missing playbook")
		}
		if !intradayScope && strings.Contains(prompt, playbookOpenTag) {
			t.Error("playbook crossed its intraday scope")
		}
		switch {
		case prompt == translatePrompt:
			completion(w, `{"chinese_translation":"原文翻译"}`)
		case strings.HasPrefix(prompt, dayChatPrompt):
			completion(w, "请核对记录中的执行依据。")
		case strings.HasPrefix(prompt, diagnosisPrompt):
			var ev struct {
				Section *c.DiagnoseSection `json:"section"`
			}
			json.Unmarshal([]byte(req.Messages[1].Content), &ev)
			if ev.Section != nil && *ev.Section == c.DiagnoseSectionExecutionDiscipline {
				completion(w, `{"execution_notes":[{"category":"纪律","comment":"更新章节","trade_id":"trade-1"}]}`)
				return
			}
			if ev.Section != nil && *ev.Section == c.DiagnoseSectionKeyTrades {
				completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"实际记录","notes_md":"核验记录"}]}`)
				return
			}
			completion(w, `{"grade_comment":"依据行为评级","executive_summary":"总结","edge_note":"优势","danger_note":"风险","market_phases":[{"title":"伪造阶段","first_bar":42,"narrative":"应被抑制"}],"execution_notes":[],"worked_items":[],"didnt_items":[],"lessons":[],"suggested_pattern_ids":[],"reflection_prompts":[],"trade_drafts":[]}`)
		case strings.HasPrefix(prompt, draftPrompt):
			completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"实际记录","notes_md":"核验记录","lesson_summary_md":"补充依据","grade":"NONE","plan_adherence":"UNRATED"}]}`)
		case strings.Contains(prompt, "CSV"):
			completion(w, `{"column_mapping":{"symbol":"Symbol"},"warnings":["无法推断时区"]}`)
		case strings.Contains(prompt, "读书卡片"):
			completion(w, `{"cards":[{"title":"原文要点","summary":"记录中的要点","category":"阅读","book_name":"","chapter_ref":"","print_page":"","pdf_page":"","is_book_explicit":false,"attachment_id":null}],"warnings":[]}`)
		case strings.Contains(prompt, "五个复盘维度"):
			completion(w, `{"summary":"样本不足","findings":[],"lessons":[],"insufficient_evidence":true}`)
		case strings.Contains(prompt, "当前组合记录"):
			completion(w, `{"summary":"缺乏持仓记录","findings":[],"insufficient_evidence":true}`)
		default:
			t.Errorf("unknown prompt %s", prompt)
			w.WriteHeader(500)
		}
	}))
	defer server.Close()
	configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	RegisterRoutesWithOptions(mux, s.database, s.stateDir, WithDayEvidenceHasher(func(context.Context, *sql.DB, string, string) (string, error) { return "fixture-evidence-hash", nil }), WithHistoryContext(func(context.Context, c.DiagnoseDayRequest) (HistoryBundle, error) {
		return HistoryBundle{Payload: map[string]any{"prior_commitments": []string{"记录依据"}}, MemoryHitCount: 2, RetrievalMode: "SQL_MEMORY"}, nil
	}))
	const prefix = c.APIPrefix + "/ai/"
	exchange(t, mux, "POST", prefix+"translate", `{"english_text":"Source text"}`, 200)
	day := decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", prefix+"diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`, 200))
	if day.RunID == "" || day.EvidenceHash != "fixture-evidence-hash" || !day.MarketPhasesInsufficientEvidence || len(day.MarketPhases) != 0 || day.MemoryHitCount != 2 || day.RetrievalMode != "SQL_MEMORY" {
		t.Fatalf("invalid day %+v", day)
	}
	day = decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", prefix+"diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"EXECUTION_DISCIPLINE"}`, 200))
	if day.ExecutiveSummary != "总结" || len(day.ExecutionNotes) != 1 {
		t.Fatalf("merge lost prior overview %+v", day)
	}
	day = decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", prefix+"diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"KEY_TRADES"}`, 200))
	if len(day.ExecutionNotes) != 1 || len(day.TradeDrafts) != 1 || *day.TradeDrafts[0].ExpectedRevision != 3 {
		t.Fatalf("merge/revision %+v", day)
	}
	draft := decodeResponse[c.TradeAIDraft](t, exchange(t, mux, "POST", prefix+"diagnose-trade", `{"trade_id":"trade-1"}`, 200))
	if draft.ExpectedRevision == nil || *draft.ExpectedRevision != 3 {
		t.Fatalf("revision %+v", draft)
	}
	exchange(t, mux, "POST", prefix+"batch-suggest-trades", `{"trade_ids":["trade-1"]}`, 200)
	exchange(t, mux, "POST", prefix+"suggest-csv-mapping", `{"domain":"INTRADAY","headers":["Symbol"],"sample_rows":[["GC"]]}`, 200)
	exchange(t, mux, "POST", prefix+"extract-pattern-card", `{"text":"Source note"}`, 200)
	exchange(t, mux, "POST", prefix+"audit-analytics", `{"workbook_id":"wb_default_live"}`, 200)
	exchange(t, mux, "POST", prefix+"audit-stocks", `{}`, 200)
	exchange(t, mux, "POST", prefix+"day-chat", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","message":"请区分计划内正常止损与冲动开仓"}`, 200)
	exchange(t, mux, "POST", prefix+"fetch-reference", `{"url":"https://127.0.0.1/private","trading_day":"2026-06-01"}`, 400)
	var stored string
	if err := s.database.QueryRow("SELECT output_json FROM ai_runs WHERE id=?", day.RunID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stored, "private chain") {
		t.Fatal("reasoning persisted")
	}
	var count int
	s.database.QueryRow("SELECT count(*) FROM daily_reviews").Scan(&count)
	if count != 0 {
		t.Fatal("AI modified accepted daily review")
	}
}

func TestReferenceNetworkAndTimeLock(t *testing.T) {
	for _, address := range []string{"127.1.2.3", "::1", "::ffff:127.0.0.1", "10.1.1.1", "172.16.0.1", "192.168.0.1", "100.64.0.1", "169.254.169.254", "fe80::1", "fc00::1", "224.0.0.1", "ff02::1", "0.0.0.0", "::"} {
		if publicIP(net.ParseIP(address)) {
			t.Errorf("accepted %s", address)
		}
	}
	if !publicIP(net.ParseIP("8.8.8.8")) {
		t.Fatal("public IP rejected")
	}
	summer, _ := TradingDayCutoff("2026-06-01")
	winter, _ := TradingDayCutoff("2026-01-05")
	if summer.UTC().Hour() != 20 || winter.UTC().Hour() != 21 {
		t.Fatal("DST cutoff wrong")
	}
	s := isolatedAI(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var query map[string]any
		json.NewDecoder(r.Body).Decode(&query)
		if query["endPublishedDate"] != "2026-06-01T20:00:00Z" {
			t.Errorf("missing cutoff: %v", query)
		}
		io.WriteString(w, `{"results":[{"title":"past","url":"https://www.reuters.com/past","publishedDate":"2026-06-01T19:00:00Z","text":"past evidence"},{"title":"future","url":"https://reuters.com/future","publishedDate":"2026-06-01T20:00:01Z"},{"title":"unknown","url":"https://reuters.com/unknown"},{"title":"spoof","url":"https://reuters.com.evil.example/a","publishedDate":"2026-06-01T18:00:00Z"}]}`)
	}))
	defer server.Close()
	items, err := s.search(context.Background(), endpointConfig{BaseURL: server.URL, Provider: "EXA", AllowDomains: defaultDomains}, "news", "2026-06-01")
	if err != nil || len(items) != 1 || items[0].Title != "past" {
		t.Fatalf("time lock %+v %v", items, err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
func TestFetchReferencePaywallSizeAndRedirect(t *testing.T) {
	s := isolatedAI(t)
	for _, tt := range []struct {
		name       string
		status     int
		body       string
		wantStatus int
		paste      bool
	}{
		{"403", 403, "", 200, true}, {"login", 200, "Sign in to continue", 200, true},
		{"unknown_date", 200, "<p>Some text</p>", 200, true},
		{"future", 200, `<meta property="article:published_time" content="2026-06-02T00:00:00Z"><p>future</p>`, 200, true},
		{"past", 200, `<meta property="article:published_time" content="2026-06-01T19:00:00Z"><script>hidden</script><p>Past &amp; public</p>`, 200, false},
		{"large", 200, strings.Repeat("a", replyLimit+1), 400, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			client := newReferenceClient()
			client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Authorization") != "" || r.Header.Get("x-api-key") != "" {
					t.Error("key sent to reference")
				}
				return &http.Response{StatusCode: tt.status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(tt.body)), Request: r}, nil
			})
			s.fetchClient = client
			body := exchange(t, http.HandlerFunc(s.fetchReference), "POST", c.APIPrefix+"/ai/fetch-reference", `{"url":"https://reuters.com/article","trading_day":"2026-06-01"}`, tt.wantStatus)
			if tt.wantStatus == 200 {
				out := decodeResponse[c.FetchReferenceResponse](t, body)
				if out.RequiresPaste != tt.paste {
					t.Fatalf("paste %+v", out)
				}
				if out.Item != nil && strings.Contains(out.Item.Content, "hidden") {
					t.Fatal("script leaked")
				}
			}
		})
	}
	client := newReferenceClient()
	count := 0
	client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count++
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://evil.example/x"}}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})
	if _, err := client.Get("https://reuters.com/a"); err == nil || count != 1 {
		t.Fatal("cross-host redirect followed")
	}
}
func TestVerifiedNarrativeNumbers(t *testing.T) {
	evidence := []byte(`{"net_pnl":"903.75","realized_r":"3.0125"}`)
	out, err := verifyNarrativeNumbers([]byte(`{"text":"$903.75，3.0125R"}`), evidence, false)
	if err != nil || !strings.Contains(string(out), "⟦$:+903.75⟧") {
		t.Fatalf("format %s %v", out, err)
	}
	if _, err = verifyNarrativeNumbers([]byte(`{"text":"$999"}`), evidence, false); err == nil {
		t.Fatal("invented money accepted")
	}
	if _, err = verifyNarrativeNumbers([]byte(`{"text":"8R"}`), evidence, false); err == nil {
		t.Fatal("invented R accepted")
	}
	out, err = verifyNarrativeNumbers([]byte(`{"text":"$903.75"}`), evidence, true)
	if err != nil || strings.Contains(string(out), "903.75") {
		t.Fatal("Zen output leaked")
	}
}
func TestGatewayConcurrencyIsBounded(t *testing.T) {
	s := isolatedAI(t)
	var active, maxActive atomic.Int32
	release := make(chan struct{})
	entered := make(chan struct{}, 13)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := active.Add(1)
		for old := maxActive.Load(); n > old && !maxActive.CompareAndSwap(old, n); old = maxActive.Load() {
		}
		entered <- struct{}{}
		<-release
		active.Add(-1)
		completion(w, `{"ok":true}`)
	}))
	defer server.Close()
	p := configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	done := make(chan error, 13)
	for i := 0; i < 12; i++ {
		go func() { _, err := s.complete(context.Background(), p, "JSON", `{}`, true, 0); done <- err }()
	}
	for i := 0; i < 12; i++ {
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			close(release)
			t.Fatal("requests did not enter")
		}
	}
	// All twelve slots are occupied before submitting request thirteen.
	thirteenthStarted := make(chan struct{})
	go func() {
		close(thirteenthStarted)
		_, err := s.complete(context.Background(), p, "JSON", `{}`, true, 0)
		done <- err
	}()
	<-thirteenthStarted
	select {
	case <-entered:
		close(release)
		t.Fatal("thirteenth request bypassed the twelve occupied slots")
	case <-time.After(25 * time.Millisecond):
	}
	close(release)
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("thirteenth request did not resume after a slot was released")
	}
	for i := 0; i < 13; i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if maxActive.Load() != 12 {
		t.Fatal("concurrency exceeded")
	}
}
