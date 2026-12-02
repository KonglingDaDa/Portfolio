package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	c "portfolio/internal/contracts"
)

// Permanent regression for the independent review's gateway-observed Zen leak.
// Every case switches the stored setting off before numeric correction begins.
func TestDiagnosisCorrectionRetainsObservedZen(t *testing.T) {
	for _, scenario := range []string{"initial", "prompt_hook", "history_jev", "gateway_compatibility_retry"} {
		t.Run(scenario, func(t *testing.T) {
			s := isolatedAI(t)
			addEvidenceTrade(t, s)
			if scenario == "initial" {
				setZen(t, s, true)
			}
			var calls atomic.Int32
			firstGeneration := int32(1)
			if scenario == "gateway_compatibility_retry" {
				firstGeneration = 2
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/systemone" {
					raw, err := io.ReadAll(r.Body)
					if err != nil || strings.Contains(string(raw), "903.75") || strings.Contains(string(raw), "net_pnl") {
						t.Error("history Jev did not redact its request")
					}
					setZen(t, s, false)
					io.WriteString(w, `{"answers":{"ok":{"noul":0.9}}}`)
					return
				}
				var req chatRequest
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					return
				}
				n := calls.Add(1)
				if scenario == "gateway_compatibility_retry" && n == 1 {
					setZen(t, s, true)
					w.WriteHeader(http.StatusBadRequest)
					io.WriteString(w, `{"error":"unsupported response_format"}`)
					return
				}
				for _, message := range req.Messages {
					for _, forbidden := range []string{"903.75", "net_pnl", "773399.12"} {
						if strings.Contains(message.Content, forbidden) {
							t.Error("task privacy was lost before an outbound request")
						}
					}
				}
				if n == firstGeneration {
					setZen(t, s, false)
					completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"Unsupported 87R and $773399.12","insufficient_evidence":true}]}`)
					return
				}
				completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"Recorded $903.75","insufficient_evidence":true}]}`)
			}))
			defer upstream.Close()
			configMain(t, s, upstream.URL, "deepseek-v4-pro")
			if scenario == "prompt_hook" {
				s.prompt = func(_ context.Context, pc PromptContext) (string, error) {
					setZen(t, s, true)
					return pc.DefaultPrompt, nil
				}
			}
			if scenario == "history_jev" {
				s.history = func(ctx context.Context, _ c.DiagnoseDayRequest) (HistoryBundle, error) {
					setZen(t, s, true)
					_, err := s.evaluateJev(ctx, endpointConfig{BaseURL: upstream.URL, Model: "jev-latest"}, map[string]string{"net_pnl": "903.75"}, map[string]JevQuestion{"ok": {Type: "noul", Instructions: "Has evidence?"}})
					return HistoryBundle{}, err
				}
			}
			out, err := s.runDayDiagnosis(context.Background(), c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}, c.DiagnoseSectionKeyTrades)
			if err != nil {
				t.Fatal(err)
			}
			var savedZen bool
			var savedJSON string
			if err := s.database.QueryRow("SELECT zen_redacted, output_json FROM ai_runs WHERE id=?", out.RunID).Scan(&savedZen, &savedJSON); err != nil {
				t.Fatal(err)
			}
			if calls.Load() != firstGeneration+1 || !out.ZenRedacted || !savedZen || strings.Contains(savedJSON, "903.75") || strings.Contains(savedJSON, "773399.12") {
				t.Fatal("gateway/history-observed privacy was not retained through correction and storage")
			}
		})
	}
}

func TestTaskPrivacyConcurrentIsolation(t *testing.T) {
	s := isolatedAI(t)
	root := context.Background()
	privateTask, plainTask := withTaskPrivacy(root), withTaskPrivacy(root)
	setZen(t, s, true)
	if _, zen, err := s.privateInput(privateTask, `{"net_pnl":"903.75"}`); err != nil || !zen {
		t.Fatal("private task did not observe Zen")
	}
	setZen(t, s, false)
	var wg sync.WaitGroup
	for i := 0; i < 32; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			ctx, cancel := context.WithCancel(withTaskPrivacy(privateTask))
			defer cancel()
			retainTaskZen(ctx, true)
			raw, zen, err := s.privateInput(ctx, `{"net_pnl":"903.75"}`)
			if err != nil || !zen || strings.Contains(raw, "903.75") {
				t.Error("private child lost its parent's state")
			}
		}()
		go func() {
			defer wg.Done()
			raw, zen, err := s.privateInput(withTaskPrivacy(plainTask), `{"net_pnl":"903.75"}`)
			if err != nil || zen || !strings.Contains(raw, "903.75") {
				t.Error("independent task inherited another task's privacy")
			}
		}()
	}
	wg.Wait()
	if retainTaskZen(root, false) || retainTaskZen(withTaskPrivacy(root), false) {
		t.Fatal("finished task contaminated its parent or a new task")
	}
}

