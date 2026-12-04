package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/marketdata"
)

func TestKlineMarketPhasesAndZenOutbound(t *testing.T) {
	for _, zen := range []bool{false, true} {
		t.Run(map[bool]string{false: "ordinary", true: "zen"}[zen], func(t *testing.T) {
			s := isolatedAI(t)
			addEvidenceTrade(t, s)
			setZen(t, s, zen)
			engine, err := marketdata.New(s.database, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer engine.Close()
			_, err = engine.ImportCSV(context.Background(), c.KlineImportCSVRequest{Symbol: "GC", Interval: "1m", CSV: "time,open,high,low,close\n2026-06-01T14:00:00Z,2111.25,2120.75,2100.25,2115.5\n2026-06-01T14:01:00Z,2115.5,2122.75,2110.25,2120.5\n"})
			if err != nil {
				t.Fatal(err)
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request chatRequest
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
				}
				var evidence struct {
					Bars []map[string]any `json:"market_session_bars"`
				}
				if err := json.Unmarshal([]byte(request.Messages[1].Content), &evidence); err != nil {
					t.Error(err)
				}
				if len(evidence.Bars) != 2 {
					t.Errorf("missing market evidence: %s", request.Messages[1].Content)
				}
				for _, bar := range evidence.Bars {
					if _, ok := bar["open_price"]; ok == zen {
						t.Errorf("privacy price field zen=%v: %+v", zen, bar)
					}
					if bar["change_pct"] == nil || bar["range_pct"] == nil || bar["bar_count"] != float64(1) || bar["direction"] != "UP" || bar["interval"] != "1m" || bar["symbol"] != "GC" || bar["segment_no"] == nil || strings.Contains(fmt.Sprint(bar["start_at"]), "隐藏") {
						t.Errorf("lost dimensionless or time metadata evidence: %+v", bar)
					}
				}
				completion(w, `{"executive_summary":"有缓存盘面依据","edge_note":"已记录行情","danger_note":"继续核对执行","lessons":[],"market_phases_insufficient_evidence":false,"market_phases":[{"title":"上涨阶段","narrative":"缓存时段收盘高于开盘"}]}`)
			}))
			defer upstream.Close()
			configMain(t, s, upstream.URL, "fixture")
			mux := http.NewServeMux()
			RegisterRoutesWithOptions(mux, s.database, s.stateDir, WithMarketSummary(engine.MarketSummary))
			out := decodeResponse[c.DiagnoseDayResponse](t, exchange(t, mux, "POST", c.APIPrefix+"/ai/diagnose-day", `{"workbook_id":"wb_default_live","trading_day":"2026-06-01","section":"OVERVIEW_CONCLUSION"}`, 200))
			if len(out.MarketPhases) != 1 || out.MarketPhasesInsufficientEvidence || out.ZenRedacted != zen {
				t.Fatalf("phase result %+v", out)
			}
			var stored string
			var redacted bool
			if err := s.database.QueryRow("SELECT output_json,zen_redacted FROM ai_runs WHERE id=?", out.RunID).Scan(&stored, &redacted); err != nil {
				t.Fatal(err)
			}
			if redacted != zen {
				t.Fatalf("persisted privacy %v", redacted)
			}
			if zen && (strings.Contains(stored, "2111.25") || strings.Contains(stored, "2120.75") || strings.Contains(stored, "open_price")) {
				t.Fatalf("persisted price leak %s", stored)
			}
		})
	}
}
func TestPrimaryMarketEvidenceEmptyAndRedacted(t *testing.T) {
	if hasPrimaryMarketEvidence([]byte(`{"market_session_bars":[]}`)) {
		t.Fatal("empty evidence accepted")
	}
	raw, err := RedactZenJSON([]byte(`{"market_session_bars":[{"open_price":"123.45","high_price":"150","low_price":"100","close_price":"140","change_pct":"13.405","bar_count":20,"direction":"UP"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if !hasPrimaryMarketEvidence(raw) || strings.Contains(string(raw), "price") || !strings.Contains(string(raw), "13.405") {
		t.Fatalf("redacted evidence %s", raw)
	}
}
