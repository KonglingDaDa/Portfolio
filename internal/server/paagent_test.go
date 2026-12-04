package server_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
	"portfolio/internal/marketdata"
	"portfolio/internal/server"
)

type agentMarketProvider struct{}

func (agentMarketProvider) Fetch(_ context.Context, _ string, _ c.KlineInterval, _, to time.Time) ([]c.KlineBar, error) {
	bars := make([]c.KlineBar, 75)
	for i := range bars {
		p := decimal.NewFromInt(int64(100 + i))
		bars[i] = c.KlineBar{OpenTime: to.Unix() - int64(76-i)*300, Open: c.Decimal{Decimal: p}, High: c.Decimal{Decimal: p.Add(decimal.NewFromInt(2))}, Low: c.Decimal{Decimal: p.Sub(decimal.NewFromInt(1))}, Close: c.Decimal{Decimal: p.Add(decimal.NewFromInt(1))}}
	}
	return bars, nil
}
func TestChartAgentFullRouterSSEAndFollowup(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ResponseFormat map[string]string `json:"response_format"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		content := `{"market_state":"trading_range","direction":"neutral","market_phase":"stable","diagnosis_confidence":55,"gate_result":"wait","context_summary":"K1 等待确认"}`
		if req.ResponseFormat == nil {
			content = "K1 是原始快照的最新已收盘棒。"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		raw, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": content}}}})
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", raw)
	}))
	defer gateway.Close()
	t.Setenv("PORTFOLIO_AI_BASE_URL", gateway.URL+"/v1")
	t.Setenv("PORTFOLIO_AI_MODEL", "mock-chart")
	t.Setenv("PORTFOLIO_AI_API_KEY", "")
	dir := t.TempDir()
	database, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	router, cleanup, err := server.NewRouterWithMarketdataOptions(database, dir, marketdata.WithProvider(agentMarketProvider{}))
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	srv := httptest.NewServer(router)
	defer srv.Close()
	srv.Client().Timeout = 10 * time.Second
	prefix := c.APIPrefix + "/agent"
	preview := decode[c.AgentContextPreview](t, exchange(t, srv, "GET", prefix+"/context-preview?symbol=MES&interval=5m&refresh=true", "", nil, 200))
	if preview.ClosedBarCount < 20 {
		t.Fatalf("marketdata not wired %+v", preview)
	}
	run := decode[c.AgentRunDetail](t, exchange(t, srv, "POST", prefix+"/runs", `{"symbol":"MES","interval":"5m","data_source":"LOCAL","submit_mode":"FULL"}`, nil, 201))
	res, err := srv.Client().Get(srv.URL + prefix + "/runs/" + run.ID + "/stream")
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") || !strings.Contains(string(body), `"kind":"DONE"`) {
		t.Fatalf("SSE through production router: %d %s", res.StatusCode, body)
	}
	done := decode[c.AgentRunDetail](t, exchange(t, srv, "GET", prefix+"/runs/"+run.ID, "", nil, 200))
	if done.State != c.AgentRunStateDone || done.Stage2 == nil || !done.Stage2.GateShortCircuited {
		t.Fatalf("run not complete %+v", done.AgentRunSummary)
	}
	chat := decode[c.AgentFollowupTurn](t, exchange(t, srv, "POST", prefix+"/runs/"+run.ID+"/chat", `{"message":"K1 是哪根？"}`, nil, 200))
	if chat.Turn != 1 || chat.RunID != run.ID || chat.AnswerMD == "" {
		t.Fatalf("chat not wired %+v", chat)
	}
	exchange(t, srv, "POST", prefix+"/runs", `{"symbol":"BAD/","interval":"5m"}`, nil, 400)
}
