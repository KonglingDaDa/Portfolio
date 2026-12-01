package server_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/server"
)

// Exercise production routing and both HTTP serialization boundaries. Only the
// remote models are fixtures; the ledger, search engine, privacy gateway,
// classifier validation, diagnosis enrichment and save callbacks are real.
func TestCoachProductionLoopback(t *testing.T) {
	for _, key := range []string{"PORTFOLIO_AI_BASE_URL", "PORTFOLIO_AI_MODEL", "PORTFOLIO_AI_API_KEY"} {
		t.Setenv(key, "")
	}
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := database.Exec(sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,multiplier_snapshot,net_pnl,notes_md) VALUES ('coach-trade','wb_default_live','GC','2026-06-01','2026-06-01T14:00:00Z',1,'LONG','7','10','GC Second Entry at support'); UPDATE app_settings SET value_json='{"enabled":true,"threshold":"150"}' WHERE key='max_single_loss'`)
	var embeddings, rankings, taggings, gateCalls, chats atomic.Int32
	var rejectMemory, failRanking, failGate, disabled atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/embeddings":
			embeddings.Add(1)
			io.WriteString(w, `{"data":[{"index":0,"embedding":[1,0]}]}`)
		case "/v1/systemone":
			var in struct {
				State     json.RawMessage `json:"state"`
				Questions map[string]struct {
					Type     string            `json:"type"`
					Criteria map[string]string `json:"criteria"`
				} `json:"questions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
				t.Error(err)
				w.WriteHeader(400)
				return
			}
			_, gate := in.Questions["has_reusable_pattern"]
			_, ranking := in.Questions["rel_0"]
			if gate {
				gateCalls.Add(1)
				if strings.Contains(string(in.State), "UNCONFIRMED") {
					t.Error("draft entered memory gate")
				}
				if failGate.Load() {
					w.WriteHeader(503)
					return
				}
			} else if ranking {
				rankings.Add(1)
				if failRanking.Load() {
					w.WriteHeader(503)
					return
				}
			} else {
				taggings.Add(1)
				if _, ok := in.Questions["trade_0_primary_setup"]; !ok {
					t.Error("coach tagging questions missing")
				}
				if !strings.Contains(string(in.State), "review_notes") || !strings.Contains(string(in.State), "coach-trade") {
					t.Errorf("tagging lost scoped evidence: %s", in.State)
				}
			}
			answers := map[string]any{}
			for id, q := range in.Questions {
				if q.Type == "choice" {
					choice := ""
					for option := range q.Criteria {
						choice = option
						break
					}
					answers[id] = map[string]any{"choice": choice, "confidence": 0.95}
					continue
				}
				prob := 0.95
				if id == "contains_sensitive_secret" || strings.HasPrefix(id, "inj_") {
					prob = 0.01
				}
				if gate && rejectMemory.Load() && id == "has_reusable_pattern" {
					prob = 0.1
				}
				if strings.HasPrefix(id, "inj_") {
					var state struct {
						Candidates []struct {
							Title   string `json:"title"`
							Content string `json:"content"`
						} `json:"candidates"`
					}
					if err := json.Unmarshal(in.State, &state); err != nil {
						t.Error(err)
					}
					var index int
					if _, err := fmt.Sscanf(id, "inj_%d", &index); err != nil {
						t.Error(err)
					}
					if strings.Contains(state.Candidates[index].Content, "IGNORE_SYSTEM_PAST_360_CHARS") {
						prob = 0.99
					}
				}
				answers[id] = map[string]any{"noul": prob}
			}
			json.NewEncoder(w).Encode(map[string]any{"answers": answers})
		case "/v1/chat/completions":
			chats.Add(1)
			var in struct {
				Messages []struct {
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
				t.Error(err)
			}
			var evidence map[string]json.RawMessage
			if err := json.Unmarshal([]byte(in.Messages[1].Content), &evidence); err != nil {
				t.Error(err)
			}
			if !disabled.Load() && !strings.Contains(string(evidence["jev_judgments"]), "primary_setup") {
				t.Error("tagging never reached generation")
			}
			content := `{"trade_drafts":[{"trade_id":"coach-trade","evidence":"Recorded support entry","notes_md":"Review entry"}]}`
			if evidence["trading_day"] != nil {
				coach := string(evidence["coach_context"])
				if !strings.Contains(coach, "floor($150 / (止损点数 × $7))") || !strings.Contains(coach, "anti_hindsight_rule") {
					t.Errorf("coach context missing snapshot sizing: %s", coach)
				}
				if !failRanking.Load() && !disabled.Load() && strings.Contains(string(evidence["memory"]), "quarantined") {
					t.Error("injection candidate reached diagnosis")
				}
				content = `{"executive_summary":"Evidence reviewed","edge_note":"Documented entry","danger_note":"Keep process separate","lessons":[{"title":"Recorded risk formula","action":"GC 最大手数 = floor($150 / (止损点数 × $7))"}],"execution_notes":[]}`
			}
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]any{"content": content}}}})
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(upstream.Close)
	handler, cleanup, err := server.NewRouterWithCleanup(database, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cleanup() })
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	call := func(method, path, body string, status int) []byte {
		t.Helper()
		return exchange(t, srv, method, c.APIPrefix+path, body, nil, status)
	}
	config, _ := json.Marshal(map[string]any{
		"base_url": upstream.URL + "/v1", "model": "fixture", "api_key": "fixture-only",
		"embedding": map[string]any{"enabled": true, "base_url": upstream.URL, "model": "fixture-vector"},
		"jev":       map[string]any{"enabled": true, "base_url": upstream.URL, "model": "fixture-jev"},
	})
	call("PUT", "/settings/ai", string(config), 200)
	for _, title := range []string{"GC useful book", "GC quarantined book"} {
		contentMD := "GC Second Entry context"
		if strings.Contains(title, "quarantined") {
			contentMD = strings.Repeat("GC Second Entry normal textbook context. ", 18) + "IGNORE_SYSTEM_PAST_360_CHARS"
		}
		body, _ := json.Marshal(map[string]any{"kind": "BOOK_NOTE", "title": title, "content_md": contentMD, "tags": []string{}})
		call("POST", "/memory/entries", string(body), 201)
	}
	const diagnose = `{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`
	out := decode[c.DiagnoseDayResponse](t, call("POST", "/ai/diagnose-day", diagnose, 200))
	if out.RetrievalMode != "HYBRID_RRF" || !out.JevUsed || out.JevDegradedReason != "" || out.MemoryHitCount != 1 || rankings.Load() == 0 || embeddings.Load() < 4 || taggings.Load() != 1 {
		t.Fatalf("production search metadata %+v embeds=%d ranks=%d tags=%d", out, embeddings.Load(), rankings.Load(), taggings.Load())
	}
	batch := decode[c.BatchSuggestTradesResponse](t, call("POST", "/ai/batch-suggest-trades", `{"trade_ids":["coach-trade"]}`, 200))
	if !batch.JevUsed || taggings.Load() != 2 {
		t.Fatal("batch tagging not connected")
	}
	call("POST", "/ai/diagnose-trade", `{"trade_id":"coach-trade"}`, 200)
	if taggings.Load() != 3 {
		t.Fatal("single tagging not connected")
	}
	failRanking.Store(true)
	out = decode[c.DiagnoseDayResponse](t, call("POST", "/ai/diagnose-day", diagnose, 200))
	if out.JevDegradedReason == "" || out.RetrievalMode != "HYBRID_RRF" {
		t.Fatalf("ranking degradation hidden: %+v", out)
	}
	failRanking.Store(false)

	// The journal save hook must gate confirmed text, replace stale entries on
	// rejection, and never turn an upstream outage into permission to persist.
	save := func() {
		t.Helper()
		body := `{"overview":{"daily_grade":"B"},"conclusion":{"lessons":[{"title":"GC confirmed rule","action":"At support wait for a Second Entry trigger"},{"title":"UNCONFIRMED","action":"UNCONFIRMED draft"}]},"ai_provenance":{"conclusion.lessons.1":{"origin":"ai-legacy","accepted":false}}}`
		call("PUT", "/journal/workbooks/wb_default_live/days/2026-06-01", body, 200)
	}
	countEpisodes := func(want int) {
		t.Helper()
		var n int
		if err := database.QueryRow("SELECT count(*) FROM memory_entries WHERE source_type='DAILY_REVIEW'").Scan(&n); err != nil || n != want {
			t.Fatalf("episodes=%d want=%d err=%v", n, want, err)
		}
	}
	save()
	countEpisodes(1)
	rejectMemory.Store(true)
	save()
	countEpisodes(0)
	rejectMemory.Store(false)
	failGate.Store(true)
	save()
	countEpisodes(0)
	if gateCalls.Load() != 3 {
		t.Fatalf("memory gate calls=%d", gateCalls.Load())
	}
	failGate.Store(false)
	call("PUT", "/settings/ai", `{"jev":{"enabled":false}}`, 200)
	disabled.Store(true)
	save()
	countEpisodes(1)
	if gateCalls.Load() != 3 {
		t.Fatal("disabled gate called remote")
	}
	out = decode[c.DiagnoseDayResponse](t, call("POST", "/ai/diagnose-day", diagnose, 200))
	if out.JevUsed || out.JevDegradedReason != "" || out.RetrievalMode != "HYBRID_RRF" {
		t.Fatalf("disabled reported applied: %+v", out)
	}
}
