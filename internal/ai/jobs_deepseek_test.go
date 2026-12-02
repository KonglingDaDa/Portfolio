package ai

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	c "portfolio/internal/contracts"
)

func streamFrame(content, reasoning, refusal, finish string) string {
	raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]any{"content": content, "reasoning_content": reasoning, "refusal": refusal}, "finish_reason": finish}}})
	return "data: " + string(raw) + "\n\n"
}
func TestDeepSeekSSEAndReasoningCompatibility(t *testing.T) {
	for _, unsupported := range []string{"", "reasoning_effort", "stream", "response_format", "reasoning_effort stream response_format"} {
		t.Run(unsupported, func(t *testing.T) {
			s := isolatedAI(t)
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req chatRequest
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
				}
				n := calls.Add(1)
				if n == 1 {
					if !req.Stream || req.ReasoningEffort != "low" || req.MaxTokens != 8192 {
						t.Errorf("incorrect request options %+v", req)
					}
					if r.Header.Get("Accept") != "text/event-stream, application/json" {
						t.Error("stream not accepted")
					}
					if unsupported != "" {
						w.WriteHeader(400)
						fmt.Fprintf(w, `{"error":"unsupported %s"}`, unsupported)
						return
					}
				} else {
					if strings.Contains(unsupported, "reasoning_effort") && req.ReasoningEffort != "" {
						t.Error("effort not cleared")
					}
					if strings.Contains(unsupported, "stream") && req.Stream {
						t.Error("stream not cleared")
					}
					if strings.Contains(unsupported, "response_format") && req.ResponseFormat != nil {
						t.Error("format not cleared")
					}
				}
				if !req.Stream {
					completion(w, `{"ok":true}`)
					return
				}
				w.Header().Set("Content-Type", "Text/Event-Stream; charset=utf-8")
				io.WriteString(w, ": keepalive\n\n"+streamFrame("", "private reasoning", "", ""))
				w.(http.Flusher).Flush()
				io.WriteString(w, streamFrame("```json\n{\"ok\":", "", "", "")+streamFrame("true}\n```", "", "", "stop")+"data: [DONE]\n\n")
			}))
			defer server.Close()
			p := configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
			got, err := s.complete(context.Background(), p, "JSON", "{}", true, 0)
			wantCalls := int32(1)
			if unsupported != "" {
				wantCalls = 2
			}
			if err != nil || got != `{"ok":true}` || calls.Load() != wantCalls {
				t.Fatalf("result %q err %v calls %d", got, err, calls.Load())
			}
		})
	}
}

func TestSSECompletionValidation(t *testing.T) {
	for _, tt := range []struct{ name, stream, want string }{
		{"reasoning_length", streamFrame("", "thinking", "", "length"), "思考链耗尽"},
		{"content_length", streamFrame("partial", "", "", "length"), "输出被截断"},
		{"filter", streamFrame("", "", "", "content_filter"), "拒绝"},
		{"refusal", streamFrame("", "", "denied", "stop"), "拒绝"},
		{"reasoning_only", streamFrame("", "thinking", "", "stop"), "未返回正文"},
		{"unclosed_fence", streamFrame("```json\n{}", "", "", "stop"), "未闭合"},
		{"invalid_json_fence", streamFrame("```json\n{\n```", "", "", "stop"), "不完整"},
		{"unknown_finish", streamFrame("OK", "", "", "private-unknown-finish"), "结束原因无效"},
		{"top_error", "data: {\"error\":{\"message\":\"private-key-secret\"}}\n\n", "stream error"},
		{"invalid_frame", "data: not-json\n\n", "invalid stream frame"},
		{"missing_termination", streamFrame("partial", "", "", ""), "before completion"},
		{"too_large_line", ":" + strings.Repeat("x", replyLimit) + "\n", "size limit"},
		{"too_large_accumulated", strings.Repeat(streamFrame(strings.Repeat("a", 8192), "", "", ""), 130) + "data: [DONE]\n\n", "size limit"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := readStreamCompletion(context.Background(), strings.NewReader(tt.stream))
			if err == nil || !strings.Contains(err.Error(), tt.want) || strings.Contains(err.Error(), "private-") {
				t.Fatalf("unexpected error %v", err)
			}
		})
	}
}

func TestStreamIdleTimeoutAndReset(t *testing.T) {
	t.Run("timeout_HTTP_504", func(t *testing.T) {
		s := isolatedAI(t)
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, streamFrame("", "thinking", "", ""))
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}))
		defer server.Close()
		// A shorter instance budget exercises the production idle reader without
		// modifying package globals or sleeping for the production 60 second budget.
		transport := gatewayClient.Transport
		s.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			res, err := transport.RoundTrip(r)
			if err == nil {
				res.Body = &idleReadCloser{body: res.Body, timeout: 30 * time.Millisecond}
			}
			return res, err
		})}
		p := configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
		_, err := s.complete(context.Background(), p, "JSON", "{}", true, 0)
		w := httptest.NewRecorder()
		aiError(w, httptest.NewRequest("POST", "/", nil), err)
		if w.Code != 504 {
			t.Fatalf("expected idle timeout, status %d: %v", w.Code, err)
		}
		assertCode(t, w.Body.Bytes(), c.CodeTimeout)
	})
	t.Run("each_chunk_resets", func(t *testing.T) {
		reader, writer := io.Pipe()
		done := make(chan struct{})
		go func() {
			defer close(done)
			defer writer.Close()
			for i := 0; i < 5; i++ {
				if _, err := io.WriteString(writer, ": heartbeat\n\n"); err != nil {
					return
				}
				time.Sleep(15 * time.Millisecond)
			}
			io.WriteString(writer, streamFrame("OK", "", "", "stop")+"data: [DONE]\n\n")
		}()
		idle := &idleReadCloser{body: reader, timeout: 60 * time.Millisecond}
		got, err := readStreamCompletion(context.Background(), idle)
		idle.Close()
		<-done
		if err != nil || got != "OK" {
			t.Fatalf("healthy stream interrupted: %q %v", got, err)
		}
	})
	if gatewayClient.Timeout != 0 || gatewayTimeout != 300*time.Second || streamIdleTimeout != 60*time.Second || cap(upstreamSlots) != 12 {
		t.Fatal("production timeout/concurrency contract changed")
	}
	if gatewayClient.Transport.(*http.Transport).ResponseHeaderTimeout != 60*time.Second {
		t.Fatal("header timeout missing")
	}
}

