package paagent

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/marketdata"
	"portfolio/internal/memory"
)

type testProvider struct {
	mu    sync.Mutex
	bars  []c.KlineBar
	err   error
	calls int
}

func (p *testProvider) Fetch(_ context.Context, _ string, _ c.KlineInterval, _, _ time.Time) ([]c.KlineBar, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls++
	return append([]c.KlineBar(nil), p.bars...), p.err
}
func (p *testProvider) set(b []c.KlineBar, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.bars = b
	p.err = err
}
func (p *testProvider) count() int { p.mu.Lock(); defer p.mu.Unlock(); return p.calls }

type wireMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}
type wireRequest struct {
	Messages       []wireMessage     `json:"messages"`
	Stream         bool              `json:"stream"`
	ResponseFormat map[string]string `json:"response_format"`
}
type fixture struct {
	e        *Engine
	ledger   *sql.DB
	market   *marketdata.Engine
	mem      *memory.Engine
	provider *testProvider
	server   *httptest.Server
	dir      string
}

func newFixture(t *testing.T, n int, respond func(http.ResponseWriter, *http.Request, wireRequest)) *fixture {
	t.Helper()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req wireRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		respond(w, r, req)
	}))
	t.Cleanup(gateway.Close)
	t.Setenv("PORTFOLIO_AI_BASE_URL", gateway.URL+"/v1")
	t.Setenv("PORTFOLIO_AI_MODEL", "mock-chart")
	t.Setenv("PORTFOLIO_AI_API_KEY", "")
	t.Setenv("PORTFOLIO_AI_MAX_TOKENS", "")
	dir := t.TempDir()
	ledger, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ledger.Close() })
	provider := &testProvider{bars: linearBars(n, time.Now().Unix()-int64(n+4)*300)}
	market, err := marketdata.New(ledger, dir, marketdata.WithProvider(provider))
	if err != nil {
		t.Fatal(err)
	}
	mem, err := memory.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { market.Close(); mem.Close() })
	engine, err := New(ledger, dir, market, mem)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := engine.Close(); err != nil {
			t.Error(err)
		}
	})
	mux := http.NewServeMux()
	engine.RegisterRoutes(mux)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return &fixture{engine, ledger, market, mem, provider, server, dir}
}
func sendChunk(w http.ResponseWriter, kind, text string) error {
	raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{kind: text}}}})
	_, err := fmt.Fprintf(w, "data: %s\n\n", raw)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	return err
}
func streamJSON(w http.ResponseWriter, content string) {
	w.Header().Set("Content-Type", "text/event-stream")
	sendChunk(w, "reasoning_content", "正在核验 K1 几何。")
	runes := []rune(content)
	for len(runes) > 0 {
		n := min(23, len(runes))
		if sendChunk(w, "content", string(runes[:n])) != nil {
			return
		}
		runes = runes[n:]
	}
	fmt.Fprint(w, "data: [DONE]\n\n")
}
func (f *fixture) request(t *testing.T, method, path string, input any, status int) []byte {
	t.Helper()
	var body io.Reader
	if input != nil {
		b, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, f.server.URL+c.APIPrefix+"/agent"+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 10 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != status {
		t.Fatalf("%s %s: status %d want %d: %s", method, path, res.StatusCode, status, raw)
	}
	return raw
}
func (f *fixture) create(t *testing.T, source c.AgentDataSource, mode c.AgentSubmitMode) c.AgentRunDetail {
	t.Helper()
	raw := f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", DataSource: source, BarCount: 40, SubmitMode: mode}, 201)
	var d c.AgentRunDetail
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	return d
}
func (f *fixture) finish(t *testing.T, id string) c.AgentRunDetail {
	t.Helper()
	j, err := f.e.job(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-j.done:
	case <-time.After(10 * time.Second):
		t.Fatal("analysis timed out")
	}
	d, err := f.e.Get(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	return d
}
func requireDone(t *testing.T, d c.AgentRunDetail) {
	t.Helper()
	if d.State != c.AgentRunStateDone {
		t.Fatalf("run state %s: %s", d.State, d.ErrorMessage)
	}
}

func TestHTTPRejectInsufficientBarsAndInvalidInputs(t *testing.T) {
	var calls atomic.Int32
	f := newFixture(t, 19, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		calls.Add(1)
		streamJSON(w, validDiagnosis)
	})
	input := c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", DataSource: c.AgentDataSourcePublic}
	raw := f.request(t, "POST", "/runs", input, 400)
	if !strings.Contains(string(raw), "可用已收盘 K 线不足 20 根") || calls.Load() != 0 {
		t.Fatal("insufficient data reached model")
	}
	f.request(t, "GET", "/context-preview?symbol=MES&interval=5m&refresh=true", nil, 200)
	input.Interval = "oops"
	f.request(t, "POST", "/runs", input, 400)
	input.Interval = "5m"
	input.BarCount = 501
	f.request(t, "POST", "/runs", input, 400)
	f.request(t, "GET", "/context-preview?symbol=MES&interval=5m&refresh=oops", nil, 400)
	f.request(t, "GET", "/runs?limit=oops", nil, 400)
	f.request(t, "GET", "/runs/missing", nil, 404)
}
func TestHTTPWaitShortCircuitSSEAndPersistentReplay(t *testing.T) {
	var calls atomic.Int32
	f := newFixture(t, 90, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		calls.Add(1)
		if len(req.Messages) != 2 || !strings.Contains(req.Messages[1].Content, `"local_playbook":""`) {
			t.Error("empty playbook injected")
		}
		streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
	})
	initial := f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull)
	if initial.State != c.AgentRunStatePending {
		t.Fatal("POST did not return pending")
	}
	d := f.finish(t, initial.ID)
	requireDone(t, d)
	if calls.Load() != 1 || !d.GateShortCircuited || d.Stage2.Decision.OrderType != c.AgentOrderTypeNoOrder {
		t.Fatalf("stage2 was not short circuited %+v", d)
	}
	replay := f.request(t, "GET", "/runs/"+d.ID+"/stream", nil, 200)
	if !strings.Contains(string(replay), `"kind":"DONE"`) || !strings.Contains(string(replay), `"kind":"THINKING"`) || !strings.Contains(string(replay), `"kind":"SHORT_CIRCUIT"`) {
		t.Fatalf("SSE missing events: %s", replay)
	}
	if !strings.Contains(d.Stage1Thinking, "K1") || d.Stage1Content == "" {
		t.Fatal("stream not accumulated")
	}
	raw := f.request(t, "GET", "/runs?symbol=MES&interval=5m&limit=1", nil, 200)
	var list []c.AgentRunSummary
	if err := json.Unmarshal(raw, &list); err != nil || len(list) != 1 || list[0].ID != d.ID {
		t.Fatalf("list %s", raw)
	}
	f.request(t, "POST", "/runs/"+d.ID+"/cancel", nil, 200)
	if err := f.e.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := New(f.ledger, f.dir, f.market, f.mem)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	restored, err := again.Get(context.Background(), d.ID)
	if err != nil {
		t.Fatal(err)
	}
	requireDone(t, restored)
	if restored.Stage1Content != d.Stage1Content {
		t.Fatal("replay lost on disk")
	}
	if filepath.Base(f.dir) == "state" {
		t.Fatal("test fixture must be isolated")
	}
	if err = again.Delete(context.Background(), d.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = again.Get(context.Background(), d.ID); err == nil {
		t.Fatal("deleted record remains")
	}
}
func TestStage2RetryMountingAndFollowupPrivacy(t *testing.T) {
	var stage2Calls, chatCalls atomic.Int32
	var captured sync.Mutex
	var stage2Input string
	var chats []wireRequest
	f := newFixture(t, 90, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if req.ResponseFormat == nil {
			chatCalls.Add(1)
			captured.Lock()
			chats = append(chats, req)
			captured.Unlock()
			streamJSON(w, "K1 保持原始几何，账户 $9988.12 不作为交易依据。")
			return
		}
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			streamJSON(w, validDiagnosis)
			return
		}
		n := stage2Calls.Add(1)
		captured.Lock()
		stage2Input = req.Messages[1].Content
		captured.Unlock()
		if n == 1 {
			streamJSON(w, strings.Replace(validPlan, `"stop_loss_price":"98"`, `"stop_loss_price":"101"`, 1))
			return
		}
		if len(req.Messages) != 4 || !strings.Contains(req.Messages[3].Content, "stop < entry") {
			t.Error("retry missing concrete reason")
		}
		streamJSON(w, validPlan)
	})
	p := c.TradingPlaybook{Enabled: true, Name: "通用风控", CoreLogic: "先验证区间，账户 $54321.01 不可注入", ReviewFocus: "确认突破有效性", CustomSetupTags: c.List[string]{"range"}, CustomMistakeTags: c.List[string]{"late"}}
	raw, _ := json.Marshal(p)
	execTest(t, f.ledger, "INSERT INTO app_settings(key,value_json) VALUES('trading_playbook',?)", string(raw))
	execTest(t, f.ledger, "INSERT INTO workbooks(id,name,kind) VALUES('book','test','LIVE')")
	execTest(t, f.ledger, "INSERT OR IGNORE INTO instruments(symbol,name,asset_class,root_symbol,multiplier,tick_size,default_fee_per_unit) VALUES('MES','test','FUTURES','MES','5','0.25','0')")
	for i, outcome := range []string{"TAKE_PROFIT", "STOP_LOSS", "BREAKEVEN"} {
		id := fmt.Sprintf("tr-%d", i)
		execTest(t, f.ledger, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,multiplier_snapshot,net_pnl,realized_r,setup_tags_json) VALUES(?,'book','MES','2026-01-01','2026-01-01T12:00:00Z','2026-01-01T13:00:00Z',4,'LONG','5','87654321.09','-1','["range"]')`, id)
		execTest(t, f.ledger, "INSERT INTO trade_close_outcomes(trade_id,close_outcome) VALUES(?,?)", id, outcome)
	}
	symbol := "MES"
	_, err := memory.CreateEntry(context.Background(), f.ledger, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "MES range", ContentMD: "MES trading_range range 风险核验，账户 USD 45678.02 不应进入模型。", Symbol: &symbol})
	if err != nil {
		t.Fatal(err)
	}
	preview := f.request(t, "GET", "/context-preview?symbol=MES&interval=5m&refresh=true", nil, 200)
	var contextPreview c.AgentContextPreview
	if err = json.Unmarshal(preview, &contextPreview); err != nil {
		t.Fatal(err)
	}
	if !contextPreview.PlaybookActive || contextPreview.MemoryEntryCount != 1 || contextPreview.MatchingCaseCount != 3 {
		t.Fatalf("context preview: %s", preview)
	}
	initial := f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull)
	d := f.finish(t, initial.ID)
	requireDone(t, d)
	if d.Stage2Content != validPlan {
		t.Fatalf("stage2 content mixed multiple attempts: %q", d.Stage2Content)
	}
	if stage2Calls.Load() != 2 || len(d.DebugStages) != 3 || d.DebugStages[1].ValidationNote == "" || d.Stage2.Decision.RiskRewardRatio.String() != "2" {
		t.Fatalf("retry failed %+v", d.DebugStages)
	}
	if len(d.MountedContext.KnowledgeSnippets) != 1 || len(d.MountedContext.ExperienceCases) != 3 {
		t.Fatalf("mount missing %+v", d.MountedContext)
	}
	types := map[string]bool{}
	for _, v := range d.MountedContext.ExperienceCases {
		types[v.CaseType] = true
	}
	if !types["SUCCESS"] || !types["FAILURE"] || !types["BREAKEVEN"] {
		t.Fatal("close outcome classification ignored")
	}
	captured.Lock()
	input := stage2Input
	captured.Unlock()
	for _, secret := range []string{"54321.01", "45678.02", "87654321.09"} {
		if strings.Contains(input, secret) {
			t.Fatal("private monetary data in model input")
		}
	}
	execTest(t, f.ledger, "INSERT INTO app_settings(key,value_json) VALUES('zen_mode','true') ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json")
	for i := 0; i < 2; i++ {
		f.request(t, "POST", "/runs/"+d.ID+"/chat", c.AgentChatRequest{Message: "K1 怎样确认，账户 $9988.12", RefreshSnapshot: boolPtr(i == 1)}, 200)
	}
	if chatCalls.Load() != 2 {
		t.Fatal("chat count")
	}
	captured.Lock()
	defer captured.Unlock()
	if len(chats[0].Messages) != 3 || len(chats[1].Messages) != 5 || !strings.Contains(chats[0].Messages[1].Content, `"original_k1_open_time"`) || !strings.Contains(chats[1].Messages[1].Content, `"refresh_delta"`) {
		t.Fatal("chat lacks stable prefix or history")
	}
	got := f.request(t, "GET", "/runs/"+d.ID, nil, 200)
	if strings.Contains(string(got), "9988.12") {
		t.Fatal("chat or run leaked money")
	}
	var detail c.AgentRunDetail
	json.Unmarshal(got, &detail)
	if !detail.ZenRedacted || len(detail.Followups) != 2 || !detail.Followups[0].ZenRedacted {
		t.Fatal("privacy not latched")
	}
	execTest(t, f.ledger, "UPDATE app_settings SET value_json='false' WHERE key='zen_mode'")
	detail, err = f.e.Get(context.Background(), d.ID)
	if err != nil || !detail.ZenRedacted {
		t.Fatal("latch reversed")
	}
	f.request(t, "DELETE", "/runs/"+d.ID, nil, 204)
	var count int
	if err = f.e.store.QueryRow("SELECT count(*) FROM pa_agent_followups").Scan(&count); err != nil || count != 0 {
		t.Fatal("followups did not cascade")
	}
}
func execTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}
func boolPtr(v bool) *bool { return &v }

func TestPublicFallbackLocalIsolationAndIncrementalHTTP(t *testing.T) {
	var mu sync.Mutex
	var requests []wireRequest
	f := newFixture(t, 80, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		mu.Lock()
		requests = append(requests, req)
		mu.Unlock()
		streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
	})
	first := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, first)
	if first.IsIncremental {
		t.Fatal("first run cannot be incremental")
	}
	f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", DataSource: c.AgentDataSourceLocal, SubmitMode: c.AgentSubmitModeIncremental}, 400)
	f.provider.mu.Lock()
	bars := append([]c.KlineBar(nil), f.provider.bars...)
	f.provider.mu.Unlock()
	for i := 0; i < 3; i++ {
		b := bars[len(bars)-1]
		b.OpenTime += 300
		bars = append(bars, b)
	}
	f.provider.set(bars, nil)
	preview := f.request(t, "GET", "/context-preview?symbol=MES&interval=5m&refresh=true&bar_count=40", nil, 200)
	var p c.AgentContextPreview
	json.Unmarshal(preview, &p)
	if !p.IncrementalAvailable || p.NewClosedBars != 3 || p.BaseRunID == nil || *p.BaseRunID != first.ID {
		t.Fatalf("incremental preview %s", preview)
	}
	count := f.provider.count()
	next := f.finish(t, f.create(t, c.AgentDataSourceLocal, c.AgentSubmitModeAuto).ID)
	requireDone(t, next)
	if f.provider.count() != count {
		t.Fatal("LOCAL made network call")
	}
	if !next.IsIncremental || next.NewBarsCount != 3 || next.Stage1.IncrementalDelta.AnchorOpenTime != first.Bars[len(first.Bars)-1].OpenTime || len(next.Stage1.IncrementalDelta.NewBarRefs) != 3 {
		t.Fatal("incremental metadata missing")
	}
	mu.Lock()
	incremental := requests[len(requests)-1]
	mu.Unlock()
	if len(incremental.Messages) != 4 || !strings.Contains(incremental.Messages[2].Content, "K4") {
		t.Fatal("incremental request not shifted")
	}
	f.provider.set(nil, errors.New("upstream unavailable"))
	fallback := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, fallback)
	if !strings.Contains(fallback.FetchNotice, "upstream unavailable") {
		t.Fatal("public fallback not visible")
	}
}
func TestStage2RetryExhaustionIsError(t *testing.T) {
	var calls atomic.Int32
	f := newFixture(t, 50, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			streamJSON(w, validDiagnosis)
		} else {
			calls.Add(1)
			streamJSON(w, `{"decision":{"order_type":"LIMIT"},"terminal":{"node_id":"x","label":"x","outcome":"trade"}}`)
		}
	})
	d := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	if d.State != c.AgentRunStateError || calls.Load() != 3 || !strings.Contains(d.ErrorMessage, "两次纠正") || len(d.DebugStages) != 4 {
		t.Fatalf("invalid output did not fail %+v", d)
	}
	replay := f.request(t, "GET", "/runs/"+d.ID+"/stream", nil, 200)
	if !strings.Contains(string(replay), `"kind":"ERROR"`) {
		t.Fatal("error stream did not terminate")
	}
}

func TestLiveSSECancellationAndCleanClose(t *testing.T) {
	upstreamStarted := make(chan struct{}, 4)
	upstreamExited := make(chan struct{}, 4)
	f := newFixture(t, 70, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunk(w, "reasoning_content", "核验中，账户 ")
		sendChunk(w, "reasoning_content", "$")
		sendChunk(w, "reasoning_content", "76543.21")
		sendChunk(w, "reasoning_content", " 不作为依据。")
		upstreamStarted <- struct{}{}
		<-r.Context().Done()
		upstreamExited <- struct{}{}
	})
	d := f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull)
	select {
	case <-upstreamStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("upstream not started")
	}
	if !f.e.HasActiveJobs() {
		t.Fatal("active job invisible to updater")
	}
	res, err := http.Get(f.server.URL + c.APIPrefix + "/agent/runs/" + d.ID + "/stream")
	if err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(res.Body)
	gotDelta := make(chan string, 1)
	go func() {
		for scanner.Scan() {
			line := scanner.Text()
			if strings.Contains(line, `"kind":"THINKING"`) {
				gotDelta <- line
				return
			}
		}
		gotDelta <- ""
	}()
	select {
	case line := <-gotDelta:
		if !strings.Contains(line, "核验") {
			t.Fatalf("not a live delta: %s", line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("SSE buffered until completion")
	}
	res.Body.Close()
	f.request(t, "POST", "/runs/"+d.ID+"/cancel", nil, 200)
	cancelled := f.finish(t, d.ID)
	if cancelled.State != c.AgentRunStateCancelled {
		t.Fatalf("state %s", cancelled.State)
	}
	if strings.Contains(cancelled.Stage1Thinking, "76543.21") {
		t.Fatal("split currency leaked")
	}
	select {
	case <-upstreamExited:
	case <-time.After(5 * time.Second):
		t.Fatal("cancel left upstream alive")
	}
	next := f.create(t, c.AgentDataSourceLocal, c.AgentSubmitModeFull)
	select {
	case <-upstreamStarted:
	case <-time.After(5 * time.Second):
		t.Fatal("next upstream not started")
	}
	done := make(chan error, 1)
	go func() { done <- f.e.Close() }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not cancel and wait")
	}
	select {
	case <-upstreamExited:
	case <-time.After(5 * time.Second):
		t.Fatal("Close left upstream alive")
	}
	if f.e.HasActiveJobs() {
		t.Fatal("closed engine has active jobs")
	}
	f.e.mu.Lock()
	j := f.e.jobs[next.ID]
	f.e.mu.Unlock()
	j.mu.Lock()
	state := j.detail.State
	j.mu.Unlock()
	if state != c.AgentRunStateCancelled {
		t.Fatal("Close did not persist cancellation")
	}
}
