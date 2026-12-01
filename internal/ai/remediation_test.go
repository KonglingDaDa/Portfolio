package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestCurrencySpellingsPrivacyAndVerification(t *testing.T) {
	for _, token := range []string{"$123", "US$123", "us$123", "USD 123", "Usd 123", "123 USD", "123 usd", "123 美元", "123美元", "123美金", "⟦$:+123.00⟧"} {
		t.Run(token, func(t *testing.T) {
			raw, _ := json.Marshal(map[string]string{"text": "result " + token})
			checked, err := verifyNarrativeNumbers(raw, []byte(`{"net_pnl":"123"}`), false)
			if err != nil || !strings.Contains(string(checked), "⟦$:+123.00⟧") {
				t.Fatalf("verified %s: %s %v", token, checked, err)
			}
			if _, err = verifyNarrativeNumbers(raw, []byte(`{"net_pnl":"124"}`), false); err == nil {
				t.Fatal("unverified amount accepted")
			}
			for _, redact := range []func() ([]byte, error){
				func() ([]byte, error) { return RedactZenJSON(raw) },
				func() ([]byte, error) { return verifyNarrativeNumbers(raw, []byte(`{}`), true) },
			} {
				got, err := redact()
				if err != nil || strings.Contains(string(got), "123") || strings.Contains(string(got), "US") || strings.Contains(string(got), "$") {
					t.Fatalf("privacy leak: %s %v", got, err)
				}
			}
		})
	}
}

func TestPriorCommitmentsExcludeAllUnacceptedAIOrigins(t *testing.T) {
	s := isolatedAI(t)
	_, err := s.database.Exec(`INSERT INTO daily_reviews(workbook_id,trading_day,lessons_json) VALUES ('wb_default_live','2026-05-29','[{"title":"draft one","action":"not evidence"},{"title":"draft two","action":"not evidence"},{"title":"accepted","action":"human confirmed"},{"title":"human","action":"user rule"}]'); INSERT INTO daily_review_meta(workbook_id,trading_day,ai_provenance_json) VALUES ('wb_default_live','2026-05-29','{"conclusion.lessons.0":{"origin":"ai","accepted":false},"/conclusion/lessons/1":{"origin":"AI-legacy","accepted":false},"conclusion.lessons[2]":{"origin":"ai-diagnosis","accepted":true}}')`)
	if err != nil {
		t.Fatal(err)
	}
	raw, _, _, err := s.enrichDay(context.Background(), c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}, []byte(`{}`), provider{})
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Commitments []struct {
			Lessons []c.Lesson `json:"lessons"`
		} `json:"prior_commitments"`
	}
	if err = json.Unmarshal(raw, &got); err != nil || len(got.Commitments) != 1 || len(got.Commitments[0].Lessons) != 2 {
		t.Fatalf("commitments: %s %v", raw, err)
	}
	if got.Commitments[0].Lessons[0].Title != "accepted" || got.Commitments[0].Lessons[1].Title != "human" {
		t.Fatalf("wrong confirmed lessons: %+v", got)
	}
}

func TestChapterMergePreservesReferenceBackedMarketPhases(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	if _, err := s.database.Exec(`INSERT INTO daily_reviews(workbook_id,trading_day,ref_english_text) VALUES('wb_default_live','2026-06-01','Documented reference market structure')`); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request chatRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		var in struct {
			Section c.DiagnoseSection `json:"section"`
		}
		if err := json.Unmarshal([]byte(request.Messages[1].Content), &in); err != nil {
			t.Error(err)
		}
		switch in.Section {
		case c.DiagnoseSectionOverviewConclusion:
			completion(w, `{"executive_summary":"summary","edge_note":"edge","danger_note":"risk","lessons":[],"market_phases_insufficient_evidence":false,"market_phases":[{"title":"Reference phase","narrative":"Documented structure"}]}`)
		case c.DiagnoseSectionExecutionDiscipline:
			completion(w, `{"execution_notes":[{"category":"process","comment":"Recorded execution"}],"market_phases_insufficient_evidence":true,"market_phases":[]}`)
		default:
			completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"Recorded trade"}],"market_phases_insufficient_evidence":true,"market_phases":[]}`)
		}
	}))
	defer upstream.Close()
	configMain(t, s, upstream.URL, "fixture")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	var phases c.List[c.MarketPhase]
	for _, section := range []c.DiagnoseSection{c.DiagnoseSectionOverviewConclusion, c.DiagnoseSectionExecutionDiscipline, c.DiagnoseSectionKeyTrades} {
		out := decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"`+string(section)+`"}`, 200))
		if section == c.DiagnoseSectionOverviewConclusion {
			phases = out.MarketPhases
		}
		if len(phases) != 1 || !reflect.DeepEqual(out.MarketPhases, phases) || out.MarketPhasesInsufficientEvidence {
			t.Fatalf("lost phases after %s: %+v", section, out)
		}
		var stored string
		if err := s.database.QueryRow("SELECT output_json FROM ai_runs WHERE id=?", out.RunID).Scan(&stored); err != nil {
			t.Fatal(err)
		}
		var persisted c.DiagnoseDayResponse
		if err := json.Unmarshal([]byte(stored), &persisted); err != nil || !reflect.DeepEqual(persisted.MarketPhases, phases) || persisted.MarketPhasesInsufficientEvidence {
			t.Fatalf("stored phases lost: %s %v", stored, err)
		}
	}
}