func TestReasoningEffortConfigAndModelFamilies(t *testing.T) {
	s := isolatedAI(t)
	mux := http.NewServeMux()
	RegisterSettingsRoutes(mux, s.database, s.stateDir)
	configMain(t, s, "https://api.deepseek.com/v1", "deepseek-v4-pro")
	const path = c.APIPrefix + "/settings/ai"
	got := decodeResponse[c.AIConfig](t, exchange(t, mux, "PUT", path, `{"reasoning_effort":"HIGH","max_tokens":131072}`, 200))
	if got.ReasoningEffort != c.ReasoningEffortHigh || got.MaxTokens != 131072 || got.Model != "deepseek-v4-pro" {
		t.Fatalf("partial update lost config %+v", got)
	}
	exchange(t, mux, "PUT", path, `{"reasoning_effort":"medium"}`, 400)
	exchange(t, mux, "PUT", path, `{"max_tokens":131073}`, 400)
	exchange(t, mux, "PUT", path, `{"max_tokens":511}`, 400)
	for _, tt := range []struct{ model, effort, want string }{
		{"deepseek-v4-pro", "", "low"}, {"deepseek-chat", "none", "none"}, {"deepseek-flash", "high", "high"}, {"o3", "low", "low"}, {"gpt-5", "high", "high"}, {"o4-mini", "none", ""}, {"mock", "low", ""},
	} {
		t.Run(tt.model+tt.effort, func(t *testing.T) {
			s.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				var req chatRequest
				json.NewDecoder(r.Body).Decode(&req)
				if req.ReasoningEffort != tt.want {
					t.Errorf("effort %q want %q", req.ReasoningEffort, tt.want)
				}
				if req.MaxTokens != 512 && req.MaxCompletionTokens != 512 {
					t.Error("connection test budget not retained")
				}
				return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}`))}, nil
			})}
			p := provider{storedConfig: storedConfig{BaseURL: "https://example.com/v1", Model: tt.model, ReasoningEffort: tt.effort}}
			if _, err := s.complete(context.Background(), p, "test", "test", false, 512); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func awaitDone(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for operation")
	}
}
func TestDayJobSurvivesHTTPDisconnect(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	entered := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(entered)
		}
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		completion(w, `{"executive_summary":"总结","edge_note":"优势","danger_note":"风险","execution_notes":[],"lessons":[]}`)
	}))
	defer upstream.Close()
	defer releaseOnce.Do(func() { close(release) })
	configMain(t, s, upstream.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	var registry *jobRegistry
	RegisterRoutesWithOptions(mux, s.database, s.stateDir, func(actual *service) { registry = actual.jobs })
	requestCancelled := make(chan struct{})
	handlerDone := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			go func() { <-r.Context().Done(); close(requestCancelled) }()
			defer close(handlerDone)
		}
		mux.ServeHTTP(w, r)
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", server.URL+c.APIPrefix+"/ai/diagnose-day", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`))
	req.Header.Set("Content-Type", "application/json")
	clientDone := make(chan struct{})
	go func() {
		defer close(clientDone)
		res, err := http.DefaultClient.Do(req)
		if err == nil {
			res.Body.Close()
		}
	}()
	awaitDone(t, entered)
	registry.mu.Lock()
	job := registry.jobs[jobKey("wb_default_live", "2026-06-01")]
	result := job.sections[c.DiagnoseSectionAll]
	registry.mu.Unlock()
	before := decodeResponse[c.List[c.DayDiagnosisJob]](t, exchange(t, mux, "GET", c.APIPrefix+"/ai/diagnose-day/jobs", "", 200))
	if len(before) != 1 || !before[0].Active || before[0].Sections[0].State != c.DiagnosisJobPending {
		t.Fatalf("bad pending status %+v", before)
	}
	cancel()
	awaitDone(t, clientDone)
	awaitDone(t, requestCancelled)
	awaitDone(t, handlerDone)
	if job.ctx.Err() != nil {
		t.Fatal("job inherited HTTP cancellation")
	}
	releaseOnce.Do(func() { close(release) })
	awaitDone(t, result.done)
	after := decodeResponse[c.List[c.DayDiagnosisJob]](t, exchange(t, mux, "GET", c.APIPrefix+"/ai/diagnose-day/jobs", "", 200))
	if len(after) != 1 || after[0].Active || after[0].Sections[0].State != c.DiagnosisJobDone || after[0].Sections[0].RunID == "" {
		t.Fatalf("bad done status %+v", after)
	}
	var count int
	if err := s.database.QueryRow("SELECT count(*) FROM ai_runs WHERE id=?", after[0].Sections[0].RunID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("background result not persisted %d %v", count, err)
	}
	if calls.Load() != 1 {
		t.Fatal("duplicate upstream execution")
	}
}

