package paagent

import (
	"encoding/json"
	c "portfolio/internal/contracts"
	"strings"
	"testing"
)

const validPlan = `{"decision":{"order_type":"LIMIT","order_direction":"LONG","entry_price":"100","stop_loss_price":"98","take_profit_price":"104","take_profit_price_2":"106","risk_reward_ratio":"999","planned_rr_2":"999","estimated_win_rate":60},"terminal":{"node_id":"RISK_PASS","outcome":"trade","label":"有效计划"},"next_bar_forecast":{"probabilities":[{"key":"up","pct":2},{"key":"down","pct":1},{"key":"flat","pct":1}]},"next_state_forecast":{"probabilities":[{"key":"stable","pct":0},{"key":"changing","pct":0},{"key":"unknown","pct":0}]}}`
const validDiagnosis = `{"market_state":"trading_range","direction":"neutral","diagnosis_confidence":70,"market_phase":"stable","context_summary":"K1 为最新已收盘棒","detected_patterns":["range"],"key_signals":["MES"],"gate_trace":[{"node_id":"ENV","phase":"GATE","title":"环境","question":"证据是否充足","answer":"是","passed":true,"reason":"K1 确认","bar_range":"K1-K3","bar_from":1,"bar_to":3}],"gate_result":"proceed"}`

func TestValidatePlanMonotonicPricesAndRR(t *testing.T) {
	s, err := validateStage2("```json\n" + validPlan + "\n```")
	if err != nil {
		t.Fatal(err)
	}
	if s.Decision.RiskRewardRatio.String() != "2" || s.Decision.PlannedRR2.String() != "3" {
		t.Fatal("RR not recomputed")
	}
	for _, f := range []*c.AgentForecastBlock{s.NextBarForecast, s.NextStateForecast} {
		sum := 0
		for _, p := range f.Probabilities {
			sum += p.Pct
		}
		if sum != 100 {
			t.Fatalf("forecast sum %d", sum)
		}
	}
	cases := []struct{ old, new string }{
		{`"stop_loss_price":"98"`, `"stop_loss_price":"101"`},
		{`"entry_price":"100"`, `"entry_price":"0"`},
		{`"take_profit_price_2":"106"`, `"take_profit_price_2":"103"`},
		{`"take_profit_price_2":"106"`, `"take_profit_price_2":null`},
		{`"order_direction":"LONG"`, `"order_direction":"INVALID"`},
		{`"outcome":"trade"`, `"outcome":"wait"`},
	}
	for _, tc := range cases {
		if _, err := validateStage2(strings.Replace(validPlan, tc.old, tc.new, 1)); err == nil {
			t.Fatalf("invalid accepted %s", tc.new)
		}
	}
	short := strings.NewReplacer(`"LONG"`, `"SHORT"`, `"98"`, `"102"`, `"104"`, `"96"`, `"106"`, `"94"`).Replace(validPlan)
	if _, err := validateStage2(short); err != nil {
		t.Fatalf("valid short rejected: %v", err)
	}
	noOrder := strings.NewReplacer(`"LIMIT"`, `"NO_ORDER"`, `"trade"`, `"wait"`).Replace(validPlan)
	s, err = validateStage2(noOrder)
	if err != nil {
		t.Fatal(err)
	}
	if s.Decision.EntryPrice != nil || s.Decision.StopLossPrice != nil || s.Decision.TakeProfitPrice != nil || s.Decision.TakeProfitPrice2 != nil || s.Decision.EstimatedWinRate != nil {
		t.Fatal("no order retained prices")
	}
	if _, err := validateStage2(`{"decision":{}}`); err == nil {
		t.Fatal("missing fields accepted")
	}
	if _, err := validateStage2(strings.Replace(validPlan, `"estimated_win_rate":60`, `"entry_basis_bar":"K1 收于 6012.25","estimated_win_rate":60`, 1)); err == nil {
		t.Fatal("prose inside entry_basis_bar must be rejected")
	}
	if _, err := validateStage1(strings.Replace(validDiagnosis, `"gate_result":"proceed"`, `"bar_by_bar_summary":[{"bar":"K1 收于 6012.25"}],"gate_result":"proceed"`, 1)); err == nil {
		t.Fatal("prose inside bar_by_bar_summary.bar must be rejected")
	}
}
func TestWaitOverlayBounds(t *testing.T) {
	p, err := validateStage2(validPlan)
	if err != nil {
		t.Fatal(err)
	}
	d := c.AgentRunDetail{Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "100", "103", "99", "102")}}}
	base := &c.AgentRunDetail{Stage2: p, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "100", "103", "99", "102")}}}
	s := waitDecision(d, base)
	if !s.GateShortCircuited || !s.Decision.OverlayCarried || s.Decision.OrderType != c.AgentOrderTypeNoOrder || s.Decision.EntryPrice.String() != "100" {
		t.Fatalf("overlay not carried %+v", s)
	}
	d.Bars[0].Low = price("98")
	if waitDecision(d, base).Decision.OverlayCarried {
		t.Fatal("stop touched but carried")
	}
	d.Bars[0].Low = price("99")
	d.Bars[0].High = price("104")
	if waitDecision(d, base).Decision.OverlayCarried {
		t.Fatal("target touched but carried")
	}
}
func TestStage1ValidationAndIncrementalMessages(t *testing.T) {
	s, err := validateStage1(validDiagnosis)
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`{}`, strings.Replace(validDiagnosis, `"stable"`, `"oops"`, 1), strings.Replace(validDiagnosis, `"proceed"`, `"oops"`, 1)} {
		if _, err = validateStage1(raw); err == nil {
			t.Fatal("invalid diagnosis accepted")
		}
	}
	base := &c.AgentRunDetail{Stage1: s, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "1", "2", "1", "2")}}}
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{IsIncremental: true, NewBarsCount: 3}}
	msgs, err := stage1Messages(d, "", base)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 4 || msgs[2].Role != "assistant" || !strings.Contains(msgs[2].Content, "K4") {
		t.Fatal("incremental messages missing shifted diagnosis")
	}
	var got c.AgentStage1Diagnosis
	if err = json.Unmarshal([]byte(msgs[2].Content), &got); err != nil {
		t.Fatal(err)
	}
	if *got.GateTrace[0].BarFrom != 4 || *got.GateTrace[0].BarTo != 6 {
		t.Fatal("numeric trace endpoints not shifted")
	}
}
func TestSQLiteURIWindows(t *testing.T) {
	if got := sqliteURI(`C:\data folder\pa_agent.db`, true); got != "file:///C:/data%20folder/pa_agent.db" {
		t.Fatalf("windows URI %s", got)
	}
}
