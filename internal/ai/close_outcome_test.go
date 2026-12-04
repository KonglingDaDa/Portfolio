package ai

import (
	"encoding/json"
	"net/http"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/intraday"
)

func TestCloseOutcomeEvidenceAndPrivacyRoundTrip(t *testing.T) {
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	mux := http.NewServeMux()
	intraday.RegisterRoutes(mux, database, dir)
	for _, outcome := range []c.CloseOutcome{c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit, c.CloseOutcomeBreakeven, c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss, c.CloseOutcomeUnset} {
		body, err := json.Marshal(map[string]any{"mode": "QUICK", "workbook_id": "wb_default_live", "symbol": "MES", "direction": "LONG", "opened_at": "2026-11-25T14:30:00Z", "net_pnl": "-3.40", "close_outcome": outcome})
		if err != nil {
			t.Fatal(err)
		}
		saved := decodeResponse[c.TradeSaveResult](t, exchange(t, mux, "POST", c.APIPrefix+"/intraday/trades", string(body), 201))
		tr := saved.Trades[0]
		svc := service{database: database}
		evidence, err := svc.tradeEvidence(t.Context(), []string{tr.ID})
		if err != nil {
			t.Fatal(err)
		}
		if len(evidence) != 1 || evidence[0]["close_outcome"] != string(outcome) {
			t.Fatalf("assistant evidence: %+v", evidence)
		}
		raw, _, err := svc.diagnosisEvidence(t.Context(), c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-11-25"}, false)
		if err != nil {
			t.Fatal(err)
		}
		for _, zen := range []bool{false, true} {
			wire := raw
			if zen {
				wire, err = RedactZenJSON(wire)
				if err != nil {
					t.Fatal(err)
				}
			}
			var doc struct {
				Trades []map[string]any `json:"trades"`
			}
			if err = json.Unmarshal(wire, &doc); err != nil {
				t.Fatal(err)
			}
			found := false
			for _, item := range doc.Trades {
				if item["id"] != tr.ID {
					continue
				}
				found = true
				if item["close_outcome"] != string(outcome) {
					t.Fatalf("zen=%v lost label: %+v", zen, item)
				}
				if _, ok := item["net_pnl"]; zen && ok {
					t.Fatalf("zen retained net amount: %+v", item)
				}
			}
			if !found {
				t.Fatal("diagnosis omitted persisted trade")
			}
		}
	}
}
