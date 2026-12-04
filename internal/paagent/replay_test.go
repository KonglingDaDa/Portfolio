package paagent

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	c "portfolio/internal/contracts"
)

func TestWaitCarriesPriorPlanAndStopsAtInvalidation(t *testing.T) {
	var wait atomic.Bool
	var plans atomic.Int32
	f := newFixture(t, 80, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			response := validDiagnosis
			if wait.Load() {
				response = strings.Replace(response, `"proceed"`, `"wait"`, 1)
			}
			streamJSON(w, response)
			return
		}
		plans.Add(1)
		streamJSON(w, strings.NewReplacer(`"100"`, `"180"`, `"98"`, `"170"`, `"104"`, `"190"`, `"106"`, `"200"`).Replace(validPlan))
	})
	first := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, first)
	wait.Store(true)
	next := f.finish(t, f.create(t, c.AgentDataSourceLocal, c.AgentSubmitModeFull).ID)
	requireDone(t, next)
	if !next.Stage2.Decision.OverlayCarried || next.Stage2.Decision.EntryPrice.String() != "180" || plans.Load() != 1 {
		t.Fatal("wait did not carry prior plan or called stage 2")
	}
	f.provider.mu.Lock()
	bars := append([]c.KlineBar(nil), f.provider.bars...)
	f.provider.mu.Unlock()
	bars[len(bars)-1].Low = price("169")
	f.provider.set(bars, nil)
	crossed := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, crossed)
	if crossed.Stage2.Decision.OverlayCarried || crossed.Stage2.Decision.EntryPrice != nil {
		t.Fatal("invalidated plan carried")
	}
	// Run C: price recovers back into [175..185], but because Run B already invalidated the plan, Run A must NEVER resurrect!
	lastTime := bars[len(bars)-1].OpenTime
	bars = append(bars, c.KlineBar{OpenTime: lastTime + 300, Open: price("178"), High: price("184"), Low: price("176"), Close: price("181")})
	f.provider.set(bars, nil)
	recovered := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, recovered)
	if recovered.Stage2.Decision.OverlayCarried || recovered.Stage2.Decision.EntryPrice != nil {
		t.Fatal("previously invalidated plan resurrected on later recovery bar")
	}
	// Run D -> E: fresh valid plan on D, then 2 new bars where the middle bar breaches stop (169) and K1 recovers (181) -> must NOT carry!
	wait.Store(false)
	freshPlan := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, freshPlan)
	wait.Store(true)
	t0 := bars[len(bars)-1].OpenTime
	bars = append(bars,
		c.KlineBar{OpenTime: t0 + 300, Open: price("178"), High: price("182"), Low: price("169"), Close: price("175")},
		c.KlineBar{OpenTime: t0 + 600, Open: price("176"), High: price("183"), Low: price("175"), Close: price("181")},
	)
	f.provider.set(bars, nil)
	midBreach := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, midBreach)
	if midBreach.Stage2.Decision.OverlayCarried || midBreach.Stage2.Decision.EntryPrice != nil {
		t.Fatal("intermediate bar breach failed to invalidate overlay")
	}
}
func TestReconnectAndDiskPrivacyIncludingFollowup(t *testing.T) {
	f := newFixture(t, 70, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if req.ResponseFormat == nil {
			streamJSON(w, "解释 K1，USD 765432.10 不可保存。")
			return
		}
		response := strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1)
		response = strings.Replace(response, "K1 为最新已收盘棒", "K1 为最新已收盘棒，账户 $765432.10 不可保存", 1)
		streamJSON(w, response)
	})
	d := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, d)
	followup, err := f.e.Chat(context.Background(), d.ID, c.AgentChatRequest{Message: "解释 $765432.10"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(followup.AnswerMD, "765432.10") {
		t.Fatal("followup leaked currency")
	}
	// Verify SSE streaming follow-up chat delivers THINKING + CONTENT + TURN before completion and scrubs currency
	sseChatReq, err := http.NewRequest("POST", f.server.URL+c.APIPrefix+"/agent/runs/"+d.ID+"/chat", strings.NewReader(`{"message":"继续分析 $765432.10"}`))
	if err != nil {
		t.Fatal(err)
	}
	sseChatReq.Header.Set("Content-Type", "application/json")
	sseChatReq.Header.Set("Accept", "text/event-stream")
	sseChatRes, err := f.server.Client().Do(sseChatReq)
	if err != nil {
		t.Fatal(err)
	}
	sseChatRaw, err := io.ReadAll(sseChatRes.Body)
	sseChatRes.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	sseChatBody := string(sseChatRaw)
	if !strings.Contains(sseChatBody, `"kind":"CONTENT"`) || !strings.Contains(sseChatBody, `"kind":"TURN"`) || strings.Contains(sseChatBody, "765432.10") {
		t.Fatalf("unexpected streaming chat body: %s", sseChatBody)
	}
	req, err := http.NewRequest("GET", f.server.URL+c.APIPrefix+"/agent/runs/"+d.ID+"/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Last-Event-ID", "2")
	res, err := f.server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(strings.NewReader(string(raw)))
	last := int64(2)
	found := false
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var event c.AgentStreamEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
			t.Fatal(err)
		}
		if event.Seq <= last {
			t.Fatal("replay duplicated already consumed events")
		}
		last = event.Seq
		found = true
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if !found || strings.Contains(string(raw), "765432.10") {
		t.Fatal("invalid or unsafe replay")
	}
	var payload, events, turn string
	if err = f.e.store.QueryRow("SELECT payload,events FROM pa_agent_runs WHERE id=?", d.ID).Scan(&payload, &events); err != nil {
		t.Fatal(err)
	}
	if err = f.e.store.QueryRow("SELECT payload FROM pa_agent_followups WHERE run_id=?", d.ID).Scan(&turn); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{payload, events, turn} {
		if strings.Contains(text, "765432.10") {
			t.Fatal("private monetary token on disk")
		}
	}
	if err = f.e.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(f.ledger, f.dir, f.market, f.mem)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	restored, err := reopened.Get(context.Background(), d.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(restored.Followups) != 2 || restored.Followups[0].ID != followup.ID {
		t.Fatal("followup did not survive restart")
	}
	var journal string
	var foreignKeys, strict int
	if err = reopened.store.QueryRow("PRAGMA journal_mode").Scan(&journal); err != nil {
		t.Fatal(err)
	}
	if err = reopened.store.QueryRow("PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		t.Fatal(err)
	}
	if err = reopened.store.QueryRow("SELECT count(*) FROM pragma_table_list WHERE name IN ('pa_agent_runs','pa_agent_followups') AND strict=1").Scan(&strict); err != nil {
		t.Fatal(err)
	}
	if journal != "wal" || foreignKeys != 1 || strict != 2 {
		t.Fatal("store durability/schema settings missing")
	}
}
func TestRequestModeValidationAndAnchorLimit(t *testing.T) {
	for _, r := range []c.AgentCreateRunRequest{{Symbol: "MES", Interval: "5m", DataSource: "INVALID"}, {Symbol: "MES", Interval: "5m", Stance: "INVALID"}, {Symbol: "MES", Interval: "5m", SubmitMode: "INVALID"}, {Symbol: "MES", Interval: "5m", BarCount: 19}} {
		if normalizeRequest(&r) == nil {
			t.Fatalf("invalid accepted %+v", r)
		}
	}
	base := &c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Symbol: "MES", Interval: "5m", State: c.AgentRunStateDone}, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "100", "101", "99", "100"), Closed: true, Seq: 1}}}
	for _, n := range []int{0, 1, 10, 11, 24, 25} {
		current := c.AgentRunDetail{AgentRunSummary: base.AgentRunSummary}
		for i := 0; i <= n; i++ {
			current.Bars = append(current.Bars, c.AgentSnapshotBar{KlineBar: bar(1000+int64(i)*300, "100", "101", "99", "100"), Closed: true, Seq: n + 1 - i})
		}
		count, _ := incrementalBase(current, base, false)
		want := n
		if n > 24 {
			want = 0
		}
		if count != want {
			t.Fatalf("N=%d got %d", n, count)
		}
	}
}
func TestRawJSONScrubsEscapedWhitespace(t *testing.T) {
	b, err := scrubJSON(map[string]any{"text": "USD\n123456.78", "nested": []string{"$123456.78", "K1", "100.50"}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "123456.78") || !strings.Contains(string(b), "100.50") {
		t.Fatalf("JSON scrub: %s", b)
	}
	var s moneyStream
	out := s.push("$"+strings.Repeat("1", 2048)+" finish", true)
	if strings.Contains(out, strings.Repeat("1", 8)) || len(out) > 100 {
		t.Fatal("unbounded monetary suffix not quarantined")
	}
	for _, raw := range []string{`{"x":"K999999999999999999999999999"}`, `{"bar_from":9999999999999999999999999}`} {
		if _, err = shiftKlineRefs([]byte(raw), 2); err == nil {
			t.Fatal(fmt.Sprintf("overflow accepted: %s", raw))
		}
	}
}
