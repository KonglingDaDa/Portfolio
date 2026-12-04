package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestChatPrivacyUpgradeWhileWaitingForDatabase(t *testing.T) {
	for _, waitFor := range []string{"connection", "writer"} {
		t.Run(waitFor, func(t *testing.T) {
			s := isolatedAI(t)
			s.database.SetMaxOpenConns(1)
			if waitFor == "writer" {
				s.database.SetMaxOpenConns(2)
			}
			held, err := s.database.Conn(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			var once sync.Once
			release := func() {
				once.Do(func() {
					if waitFor == "writer" {
						if _, err := held.ExecContext(context.Background(), "ROLLBACK"); err != nil {
							t.Error(err)
						}
					}
					if err := held.Close(); err != nil {
						t.Error(err)
					}
				})
			}
			defer release()
			if waitFor == "writer" {
				if _, err := held.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(withTaskPrivacy(context.Background()), 5*time.Second)
			defer cancel()
			before := s.database.Stats().WaitCount
			finished := make(chan error, 1)
			go func() {
				finished <- s.chatWrite(ctx, func(tx *sql.Tx, zen bool) error {
					if !zen {
						return fmt.Errorf("privacy latch lost while waiting")
					}
					_, err := tx.ExecContext(ctx, `INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,zen_redacted,output_json) VALUES('chat-lock','DAY_CHAT','wb_default_live','2026-06-01','fixture',?,'{}')`, zen)
					return err
				})
			}()
			waiting := func() bool {
				stats := s.database.Stats()
				if waitFor == "writer" {
					return stats.InUse == 2
				}
				return stats.WaitCount > before
			}
			deadline := time.Now().Add(time.Second)
			for !waiting() && time.Now().Before(deadline) {
				runtime.Gosched()
			}
			if !waiting() {
				t.Fatal("did not reach database wait")
			}
			upgraded := make(chan struct{})
			go func() { retainTaskZen(ctx, true); close(upgraded) }()
			select {
			case <-upgraded:
			case <-time.After(time.Second):
				release()
				t.Fatal("reversed lock order")
			}
			release()
			if err := <-finished; err != nil {
				t.Fatal(err)
			}
			var zen bool
			if err := s.database.QueryRow("SELECT zen_redacted FROM ai_runs WHERE id='chat-lock'").Scan(&zen); err != nil || !zen {
				t.Fatal("commit privacy mismatch", err)
			}
		})
	}
}

func TestVisionRetryCannotSendAfterZenUpgrade(t *testing.T) {
	s := isolatedAI(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		setZen(t, s, true)
		w.WriteHeader(400)
		fmt.Fprint(w, `{"error":"unsupported response_format"}`)
	}))
	defer server.Close()
	p := configMain(t, s, server.URL, "vision-fixture")
	_, err := s.completeMessages(withTaskPrivacy(context.Background()), p, []chatMessage{{Role: "system", Content: "describe image"}, {Role: "user", Content: "{}", ImageURL: "data:image/png;base64,AA=="}}, true, 0)
	if err == nil || !strings.Contains(err.Error(), "隐私脱敏模式") || calls.Load() != 1 {
		t.Fatal("retry crossed privacy boundary", err, calls.Load())
	}
}

func TestFreeChatPreservesMarkdownFences(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(fmt.Sprint(stream), func(t *testing.T) {
			s := isolatedAI(t)
			answer := "```text\n复盘记录清单\n```"
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if stream {
					w.Header().Set("Content-Type", "text/event-stream")
					frame, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": answer}, "finish_reason": "stop"}}})
					fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", frame)
				} else {
					completion(w, answer)
				}
			}))
			defer server.Close()
			p := configMain(t, s, server.URL, "fixture")
			got, err := s.completeMessages(context.Background(), p, []chatMessage{{Role: "system", Content: "Markdown review"}, {Role: "user", Content: "复盘"}}, false, 0)
			if err != nil || got != answer {
				t.Fatal(got, err)
			}
		})
	}
}

