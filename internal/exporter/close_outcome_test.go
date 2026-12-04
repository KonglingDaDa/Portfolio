package exporter

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/intraday"
)

func TestCloseOutcomePersistsIntoMarkdownAndNotion(t *testing.T) {
	root := t.TempDir()
	database, err := db.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	mux := http.NewServeMux()
	intraday.RegisterRoutes(mux, database, root)
	RegisterRoutes(mux, database, root)
	outcomes := []c.CloseOutcome{c.CloseOutcomeTakeProfit, c.CloseOutcomeTrailProfit, c.CloseOutcomeBreakeven, c.CloseOutcomeTrailLoss, c.CloseOutcomeStopLoss}
	for i, outcome := range outcomes {
		body := fmt.Sprintf(`{"mode":"QUICK","workbook_id":"wb_default_live","symbol":"MES","direction":"LONG","opened_at":"2026-11-25T14:%02d:00Z","net_pnl":"-3.40","close_outcome":%q}`, 30+i, outcome)
		req := httptest.NewRequest("POST", c.APIPrefix+"/intraday/trades", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != 201 {
			t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
		}
		var saved c.TradeSaveResult
		if err = json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
			t.Fatal(err)
		}
		if saved.Trades[0].CloseOutcome != outcome {
			t.Fatal("write boundary lost outcome")
		}
	}
	for _, format := range []string{"MARKDOWN", "NOTION"} {
		files := entries(t, exportRequest(t, mux, fmt.Sprintf(`{"format":%q,"scope":"WORKBOOK","workbook_id":"wb_default_live"}`, format), 200))
		prefix := ""
		if format == "NOTION" {
			prefix = "Journal/"
		}
		for i, outcome := range outcomes {
			body := string(files[fmt.Sprintf("%sTrade 2026-11-25 %04d.md", prefix, i+1)])
			if !strings.Contains(body, fmt.Sprintf("close_outcome: %q", outcome)) || !strings.Contains(body, "- Close outcome: "+string(outcome)) {
				t.Fatalf("%s export missing %s: %s", format, outcome, body)
			}
		}
		if format == "NOTION" {
			rows, err := csv.NewReader(strings.NewReader(string(files["Journal.csv"]))).ReadAll()
			if err != nil {
				t.Fatal(err)
			}
			col := len(rows[0]) - 1
			if rows[0][col] != "Close Outcome" {
				t.Fatalf("CSV outcome heading: %v", rows[0])
			}
			for i, outcome := range outcomes {
				if rows[i+1][col] != string(outcome) {
					t.Fatalf("CSV outcome %d: %v", i, rows[i+1])
				}
			}
		}
	}
}
