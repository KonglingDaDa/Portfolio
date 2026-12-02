package ai

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestNumericCorrectionIsBoundedAndUsesOriginalEvidence(t *testing.T) {
	for _, tc := range []struct {
		name, second string
		wantError    bool
	}{
		{"corrected", `{"danger_note":"Known $11"}`, false},
		{"same_calculation", `{"danger_note":"Still $30"}`, true},
		{"new_calculation", `{"danger_note":"Another $41"}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := isolatedAI(t)
			var calls atomic.Int32
			providerServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req chatRequest
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					return
				}
				if calls.Add(1) == 1 {
					completion(w, `{"danger_note":"Unprovided aggregate $30"}`)
					return
				}
				var correction struct {
					Evidence       json.RawMessage `json:"evidence"`
					DraftToCorrect json.RawMessage `json:"draft_to_correct"`
					InvalidField   string          `json:"invalid_field"`
					InvalidUnit    string          `json:"invalid_unit"`
				}
				if json.Unmarshal([]byte(req.Messages[1].Content), &correction) != nil || correction.InvalidField != "$.danger_note" || correction.InvalidUnit != "currency" || !strings.Contains(string(correction.DraftToCorrect), "$30") || strings.Contains(string(correction.Evidence), "30") {
					t.Error("correction changed evidence or omitted rejected draft metadata")
				}
				completion(w, tc.second)
			}))
			defer providerServer.Close()
			p := configMain(t, s, providerServer.URL, "deepseek-v4-pro")
			var notices int
			ctx := withStreamObserver(context.Background(), func(kind c.AIStreamKind, delta string) {
				if kind == c.AIStreamKindTool {
					notices++
				}
			})
			_, _, err := s.completeDayNarrative(ctx, p, "Return JSON", []byte(`{"net_pnl":"11","fee_amount":"19"}`), false, c.DiagnoseSectionOverviewConclusion)
			if (err != nil) != tc.wantError || calls.Load() != 2 || notices != 1 {
				t.Fatalf("bounded correction: error=%v calls=%d notices=%d", err, calls.Load(), notices)
			}
			if tc.wantError {
				status, _, _ := safeJobError(err)
				if status != http.StatusBadGateway {
					t.Fatal("final unverified claim must still be rejected")
				}
			}
		})
	}
}

func TestNumericCorrectionHTTPPersistenceAndCancellation(t *testing.T) {
	for _, cancelCorrection := range []bool{false, true} {
		name := "corrected_and_saved"
		if cancelCorrection {
			name = "cancel_during_correction"
		}
		t.Run(name, func(t *testing.T) {
			s := isolatedAI(t)
			addEvidenceTrade(t, s)
			var calls atomic.Int32
			entered := make(chan struct{})
			cancelled := make(chan struct{})
			release := make(chan struct{})
			defer close(release)
			providerServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if _, err := io.Copy(io.Discard, r.Body); err != nil {
					t.Error(err)
					return
				}
				if calls.Add(1) == 1 {
					completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"Unverified $987654.32"}]}`)
					return
				}
				close(entered)
				if cancelCorrection {
					select {
					case <-r.Context().Done():
						close(cancelled)
						return
					case <-release:
						return
					}
				}
				var saved int
				if err := s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&saved); err != nil || saved != 0 {
					t.Error("unverified first draft was persisted before correction")
				}
				completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"Known $903.75","insufficient_evidence":true}]}`)
			}))
			t.Cleanup(providerServer.Close)
			configMain(t, s, providerServer.URL, "deepseek-v4-pro")
			mux := http.NewServeMux()
			mux.HandleFunc("POST "+c.APIPrefix+"/ai/diagnose-day", s.diagnoseDay)
			mux.HandleFunc("POST "+c.APIPrefix+"/ai/diagnose-day/cancel", s.cancelDiagnosisDay)
			server := httptest.NewServer(mux)
			t.Cleanup(server.Close)
			client := server.Client()
			client.Timeout = 5 * time.Second
			type outcome struct {
				status int
				body   []byte
				err    error
			}
			done := make(chan outcome, 1)
			go func() {
				response, err := client.Post(server.URL+c.APIPrefix+"/ai/diagnose-day", "application/json", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"KEY_TRADES","job_id":"job_numeric_http"}`))
				if err != nil {
					done <- outcome{err: err}
					return
				}
				defer response.Body.Close()
				body, err := io.ReadAll(response.Body)
				done <- outcome{response.StatusCode, body, err}
			}()
			awaitDone(t, entered)
			wantStatus, wantSaved := http.StatusOK, 1
			if cancelCorrection {
				response, err := client.Post(server.URL+c.APIPrefix+"/ai/diagnose-day/cancel", "application/json", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01","job_id":"job_numeric_http"}`))
				if err != nil {
					t.Fatal(err)
				}
				response.Body.Close()
				if response.StatusCode != http.StatusOK {
					t.Fatal("cancel request failed")
				}
				wantStatus, wantSaved = 499, 0
				awaitDone(t, cancelled)
			}
			select {
			case result := <-done:
				if result.err != nil || result.status != wantStatus {
					t.Fatalf("correction HTTP status=%d error=%v", result.status, result.err)
				}
				if !cancelCorrection {
					var out c.DiagnoseDayResponse
					if json.Unmarshal(result.body, &out) != nil || out.RunID == "" || len(out.TradeDrafts) != 1 {
						t.Fatal("corrected HTTP response was not a saved draft")
					}
				}
			case <-time.After(5 * time.Second):
				t.Fatal("correction did not finish within the HTTP test budget")
			}
			var saved int
			if err := s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&saved); err != nil || saved != wantSaved || calls.Load() != 2 {
				t.Fatalf("correction saved=%d calls=%d error=%v", saved, calls.Load(), err)
			}
		})
	}
}