func TestParallelDaysCancelIsolation(t *testing.T) {
	s := isolatedAI(t)
	for _, day := range []string{"2026-06-02", "2026-06-03"} {
		if _, err := s.database.Exec("INSERT INTO daily_reviews(workbook_id,trading_day) VALUES ('wb_default_live',?)", day); err != nil {
			t.Fatal(err)
		}
	}
	entered := make(chan string, 6)
	release := make(chan struct{})
	var once sync.Once
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		json.NewDecoder(r.Body).Decode(&req)
		var evidence struct {
			TradingDay string `json:"trading_day"`
			Section    string `json:"section"`
		}
		json.Unmarshal([]byte(req.Messages[1].Content), &evidence)
		entered <- evidence.TradingDay + "/" + evidence.Section
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		completion(w, `{"executive_summary":"总结","edge_note":"优势","danger_note":"风险","execution_notes":[],"lessons":[],"trade_drafts":[]}`)
	}))
	defer upstream.Close()
	defer once.Do(func() { close(release) })
	configMain(t, s, upstream.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	type outcome struct {
		day  string
		code int
		body string
	}
	completed := make(chan outcome, 6)
	for _, day := range []string{"2026-06-02", "2026-06-03"} {
		for _, section := range []c.DiagnoseSection{c.DiagnoseSectionOverviewConclusion, c.DiagnoseSectionExecutionDiscipline, c.DiagnoseSectionKeyTrades} {
			go func(day string, section c.DiagnoseSection) {
				req := httptest.NewRequest("POST", c.APIPrefix+"/ai/diagnose-day", strings.NewReader(fmt.Sprintf(`{"workbook_id":"wb_default_live","trading_day":%q,"section":%q}`, day, section)))
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				mux.ServeHTTP(w, req)
				completed <- outcome{day, w.Code, w.Body.String()}
			}(day, section)
		}
	}
	for i := 0; i < 6; i++ {
		select {
		case <-entered:
		case <-time.After(5 * time.Second):
			t.Fatal("six sections did not run concurrently")
		}
	}
	cancelled := decodeResponse[c.CancelDayDiagnosisResponse](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-day/cancel", `{"workbook_id":"wb_default_live","trading_day":"2026-06-02"}`, 200))
	if !cancelled.Cancelled {
		t.Fatal("active date not cancelled")
	}
	states := decodeResponse[c.List[c.DayDiagnosisJob]](t, exchange(t, mux, "GET", c.APIPrefix+"/ai/diagnose-day/jobs", "", 200))
	for _, state := range states {
		want := c.DiagnosisJobPending
		if state.TradingDay == "2026-06-02" {
			want = c.DiagnosisJobCancelled
		}
		if state.Active != (want == c.DiagnosisJobPending) || len(state.Sections) != 3 {
			t.Fatalf("state %+v", state)
		}
		for _, section := range state.Sections {
			if section.State != want {
				t.Fatalf("cross-date cancellation %+v", state)
			}
		}
	}
	once.Do(func() { close(release) })
	for i := 0; i < 6; i++ {
		select {
		case out := <-completed:
			want := 200
			if out.day == "2026-06-02" {
				want = 499
			}
			if out.code != want {
				t.Errorf("%s status %d want %d: %s", out.day, out.code, want, out.body)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("jobs did not finish")
		}
	}
	var count int
	if err := s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&count); err != nil || count != 3 {
		t.Fatalf("expected only Wednesday results: %d %v", count, err)
	}
	again := decodeResponse[c.CancelDayDiagnosisResponse](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-day/cancel", `{"workbook_id":"wb_default_live","trading_day":"2026-06-02"}`, 200))
	if again.Cancelled {
		t.Fatal("cancel was not idempotent")
	}
}

func TestJobRegistryDedupExpiryAndRetention(t *testing.T) {
	registry := newJobRegistry()
	in := c.DiagnoseDayRequest{WorkbookID: "workbook", TradingDay: "2026-06-02"}
	job, result, execute := registry.start(in, c.DiagnoseSectionKeyTrades)
	same, duplicate, executeAgain := registry.start(in, c.DiagnoseSectionKeyTrades)
	if !execute || executeAgain || same != job || duplicate != result {
		t.Fatal("pending request was not deduplicated")
	}
	_, sibling, _ := registry.start(in, c.DiagnoseSectionOverviewConclusion)
	registry.finish(job, result, c.DiagnoseDayResponse{RunID: "run"}, nil)
	if !registry.list()[0].Active {
		t.Fatal("completed section stopped sibling")
	}
	registry.finish(job, sibling, c.DiagnoseDayResponse{}, errors.New("private SQL ledger details"))
	state := registry.list()[0]
	if state.Active || state.Sections[0].Section != c.DiagnoseSectionOverviewConclusion || state.Sections[0].ErrorMessage != "诊断失败，请重试" {
		t.Fatalf("ordering/safe error failed %+v", state)
	}
	next, pending, _ := registry.start(in, c.DiagnoseSectionAll)
	if next == job {
		t.Fatal("finished job was reused")
	}
	registry.stop(next, context.DeadlineExceeded)
	awaitDone(t, pending.done)
	if pending.status.State != c.DiagnosisJobError || pending.status.ErrorCode != string(c.CodeTimeout) {
		t.Fatal("expired job not marked TIMEOUT error")
	}
	// A stale completion must never change a newer generation.
	latest, latestResult, _ := registry.start(in, c.DiagnoseSectionAll)
	registry.finish(next, pending, c.DiagnoseDayResponse{RunID: "stale"}, nil)
	if registry.list()[0].Sections[0].State != c.DiagnosisJobPending {
		t.Fatal("stale result overwrote current job")
	}
	registry.finish(latest, latestResult, c.DiagnoseDayResponse{}, nil)
	for i := 0; i < 70; i++ {
		in.WorkbookID = fmt.Sprint(i)
		j, r, _ := registry.start(in, c.DiagnoseSectionAll)
		registry.finish(j, r, c.DiagnoseDayResponse{}, nil)
	}
	if len(registry.list()) != 64 {
		t.Fatal("inactive retention exceeded")
	}
	registry.mu.Lock()
	for _, j := range registry.jobs {
		j.metadata.UpdatedAt = time.Now().Add(-31 * time.Minute)
	}
	registry.mu.Unlock()
	if len(registry.list()) != 0 {
		t.Fatal("old jobs not pruned")
	}
}

func TestDeepSeekSearchKeyReuseBatchesAndTimeLock(t *testing.T) {
	s := isolatedAI(t)
	p := configMain(t, s, "https://api.deepseek.com/v1", "deepseek-v4-pro")
	name := "DEEPSEEK"
	enabled := true
	var err error
	p, err = s.saveConfigInput(context.Background(), c.AIConfigInput{BaseURL: p.BaseURL, Model: p.Model, Search: &c.AISearchConfigInput{Provider: &name, AISubEndpointConfigInput: c.AISubEndpointConfigInput{Enabled: &enabled}}}, "", false)
	if err != nil {
		t.Fatal(err)
	}
	public := p.public(s.stateDir)
	if !public.Search.ReusesMainKey || !public.Search.Configured || public.Search.HasAPIKey || public.Search.BaseURL != "https://api.deepseek.com" {
		t.Fatalf("reuse public config %+v", public.Search)
	}
	key, reuses, err := p.resolveSearchKey(s.stateDir)
	if err != nil || !reuses || key != "fixture-only-main-key" {
		t.Fatal("main key not resolved")
	}
	for _, base := range []string{"https://api.deepseek.com", "https://api.deepseek.com/v1"} {
		var calls atomic.Int32
		var queriesMu sync.Mutex
		var queries []string
		s.client = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			calls.Add(1)
			if r.URL.String() != "https://api.deepseek.com/v1/tools/search" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer fixture-only-main-key" {
				t.Error("incorrect search endpoint or key")
			}
			var req struct {
				Query       string `json:"query"`
				Count       int    `json:"count"`
				NeedContent bool   `json:"need_content"`
			}
			json.NewDecoder(r.Body).Decode(&req)
			queriesMu.Lock()
			queries = append(queries, req.Query)
			queriesMu.Unlock()
			if utf8.RuneCountInString(req.Query) > 128 || utf8.RuneCountInString(req.Query) < 1 || req.Count != 20 || !req.NeedContent || !strings.Contains(req.Query, "before:2026-06-02") {
				t.Errorf("bad search request %+v", req)
			}
			body := `{"results":[{"url":"https://reuters.com/good","title":"Good","date":"2026-06-01T19:59:59Z","content":"full","summary":"summary","text":"text","snippet":"snippet"},{"url":"https://reuters.com/summary","date":"2026-06-01T20:00:00Z","summary":"summary"},{"url":"https://reuters.com/future","date":"2026-06-01T20:00:01Z"},{"url":"https://reuters.com.evil.example/spoof","date":"2026-06-01T19:00:00Z"},{"url":"https://reuters.com/unknown"},{"url":"https://reuters.com/dateonly","date":"2026-06-01"}]}`
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		p.Search.BaseURL = base
		out, err := s.search(context.Background(), p.Search, strings.Repeat("市场", 80), "2026-06-01", p)
		if err != nil || len(out) != 2 || out[0].Content != "full" || out[1].Content != "summary" || calls.Load() < 2 || calls.Load() > 4 {
			t.Fatalf("search results %v calls %d err %v", out, calls.Load(), err)
		}
		all := strings.Join(queries, " ")
		for _, domain := range p.Search.AllowDomains {
			if !strings.Contains(all, "site:"+domain) {
				t.Errorf("domain dropped: %s", domain)
			}
		}
	}
	// An independent key overrides automatic reuse; an unrelated main host never reuses.
	sealed, err := sealPurposeKey(s.stateDir, "SEARCH", p.Search.BaseURL, "fixture-search-key")
	if err != nil {
		t.Fatal(err)
	}
	p.Search.SealedKey = sealed
	if key, reused, err := p.resolveSearchKey(s.stateDir); err != nil || reused || key != "fixture-search-key" {
		t.Fatal("dedicated key ignored")
	}
	p.Search.SealedKey = ""
	p.Search.BaseURL = "https://attacker.example"
	if key, reused, err := p.resolveSearchKey(s.stateDir); err != nil || reused || key != "" {
		t.Fatal("main key exfiltrated to arbitrary search BaseURL")
	}
	p.Search.BaseURL = "https://api.deepseek.com"
	p.BaseURL = "https://api.deepseek.com.evil.example"
	if key, reused, err := p.resolveSearchKey(s.stateDir); err != nil || reused || key != "" {
		t.Fatal("main key leaked to unrelated provider")
	}
	if p.public(s.stateDir).Search.Configured {
		t.Fatal("keyless DeepSeek marked configured")
	}
}

func TestDeepSeekSearchConnectionUsesResolvedKeyOverHTTP(t *testing.T) {
	s := isolatedAI(t)
	var expectedKey atomic.Value
	expectedKey.Store("fixture-only-main-key")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/tools/search" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer "+expectedKey.Load().(string) {
			t.Error("wrong search path or resolved key")
		}
		var body map[string]any
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["need_content"] != true {
			t.Error("invalid search JSON")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"results":[]}`)
	}))
	defer server.Close()
	p := configMain(t, s, "https://api.deepseek.com/v1", "deepseek-v4-pro")
	providerName, base := "DEEPSEEK", server.URL+"/v1"
	domains := []string{"reuters.com"}
	in := c.AIConfigInput{BaseURL: p.BaseURL, Model: p.Model, Search: &c.AISearchConfigInput{Provider: &providerName, AllowDomains: &domains, AISubEndpointConfigInput: c.AISubEndpointConfigInput{BaseURL: &base}}}
	if _, err := s.saveConfigInput(context.Background(), in, "", false); err != nil {
		t.Fatal(err)
	}
	exchange(t, http.HandlerFunc(s.testConfig), "POST", "/", `{"target":"SEARCH"}`, 200)
	dedicatedKey := "fixture-dedicated-search-key"
	expectedKey.Store(dedicatedKey)
	in.Search.APIKey = &dedicatedKey
	if _, err := s.saveConfigInput(context.Background(), in, "", false); err != nil {
		t.Fatal(err)
	}
	exchange(t, http.HandlerFunc(s.testConfig), "POST", "/", `{"target":"SEARCH"}`, 200)
	if calls.Load() != 2 {
		t.Fatalf("expected two search HTTP requests, got %d", calls.Load())
	}
	if got := (provider{storedConfig: storedConfig{BaseURL: "https://custom.deepseek.com", Search: endpointConfig{Provider: "DEEPSEEK", BaseURL: base}}, envKey: "fixture-env-key"}).public(s.stateDir); !got.Search.ReusesMainKey || !got.Search.Configured {
		t.Fatal("environment main key not reused")
	}
}

func TestDeepSeekQueriesSupportEightBatches(t *testing.T) {
	cutoff, _ := TradingDayCutoff("2026-06-01")
	domains := []string{"reuters.com", "bloomberg.com", "wsj.com", "ft.com", "finance.yahoo.com", "cnbc.com", "marketwatch.com", "barrons.com", "economist.com", "federalreserve.gov", "bls.gov", "bea.gov", "sec.gov", "cmegroup.com", "cboe.com", "nasdaq.com", "nyse.com", "spglobal.com", "morningstar.com", "fidelity.com", "schwab.com", "vanguard.com", "blackrock.com", "bis.org", "imf.org"}
	queries, err := deepSeekQueries("market events 2026-06-01", cutoff, domains)
	if err != nil || len(queries) <= 4 || len(queries) > 8 {
		t.Fatalf("25 domains: %d batches, %v", len(queries), err)
	}
	seen := map[string]int{}
	for _, query := range queries {
		if n := utf8.RuneCountInString(query); n < 1 || n > 128 {
			t.Fatalf("invalid query length %d", n)
		}
		if !strings.Contains(query, "before:2026-06-02") {
			t.Fatal("cutoff missing")
		}
		for _, term := range strings.Fields(query) {
			if strings.HasPrefix(term, "site:") {
				seen[strings.TrimPrefix(term, "site:")]++
			}
		}
	}
	for _, domain := range domains {
		if seen[domain] != 1 {
			t.Fatalf("domain %s covered %d times", domain, seen[domain])
		}
	}
	// Each long-but-valid domain fits exactly one batch: eight are accepted,
	// the ninth fails explicitly rather than silently losing a whitelist entry.
	onePerBatch := make([]string, 9)
	for i := range onePerBatch {
		onePerBatch[i] = strings.Repeat("a", 40) + fmt.Sprintf("%02d.example.com", i)
	}
	if q, err := deepSeekQueries("market events 2026-06-01", cutoff, onePerBatch[:8]); err != nil || len(q) != 8 {
		t.Fatalf("eight-batch boundary: %d %v", len(q), err)
	}
	if _, err := deepSeekQueries("market events 2026-06-01", cutoff, onePerBatch); err == nil || !strings.Contains(err.Error(), "8 批") {
		t.Fatalf("ninth batch not rejected: %v", err)
	}
}

func TestDeepSeekQueriesRejectUnrepresentableDomains(t *testing.T) {
	cutoff, _ := TradingDayCutoff("2026-06-01")
	if _, err := deepSeekQueries("", cutoff, defaultDomains); err == nil {
		t.Fatal("empty query accepted")
	}
	domains := make([]string, 64)
	for i := range domains {
		domains[i] = fmt.Sprintf("long-domain-number-%d.example.com", i)
	}
	if _, err := deepSeekQueries("query", cutoff, domains); err == nil {
		t.Fatal("domains silently discarded beyond eight batches")
	}
	if _, err := deepSeekQueries("query", cutoff, []string{strings.Repeat("a", 63) + "." + strings.Repeat("b", 63) + ".com"}); err == nil {
		t.Fatal("oversized operator accepted")
	}
}

// This reader consumes the actual HTTP serialization boundary, not an injected
// observer or a private mock of the frontend's SSE contract.
type diagnosisSSEReader struct {
	body    io.ReadCloser
	scanner *bufio.Scanner
}

func openDiagnosisSSE(t *testing.T, url string) *diagnosisSSEReader {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream; charset=utf-8" || res.Header.Get("Cache-Control") != "no-cache" || res.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("invalid SSE response: %d %v", res.StatusCode, res.Header)
	}
	return &diagnosisSSEReader{body: res.Body, scanner: bufio.NewScanner(res.Body)}
}

func (r *diagnosisSSEReader) next(t *testing.T) (c.AIStreamEvent, bool) {
	t.Helper()
	terminal := false
	for r.scanner.Scan() {
		line := r.scanner.Text()
		if line == "event: done" {
			terminal = true
			continue
		}
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		data := strings.TrimPrefix(line, "data: ")
		if terminal {
			if data != `{"active":false}` {
				t.Fatalf("bad done payload %q", data)
			}
			for r.scanner.Scan() {
				if r.scanner.Text() != "" {
					t.Fatalf("unexpected data after done: %q", r.scanner.Text())
				}
			}
			if err := r.scanner.Err(); err != nil {
				t.Fatalf("done did not close cleanly: %v", err)
			}
			return c.AIStreamEvent{}, true
		}
		var event c.AIStreamEvent
		if err := json.Unmarshal([]byte(data), &event); err != nil {
			t.Fatal(err)
		}
		if event.Seq <= 0 || event.Section == "" || event.OccurredAt.IsZero() || event.Delta == "" {
			t.Fatalf("invalid stream event %+v", event)
		}
		return event, false
	}
	t.Fatalf("stream closed without done: %v", r.scanner.Err())
	return c.AIStreamEvent{}, true
}

func TestDiagnosisDayLiveHTTPStreamReplayAndPrivacy(t *testing.T) {
	for _, zen := range []bool{false, true} {
		t.Run(fmt.Sprintf("zen_%v", zen), func(t *testing.T) {
			s := isolatedAI(t)
			addEvidenceTrade(t, s)
			setZen(t, s, zen)
			entered, emit, finish := make(chan struct{}), make(chan struct{}), make(chan struct{})
			var emitOnce, finishOnce sync.Once
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(entered)
				select {
				case <-emit:
				case <-r.Context().Done():
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				for _, text := range []string{"费用 $", "195.00；折合 ", "888", " USD；另一笔 ", "999", " 美元。\n"} {
					io.WriteString(w, streamFrame("", text, "", ""))
					w.(http.Flusher).Flush()
				}
				for _, text := range []string{`{"executive_summary":"费用 $`, "195.00；折合 ", "888", " USD；另一笔 ", "999", ` 美元。","edge_note":"优势",`} {
					io.WriteString(w, streamFrame(text, "", "", ""))
					w.(http.Flusher).Flush()
				}
				select {
				case <-finish:
				case <-r.Context().Done():
					return
				}
				io.WriteString(w, streamFrame(`"danger_note":"风险","execution_notes":[],"lessons":[]}`, "", "", "stop")+"data: [DONE]\n\n")
			}))
			defer upstream.Close()
			defer finishOnce.Do(func() { close(finish) })
			defer emitOnce.Do(func() { close(emit) })
			configMain(t, s, upstream.URL+"/v1", "deepseek-v4-pro")
			mux := http.NewServeMux()
			var registry *jobRegistry
			RegisterRoutesWithOptions(mux, s.database, s.stateDir, func(actual *service) { registry = actual.jobs })
			server := httptest.NewServer(mux)
			defer server.Close()
			postDone := make(chan struct{})
			var postStatus int
			go func() {
				defer close(postDone)
				req := httptest.NewRequest("POST", c.APIPrefix+"/ai/diagnose-day", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`))
				req.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				mux.ServeHTTP(w, req)
				postStatus = w.Code
			}()
			awaitDone(t, entered)
			url := server.URL + c.APIPrefix + "/ai/diagnose-day/stream?workbook_id=wb_default_live&trading_day=2026-06-01"
			first := openDiagnosisSSE(t, url)
			emitOnce.Do(func() { close(emit) })
			var seen []c.AIStreamEvent
			kinds := map[c.AIStreamKind]bool{}
			texts := map[c.AIStreamKind]string{}
			for !strings.Contains(texts[c.AIStreamKindContent], "优势") {
				event, done := first.next(t)
				if done {
					t.Fatal("job ended before release")
				}
				seen = append(seen, event)
				kinds[event.Kind] = true
				texts[event.Kind] += event.Delta
			}
			for _, kind := range []c.AIStreamKind{c.AIStreamKindTool, c.AIStreamKindThinking, c.AIStreamKindContent} {
				if !kinds[kind] {
					t.Fatalf("missing live %s event", kind)
				}
			}
			if zen {
				for _, kind := range []c.AIStreamKind{c.AIStreamKindThinking, c.AIStreamKindContent} {
					for _, value := range []string{"195.00", "888", "999"} {
						if strings.Contains(texts[kind], value) {
							t.Fatalf("privacy leak %s: %q", kind, texts[kind])
						}
					}
					if strings.Count(texts[kind], streamMoneyMask) != 3 {
						t.Fatalf("missing money masks: %q", texts[kind])
					}
				}
			}
			second := openDiagnosisSSE(t, url)
			for _, want := range seen {
				got, done := second.next(t)
				if done || got != want {
					t.Fatalf("replay mismatch: %+v want %+v", got, want)
				}
			}
			registry.mu.Lock()
			job := registry.jobs[jobKey("wb_default_live", "2026-06-01")]
			for _, event := range job.replay {
				if zen && (strings.Contains(event.Delta, "195.00") || strings.Contains(event.Delta, "888") || strings.Contains(event.Delta, "999")) {
					t.Error("raw amount retained in zen replay")
				}
			}
			registry.mu.Unlock()
			finishOnce.Do(func() { close(finish) })
			for _, reader := range []*diagnosisSSEReader{first, second} {
				last := seen[len(seen)-1].Seq
				for {
					event, done := reader.next(t)
					if done {
						break
					}
					if event.Seq <= last {
						t.Fatalf("out-of-order seq %d after %d", event.Seq, last)
					}
					last = event.Seq
				}
			}
			awaitDone(t, postDone)
			// Non-zen narrative verification intentionally rejects invented values;
			// the observer still closes cleanly on both success and failure.
			wantStatus := 502
			if zen {
				wantStatus = 200
			}
			if postStatus != wantStatus {
				t.Fatalf("diagnosis status %d want %d", postStatus, wantStatus)
			}
			registry.mu.Lock()
			if job.metadata.Active || len(job.replay) != 0 || job.replayBytes != 0 || len(job.subscribers) != 0 {
				t.Error("completed job retained stream or subscribers")
			}
			registry.mu.Unlock()
			inactive := openDiagnosisSSE(t, url)
			if _, done := inactive.next(t); !done {
				t.Fatal("inactive job replayed reasoning")
			}
		})
	}
}