func TestTaskPrivacyReachesAllOutboundClients(t *testing.T) {
	s := isolatedAI(t)
	ctx := withTaskPrivacy(context.Background())
	setZen(t, s, true)
	if _, err := s.zenMode(ctx); err != nil {
		t.Fatal(err)
	}
	setZen(t, s, false)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(r.Body)
		if err != nil || strings.Contains(string(raw), "903.75") || strings.Contains(string(raw), "net_pnl") {
			t.Error("outbound client lost inherited task privacy")
		}
		calls.Add(1)
		switch r.URL.Path {
		case "/chat/completions":
			completion(w, `{"ok":true}`)
		case "/v1/systemone":
			io.WriteString(w, `{"answers":{"ok":{"noul":0.9}}}`)
		case "/v1/embeddings":
			io.WriteString(w, `{"data":[{"index":0,"embedding":[0.5,1]}]}`)
		case "/search":
			io.WriteString(w, `{"results":[]}`)
		default:
			t.Error("unexpected outbound route")
		}
	}))
	defer server.Close()
	p := configMain(t, s, server.URL, "deepseek-v4-pro")
	const evidence = `{"net_pnl":"903.75","realized_r":"3.0125"}`
	if _, err := s.complete(ctx, p, "System $903.75", evidence, true, 0); err != nil {
		t.Fatal(err)
	}
	e := endpointConfig{BaseURL: server.URL, Model: "fixture"}
	if _, err := s.evaluateJev(ctx, e, json.RawMessage(evidence), map[string]JevQuestion{"ok": {Type: "noul", Instructions: "Has evidence?"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.embed(ctx, e, []string{evidence}); err != nil {
		t.Fatal(err)
	}
	e.Provider, e.AllowDomains = "EXA", defaultDomains
	if _, err := s.search(ctx, e, evidence, "2026-06-01"); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 4 {
		t.Fatal("not every outbound client was exercised")
	}
}

func TestDayPersistenceUsesLatestTaskPrivacy(t *testing.T) {
	s := isolatedAI(t)
	ctx := withTaskPrivacy(context.Background())
	out := c.DiagnoseDayResponse{ExecutiveSummary: "Recorded $903.75"}
	retainTaskZen(ctx, true)
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
	if err := s.saveDayRun(ctx, in, c.DiagnoseSectionAll, "fixture", []byte(`{"net_pnl":"903.75"}`), &out); err != nil {
		t.Fatal(err)
	}
	var zen bool
	var raw string
	if err := s.database.QueryRow("SELECT zen_redacted, output_json FROM ai_runs WHERE id=?", out.RunID).Scan(&zen, &raw); err != nil {
		t.Fatal(err)
	}
	if !zen || !out.ZenRedacted || strings.Contains(raw, "903.75") || strings.Contains(out.ExecutiveSummary, "903.75") {
		t.Fatal("persistence trusted stale chapter privacy")
	}
}

func TestJobPrivacySurvivesStaggeredChaptersButNotNewJobs(t *testing.T) {
	jobs := newJobRegistry()
	id := "job_privacy_staggered"
	in := c.DiagnoseDayRequest{WorkbookID: "wb", TradingDay: "2026-06-01", JobID: &id}
	job, result, _ := jobs.start(in, c.DiagnoseSectionOverviewConclusion)
	retainTaskZen(job.ctx, true)
	jobs.finish(job, result, c.DiagnoseDayResponse{}, nil)
	job, result, _ = jobs.start(in, c.DiagnoseSectionKeyTrades)
	if !retainTaskZen(job.ctx, false) {
		t.Fatal("staggered sibling chapter lost task privacy")
	}
	jobs.finish(job, result, c.DiagnoseDayResponse{}, nil)
	newID := "job_privacy_new_task"
	in.JobID = &newID
	job, _, _ = jobs.start(in, c.DiagnoseSectionOverviewConclusion)
	defer jobs.stop(job, context.Canceled)
	if retainTaskZen(job.ctx, false) {
		t.Fatal("new job inherited the previous job's privacy")
	}
}