func TestNumericCorrectionRetainsZenAfterToggle(t *testing.T) {
	s := isolatedAI(t)
	setZen(t, s, true)
	var calls atomic.Int32
	providerServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		for _, message := range req.Messages {
			if strings.Contains(message.Content, "12345.67") || strings.Contains(message.Content, "net_pnl") {
				t.Error("Zen correction exposed money after toggle")
			}
		}
		if calls.Add(1) == 1 {
			setZen(t, s, false)
			completion(w, `{"danger_note":"Unsupported 87R"}`)
			return
		}
		completion(w, `{"danger_note":"Known 4.125R"}`)
	}))
	defer providerServer.Close()
	p := configMain(t, s, providerServer.URL, "deepseek-v4-pro")
	_, zen, err := s.completeDayNarrative(context.Background(), p, "Return JSON", []byte(`{"net_pnl":"12345.67","realized_r":"4.125"}`), true, c.DiagnoseSectionOverviewConclusion)
	if err != nil || !zen || calls.Load() != 2 {
		t.Fatalf("Zen correction: error=%v zen=%t calls=%d", err, zen, calls.Load())
	}
}

func TestNarrativeRejectionDiagnosticsExcludeValues(t *testing.T) {
	for _, tc := range []struct {
		name, raw, path, unit string
	}{
		{"money", `{"trade_drafts":[{"notes_md":"private prose $987654.32"}]}`, "$.trade_drafts[0].notes_md", "currency"},
		{"R", `{"execution_notes":[{"comment":"private prose 87.625R"}]}`, "$.execution_notes[0].comment", "R"},
		{"untrusted_key", `{"secret $654321":{"note":"$987654.32"}}`, "$.*.note", "currency"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := verifyNarrativeNumbers([]byte(tc.raw), []byte(`{"net_pnl":"12.34","realized_r":"4.125"}`), false)
			var mismatch *narrativeNumberError
			if !errors.As(err, &mismatch) || mismatch.Path != tc.path || mismatch.Unit != tc.unit {
				t.Fatalf("unexpected diagnostic: %v", err)
			}
			status, code, message := safeJobError(err)
			if status != http.StatusBadGateway || code != c.CodeUpstream || strings.Contains(message, "private") || strings.Contains(message, "987654") || strings.Contains(message, "87.625") {
				t.Fatal("number error changed its HTTP contract or exposed content")
			}
		})
	}
}

func TestDiagnosisDraftTypesAndNumbersOverHTTP(t *testing.T) {
	for _, tc := range []struct {
		name, insufficient, evidence string
		status                       int
	}{
		{"boolean_true", "true", "Recorded $903.75", http.StatusOK},
		{"boolean_false", "false", "Recorded 3.0125R", http.StatusOK},
		{"string_boolean", `"true"`, "Recorded trade", http.StatusBadGateway},
		{"string_explanation", `"missing chart evidence"`, "Recorded trade", http.StatusBadGateway},
		{"invented_money", "true", "Invented $987654.32", http.StatusBadGateway},
		{"invented_R", "true", "Invented 87.625R", http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := isolatedAI(t)
			addEvidenceTrade(t, s)
			providerServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req chatRequest
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					return
				}
				// Validate the prompt serialized through the real gateway,
				// rather than just checking a constant.
				if len(req.Messages) != 2 || !strings.Contains(req.Messages[0].Content, `"insufficient_evidence":true`) || !strings.Contains(req.Messages[0].Content, "不能为 null") {
					t.Error("draft boolean/ID contract missing from serialized system prompt")
				}
				evidenceJSON, _ := json.Marshal(tc.evidence)
				completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":`+string(evidenceJSON)+`,"insufficient_evidence":`+tc.insufficient+`,"notes_md":"Recorded process","lesson_summary_md":"Review missing evidence","setup_tags":[],"mistake_tags":[],"grade":"NONE","plan_adherence":"UNRATED"}]}`)
			}))
			defer providerServer.Close()
			configMain(t, s, providerServer.URL, "deepseek-v4-pro")
			mux := http.NewServeMux()
			RegisterRoutes(mux, s.database, s.stateDir)
			server := httptest.NewServer(mux)
			defer server.Close()
			response, err := server.Client().Post(server.URL+c.APIPrefix+"/ai/diagnose-day", "application/json", strings.NewReader(`{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"KEY_TRADES"}`))
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			body, err := io.ReadAll(response.Body)
			if err != nil || response.StatusCode != tc.status {
				t.Fatalf("HTTP status %d, want %d; read error %v", response.StatusCode, tc.status, err)
			}
			var saved int
			if err := s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&saved); err != nil {
				t.Fatal(err)
			}
			if tc.status == http.StatusOK {
				var out c.DiagnoseDayResponse
				if err := json.Unmarshal(body, &out); err != nil || len(out.TradeDrafts) != 1 || out.TradeDrafts[0].InsufficientEvidence != (tc.insufficient == "true") || out.RunID == "" || saved != 1 {
					t.Fatal("valid typed draft was not persisted")
				}
			} else if saved != 0 || strings.Contains(string(body), "987654") || strings.Contains(string(body), "87.625") {
				t.Fatal("rejected draft persisted or private value leaked")
			}
		})
	}
}