func TestDiagnosisStreamJSONCompatibilityOverHTTP(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		completion(w, `{"executive_summary":"总结","edge_note":"优势","danger_note":"风险","execution_notes":[],"lessons":[]}`)
	}))
	defer upstream.Close()
	defer once.Do(func() { close(release) })
	configMain(t, s, upstream.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	server := httptest.NewServer(mux)
	defer server.Close()
	postDone := make(chan struct{})
	go func() {
		defer close(postDone)
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", c.APIPrefix+"/ai/diagnose-day", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`))
		r.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Errorf("JSON diagnosis status %d: %s", w.Code, w.Body.String())
		}
	}()
	awaitDone(t, entered)
	reader := openDiagnosisSSE(t, server.URL+c.APIPrefix+"/ai/diagnose-day/stream?workbook_id=wb_default_live&trading_day=2026-06-01")
	once.Do(func() { close(release) })
	texts := map[c.AIStreamKind]string{}
	for {
		event, done := reader.next(t)
		if done {
			break
		}
		texts[event.Kind] += event.Delta
	}
	if !strings.Contains(texts[c.AIStreamKindTool], "读取当日") || texts[c.AIStreamKindThinking] != "private chain must never be stored" || !strings.Contains(texts[c.AIStreamKindContent], "总结") {
		t.Fatalf("JSON observer missing events: %v", texts)
	}
	awaitDone(t, postDone)
}