func TestChatUsesLatestTenTurnsWithoutReasoning(t *testing.T) {
	s := isolatedAI(t)
	for i := 0; i < 12; i++ {
		turn := c.DayChatTurn{ID: fmt.Sprint(i), Question: fmt.Sprintf("question-%02d", i), AnswerMD: fmt.Sprintf("answer-%02d", i), ReasoningSummary: "must-not-replay-reasoning"}
		raw, err := json.Marshal(turn)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.database.Exec(`INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,output_json,created_at) VALUES(?,'DAY_CHAT','wb_default_live','2026-06-01','fixture',?,'2026-06-01T14:00:00Z')`, turn.ID, string(raw)); err != nil {
			t.Fatal(err)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		if len(req.Messages) != 24 || req.Messages[3].Content != "question-02" || req.Messages[22].Content != "answer-11" {
			t.Error("latest ten history/order not respected")
		}
		for _, m := range req.Messages {
			if strings.Contains(m.Content, "must-not-replay-reasoning") {
				t.Error("reasoning replay")
			}
		}
		completion(w, "据已保存记录核查。")
	}))
	defer server.Close()
	configMain(t, s, server.URL, "chat-fixture")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	exchange(t, mux, "POST", c.APIPrefix+"/ai/day-chat", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","message":"复盘"}`, 200)
	exchange(t, mux, "POST", c.APIPrefix+"/ai/day-chat", `{"workbook_id":"missing","trading_day":"2026-06-01","message":"复盘"}`, 404)

	// R1 P2-2: GET /ai/day-chat with >100 turns must return the latest 100 turns in chronological order.
	for i := 20; i < 130; i++ {
		turn := c.DayChatTurn{ID: fmt.Sprintf("bulk-%03d", i), Question: fmt.Sprintf("q-%03d", i), AnswerMD: fmt.Sprintf("a-%03d", i)}
		raw, _ := json.Marshal(turn)
		if _, err := s.database.Exec(`INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,output_json,created_at) VALUES(?,'DAY_CHAT','wb_default_live','2026-06-02','fixture',?,'2026-06-02T14:00:00Z')`, turn.ID, string(raw)); err != nil {
			t.Fatal(err)
		}
	}
	thread := decodeResponse[c.DayChatThread](t, exchange(t, mux, "GET", c.APIPrefix+"/ai/day-chat?workbook_id=wb_default_live&trading_day=2026-06-02", "", 200))
	if len(thread.Turns) != 100 || thread.Turns[0].Question != "q-030" || thread.Turns[99].Question != "q-129" {
		t.Fatalf("expected latest 100 chronological turns (q-030..q-129), got len=%d first=%q last=%q", len(thread.Turns), thread.Turns[0].Question, thread.Turns[len(thread.Turns)-1].Question)
	}
}

func TestDayChatMidFlightZenUpgradeScrubsAnswerBareNumbers(t *testing.T) {
	s := isolatedAI(t)
	setZen(t, s, false)
	upstreamServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// User flips Zen mode ON while the upstream request started in plain mode is in flight.
		setZen(t, s, true)
		completion(w, "复核结论：账户余额 12345.67，账号 987654321，净额 $500.00；请严格执行 1:2 风险回报与 1% 仓位。")
	}))
	defer upstreamServer.Close()
	configMain(t, s, upstreamServer.URL, "chat-midflight-zen")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)

	posted := decodeResponse[c.DayChatTurn](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/day-chat", `{"workbook_id":"wb_default_live","trading_day":"2026-06-03","message":"我的账户余额 12345.67 怎么复盘？"}`, 200))
	if !posted.ZenRedacted {
		t.Fatal("expected turn to latch ZenRedacted=true")
	}
	for _, secret := range []string{"12345.67", "987654321", "500.00", "$"} {
		if strings.Contains(posted.AnswerMD, secret) || strings.Contains(posted.Question, secret) {
			t.Fatalf("POST response leaked %q: q=%q a=%q", secret, posted.Question, posted.AnswerMD)
		}
	}
	if !strings.Contains(posted.AnswerMD, "1:2") || !strings.Contains(posted.AnswerMD, "1%") {
		t.Fatalf("expected dimensionless notation preserved in answer, got %q", posted.AnswerMD)
	}

	gotThread := decodeResponse[c.DayChatThread](t, exchange(t, mux, "GET", c.APIPrefix+"/ai/day-chat?workbook_id=wb_default_live&trading_day=2026-06-03", "", 200))
	if !gotThread.ZenMode || len(gotThread.Turns) != 1 {
		t.Fatalf("unexpected GET thread: %+v", gotThread)
	}
	var storedJSON string
	var storedZen bool
	if err := s.database.QueryRow(`SELECT zen_redacted, output_json FROM ai_runs WHERE id=?`, posted.ID).Scan(&storedZen, &storedJSON); err != nil {
		t.Fatal(err)
	}
	if !storedZen {
		t.Fatal("expected stored zen_redacted=true")
	}
	for _, secret := range []string{"12345.67", "987654321", "500.00", "$"} {
		if strings.Contains(gotThread.Turns[0].AnswerMD, secret) || strings.Contains(storedJSON, secret) {
			t.Fatalf("GET or SQLite row leaked %q: stored=%s", secret, storedJSON)
		}
	}
}
