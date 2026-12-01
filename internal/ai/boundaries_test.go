package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestConnectionTargets(t *testing.T) {
	s := isolatedAI(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/chat/completions":
			var in chatRequest
			json.NewDecoder(r.Body).Decode(&in)
			if in.MaxTokens != 512 {
				t.Errorf("test budget %d", in.MaxTokens)
			}
			completion(w, "OK")
		case "/v1/systemone":
			io.WriteString(w, `{"answers":{"ok":{"noul":1}}}`)
		case "/v1/embeddings":
			io.WriteString(w, `{"data":[{"index":0,"embedding":[1,2]}]}`)
		case "/search":
			io.WriteString(w, `{"results":[]}`)
		default:
			t.Error(r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	p := configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	p.Jev = endpointConfig{BaseURL: server.URL, Model: "jev-latest", Enabled: true}
	p.Embedding = endpointConfig{BaseURL: server.URL, Model: "embed", Enabled: true}
	p.Search = endpointConfig{BaseURL: server.URL, Provider: "EXA", Enabled: true, AllowDomains: defaultDomains}
	raw, _ := json.Marshal(p.storedConfig)
	if _, err := s.database.Exec("UPDATE app_settings SET value_json=? WHERE key='ai_config'", string(raw)); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PORTFOLIO_AI_MAX_TOKENS", "16384")
	mux := http.NewServeMux()
	RegisterSettingsRoutes(mux, s.database, s.stateDir)
	for _, target := range []string{"MAIN", "JEV", "EMBEDDING", "SEARCH"} {
		out := decodeResponse[c.AIConnectionResult](t, exchange(t, mux, "POST", c.APIPrefix+"/settings/ai/test", `{"target":"`+target+`"}`, 200))
		if !out.Reachable || out.Detail == "" || out.LatencyMS < 0 {
			t.Fatalf("target %s %+v", target, out)
		}
	}
	exchange(t, mux, "POST", c.APIPrefix+"/settings/ai/test", `{"target":"UNKNOWN"}`, 400)
}

func TestZenDayHTTPBoundary(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	setZen(t, s, true)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		for _, leak := range []string{"903.75", "2111.25", "\"total_qty\"", "\"net_pnl\""} {
			if strings.Contains(string(body), leak) {
				t.Errorf("leaked %s", leak)
			}
		}
		completion(w, `{"grade_comment":"依据行为","executive_summary":"损益 $903.75 已隐藏","edge_note":"有依据","danger_note":"缺少盘面","execution_notes":[],"lessons":[]}`)
	}))
	defer server.Close()
	configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	raw := exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01"}`, 200)
	out := decodeResponse[c.DiagnoseDayResponse](t, raw)
	if !out.ZenRedacted || strings.Contains(string(raw), "903.75") {
		t.Fatalf("Zen response %s", raw)
	}
	var stored string
	s.database.QueryRow("SELECT output_json FROM ai_runs WHERE id=?", out.RunID).Scan(&stored)
	if strings.Contains(stored, "903.75") {
		t.Fatal("Zen stored unmasked text")
	}
}

func TestDraftRejectsChangedRevision(t *testing.T) {
	s := isolatedAI(t)
	addEvidenceTrade(t, s)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := s.database.Exec("UPDATE trade_review_meta SET revision=4 WHERE trade_id='trade-1'"); err != nil {
			t.Error(err)
		}
		completion(w, `{"trade_drafts":[{"trade_id":"trade-1","evidence":"记录","notes_md":"草稿"}]}`)
	}))
	defer server.Close()
	configMain(t, s, server.URL+"/v1", "deepseek-v4-pro")
	mux := http.NewServeMux()
	RegisterRoutes(mux, s.database, s.stateDir)
	exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-trade", `{"trade_id":"trade-1"}`, 409)
	var count int
	s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&count)
	if count != 0 {
		t.Fatal("stale draft persisted")
	}
}
func TestStockEvidenceUsesDecimalSplits(t *testing.T) {
	s := isolatedAI(t)
	_, err := s.database.Exec(`INSERT INTO stock_accounts(id,name) VALUES ('fixture-account','Fixture');
 INSERT INTO instruments(symbol,name,asset_class,root_symbol,multiplier,tick_size,default_fee_per_unit) VALUES('FIX','Fixture','STOCK','FIX','1','0.01','0');
 INSERT INTO stock_activities(id,account_id,activity_type,occurred_at,net_amount) VALUES('deposit','fixture-account','DEPOSIT','2026-01-01T12:00:00Z','1000');
 INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,qty,price,net_amount) VALUES('buy','fixture-account','FIX','BUY','2026-01-02T12:00:00Z','10','10','-100');
 INSERT INTO stock_activities(id,account_id,symbol,activity_type,occurred_at,net_amount,split_ratio) VALUES('split','fixture-account','FIX','SPLIT','2026-01-03T12:00:00Z','0','2');
 INSERT INTO stock_quotes(symbol,quote_date,close_price,source) VALUES('FIX','2026-01-05','5','MANUAL');`)
	if err != nil {
		t.Fatal(err)
	}
	day := "2026-01-05"
	account := "fixture-account"
	ev, _, err := s.stockEvidence(context.Background(), c.StockFilter{AccountID: &account, DateTo: &day})
	if err != nil {
		t.Fatal(err)
	}
	if ev["cash_pct"] != "90" {
		t.Fatalf("cash percentage %+v", ev)
	}
	positions := ev["positions"].([]map[string]any)
	if len(positions) != 1 || positions[0]["weight_pct"] != "10" {
		t.Fatalf("split valuation %+v", positions)
	}
}
func TestPrivacyMoneyCannotBeVerifiedFromQuantity(t *testing.T) {
	if _, err := verifyNarrativeNumbers([]byte(`{"note":"$7"}`), []byte(`{"total_qty":"7"}`), false); err == nil {
		t.Fatal("quantity accepted as dollar evidence")
	}
	state, err := explicitRMetrics(map[string]any{"overview": map[string]any{"net_pnl": "1.5", "expectancy": "0.5"}})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(state)
	safe, err := RedactZenJSON(raw)
	if err != nil || !strings.Contains(string(safe), "1.5") || !strings.Contains(string(safe), "0.5") {
		t.Fatalf("R metrics redacted: %s %v", safe, err)
	}
}