func TestStreamMoneyAllBoundariesAndBoundedMemory(t *testing.T) {
	for _, input := range []string{"费用 $195.00。", "费用 US$195.00。", "费用 USD 195.00。", "折合 888 USD。", "折合 999 美元。", "折合 -999.00 美金。", "⟦$:+195.00⟧。", "$\n195.00。", "888\n USD。"} {
		runes := []rune(input)
		for split := 0; split <= len(runes); split++ {
			var redactor streamMoneyRedactor
			parts := []string{redactor.push(string(runes[:split]), false), redactor.push(string(runes[split:]), false), redactor.push("", true)}
			got := strings.Join(parts, "")
			if strings.ContainsAny(got, "0123456789") || strings.Count(got, streamMoneyMask) != 1 {
				t.Fatalf("split %d input %q output %q", split, input, got)
			}
		}
	}
	var redactor streamMoneyRedactor
	got := redactor.push("费用 $"+strings.Repeat("9", 10000), false)
	if len(redactor.pending) > 1024 || strings.Contains(got, "9") {
		t.Fatal("unbounded/raw money suffix")
	}
	got += redactor.push("999 USD。安全", true)
	if strings.Contains(got, "9") || !strings.Contains(got, "安全") {
		t.Fatalf("overflow recovery: %q", got)
	}
	if got := (&streamMoneyRedactor{}).push("$", true); got != streamMoneyMask {
		t.Fatalf("bare dollar %q", got)
	}
}

func TestStreamServerToolsAndObserverIsolation(t *testing.T) {
	var events []c.AIStreamEvent
	ctx := withStreamObserver(context.Background(), func(kind c.AIStreamKind, delta string) {
		events = append(events, c.AIStreamEvent{Kind: kind, Delta: delta})
	})
	input := `data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"lookup","arguments":"private arguments"}}]}}]}` + "\n\n" +
		`data: {"server_tool_use":{"name":"lookup","arguments":"private arguments"}}` + "\n\n" +
		`data: {"choices":[{"delta":{"web_search_call":{"url":"private URL"}}}]}` + "\n\n" +
		streamFrame("answer", "thinking", "", "stop") + "data: [DONE]\n\n"
	got, err := readStreamCompletion(ctx, strings.NewReader(input))
	if err != nil || got != "answer" || len(events) != 5 {
		t.Fatalf("tools: %+v %q %v", events, got, err)
	}
	for i, event := range events {
		if i < 3 && event.Kind != c.AIStreamKindTool {
			t.Fatalf("missing tool event %+v", event)
		}
		if strings.Contains(event.Delta, "private") {
			t.Fatal("tool arguments exposed")
		}
	}
	if _, err := readStreamCompletion(context.Background(), strings.NewReader(input)); err != nil || len(events) != 5 {
		t.Fatal("observer leaked to unrelated request")
	}
}

func TestDiagnosisStreamBoundsCancellationAndValidation(t *testing.T) {
	s := isolatedAI(t)
	for _, query := range []string{"", "workbook_id=x&trading_day=2026-02-30", "workbook_id=" + strings.Repeat("x", 257) + "&trading_day=2026-06-01"} {
		w := exchange(t, http.HandlerFunc(s.streamDiagnosisDay), "GET", "/?"+query, "", 400)
		assertCode(t, w, c.CodeInvalidRequest)
	}
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
	job, result, _ := s.jobs.start(in, c.DiagnoseSectionAll)
	defer s.jobs.stop(job, context.Canceled)
	sub := s.jobs.subscribe(in.WorkbookID, in.TradingDay)
	defer s.jobs.unsubscribe(sub)
	slow := sub.events
	for i := 0; i < 500; i++ {
		s.jobs.publish(job, c.DiagnoseSectionAll, c.AIStreamKindContent, fmt.Sprintf("line %d\n", i))
	}
	if len(job.replay) != 160 || len(slow) != 64 {
		t.Fatalf("event bounds %d %d", len(job.replay), len(slow))
	}
	s.jobs.publish(job, c.DiagnoseSectionAll, c.AIStreamKindContent, strings.Repeat("数据", 20000))
	if job.replayBytes > diagnosisReplayBytes || len(job.replay) > 160 {
		t.Fatal("byte bound exceeded")
	}
	for i, event := range job.replay {
		if !utf8.ValidString(event.Delta) || (i > 0 && event.Seq <= job.replay[i-1].Seq) {
			t.Fatal("bad chunk boundary/order")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest("GET", "/?workbook_id=wb_default_live&trading_day=2026-06-01", nil).WithContext(ctx)
	cancel()
	s.streamDiagnosisDay(httptest.NewRecorder(), req)
	if len(job.subscribers) != 1 || job.ctx.Err() != nil {
		t.Fatal("disconnect did not detach/isolate job")
	}
	s.jobs.stop(job, context.Canceled)
	awaitDone(t, job.done)
	awaitDone(t, result.done)
	if len(job.replay) != 0 || job.replayBytes != 0 {
		t.Fatal("cancel retained replay")
	}
}

func TestDiagnosisStreamLivePrivacyToggleAndReplay(t *testing.T) {
	s := isolatedAI(t)
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
	job, _, _ := s.jobs.start(in, c.DiagnoseSectionAll)
	defer s.jobs.stop(job, context.Canceled)
	observer, flush := s.diagnosisObserver(job, c.DiagnoseSectionAll)
	observer(c.AIStreamKindThinking, "$195.00 ")
	observer(c.AIStreamKindContent, "US$")
	setZen(t, s, true)
	observer(c.AIStreamKindContent, "195.00；888")
	observer(c.AIStreamKindContent, " USD；999")
	observer(c.AIStreamKindContent, " 美元。")
	flush()
	server := httptest.NewServer(http.HandlerFunc(s.streamDiagnosisDay))
	defer server.Close()
	reader := openDiagnosisSSE(t, server.URL+"/?workbook_id=wb_default_live&trading_day=2026-06-01")
	s.jobs.stop(job, context.Canceled)
	var text strings.Builder
	for {
		event, done := reader.next(t)
		if done {
			break
		}
		text.WriteString(event.Delta)
	}
	for _, secret := range []string{"195", "888", "999"} {
		if strings.Contains(text.String(), secret) {
			t.Fatalf("toggle/replay leaked: %q", text.String())
		}
	}
	if !strings.Contains(text.String(), streamMoneyMask) {
		t.Fatal("no redaction marker")
	}
}

func TestJobIDGenerationSafeCancelAndRedLineNarrative(t *testing.T) {
	registry := newJobRegistry()
	in := c.DiagnoseDayRequest{WorkbookID: "wb", TradingDay: "2026-06-05"}
	first, _, _ := registry.start(in, c.DiagnoseSectionOverviewConclusion)
	staleID := first.metadata.JobID
	if staleID == "" {
		t.Fatal("missing JobID")
	}
	cancelled, gotID := registry.cancelDay("wb", "2026-06-05", &staleID)
	if !cancelled || gotID != staleID || first.metadata.Active {
		t.Fatalf("expected matching JobID cancel: cancelled=%v id=%q", cancelled, gotID)
	}
	second, _, _ := registry.start(in, c.DiagnoseSectionOverviewConclusion)
	if second.metadata.JobID == staleID {
		t.Fatal("reused stale JobID")
	}
	// A delayed cancel carrying the old JobID must never kill the newer generation.
	cancelled, _ = registry.cancelDay("wb", "2026-06-05", &staleID)
	if cancelled || !second.metadata.Active {
		t.Fatal("stale JobID cancelled active newer job")
	}
	registry.stop(second, context.Canceled)

	// Staggered normal sibling chapters sharing one uncancelled client JobID must all succeed
	// even if Chapter 1 finishes before Chapter 2 arrives, while a cancelled JobID tombstones late chapters.
	staggeredID := "job_staggered_normal_1234"
	staggeredIn := c.DiagnoseDayRequest{JobID: &staggeredID, WorkbookID: "wb", TradingDay: "2026-06-06"}
	j1, r1, ex1 := registry.start(staggeredIn, c.DiagnoseSectionOverviewConclusion)
	if !ex1 || j1 == nil {
		t.Fatal("first staggered chapter failed to start")
	}
	registry.finish(j1, r1, c.DiagnoseDayResponse{RunID: "run_1"}, nil)
	j2, r2, ex2 := registry.start(staggeredIn, c.DiagnoseSectionKeyTrades)
	if !ex2 || j2 == nil || r2.err != nil {
		t.Fatalf("second staggered chapter falsely rejected after first finished: err=%v", r2.err)
	}
	registry.finish(j2, r2, c.DiagnoseDayResponse{RunID: "run_2"}, nil)
	if listed := registry.list(); len(listed[0].Sections) != 2 || listed[0].Sections[0].State != c.DiagnosisJobDone || listed[0].Sections[1].State != c.DiagnosisJobDone {
		t.Fatalf("staggered chapters lost DONE state: %+v", listed[0])
	}
	preCancelID := "job_precancelled_5678"
	registry.cancelDay("wb", "2026-06-07", &preCancelID)
	_, lateRes, lateEx := registry.start(c.DiagnoseDayRequest{JobID: &preCancelID, WorkbookID: "wb", TradingDay: "2026-06-07"}, c.DiagnoseSectionKeyTrades)
	if lateEx || !errors.Is(lateRes.err, context.Canceled) {
		t.Fatalf("late chapter after pre-cancel was not tombstoned: ex=%v err=%v", lateEx, lateRes.err)
	}

	// Nested red_lines thresholds + unsigned magnitude of negative PnL + base32 trade_id ending in <digit>R must verify cleanly.
	checked, err := verifyNarrativeNumbers(
		[]byte(`{"trade_id":"tr_Q2W3E4R5T6Y7U47R","danger_note":"交易 tr_Q2W3E4R5T6Y7U47R 单笔亏损 $93.25 未触及日亏红线 $500，符合 1R 纪律"}`),
		[]byte(`{"id":"tr_Q2W3E4R5T6Y7U47R","net_pnl":"-93.25","red_lines":{"max_daily_loss":{"enabled":true,"threshold":"500"}}}`),
		false,
	)
	if err != nil || !strings.Contains(string(checked), "⟦$:+93.25⟧") || !strings.Contains(string(checked), "⟦$:+500.00⟧") {
		t.Fatalf("red-line/unsigned PnL verification failed: %s %v", checked, err)
	}
}
