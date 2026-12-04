package paagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/marketdata"
	"portfolio/internal/memory"
)

func TestPublicFeedClockSeparatesFormingBar(t *testing.T) {
	bucket := time.Now().Unix()/300*300 - 900
	observed := bucket + 35
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Query().Get("interval") != "5m" {
			http.Error(w, "companion fixture absent", http.StatusServiceUnavailable)
			return
		}
		timestamps := []int64{bucket - 300, bucket, observed}
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"regularMarketTime":%d,"exchangeDataDelayedBy":10},"timestamp":%s,"indicators":{"quote":[{"open":[100,101,102],"high":[102,103,104],"low":[99,100,101],"close":[101,102,103]}]}}]}}`, observed, mustJSON(t, timestamps))
	}))
	defer upstream.Close()
	f := newFixture(t, 0, func(w http.ResponseWriter, r *http.Request, req wireRequest) { t.Error("preview called model") })
	market, err := marketdata.New(f.ledger, t.TempDir(), marketdata.WithBaseURL(upstream.URL))
	if err != nil {
		t.Fatal(err)
	}
	defer market.Close()
	engine, err := New(f.ledger, "", market, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	ctx := context.Background()
	r := c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", BarCount: 20, DataSource: c.AgentDataSourcePublic}
	d, err := engine.snapshot(ctx, r, true)
	if err != nil || !d.DataDelayed || d.DataLagSeconds < 600 || len(d.Bars) != 1 || d.Bars[0].OpenTime != bucket-300 || d.Bars[0].Seq != 1 {
		t.Fatalf("snapshot: bars=%+v lag=%d delayed=%t err=%v", d.Bars, d.DataLagSeconds, d.DataDelayed, err)
	}
	if d.FormingBar == nil || d.FormingBar.OpenTime != bucket || d.FormingBar.Closed || d.FormingBar.Seq != 0 || d.FormingBar.Close.String() != "103" {
		t.Fatalf("forming bar: %+v", d.FormingBar)
	}
	if calls.Load() != 3 || len(d.HTFContext) != 2 || !strings.Contains(d.HTFContext[0].Note, "503") {
		t.Fatalf("HTF fetch failure should be visible: calls=%d context=%+v", calls.Load(), d.HTFContext)
	}
	p, err := engine.Preview(ctx, r, false)
	if err != nil || !p.DataDelayed || p.FormingBarOpenTime == nil || *p.FormingBarOpenTime != bucket || len(p.HTFContext) != 2 || calls.Load() != 3 {
		t.Fatalf("cached preview %+v err=%v", p, err)
	}
	r.DataSource = c.AgentDataSourceLocal
	p, err = engine.Preview(ctx, r, true)
	if err != nil || p.DataDelayed || p.DataLagSeconds != 0 || p.ClosedBarCount != 2 || p.FormingBarOpenTime != nil || calls.Load() != 3 {
		t.Fatalf("local clock %+v err=%v", p, err)
	}
	// Simulate upstream outage after fetching a 35s partial bar, then jump wall clock +20m past bucket close:
	// computeFeatures using FeedObservation must keep the partial bar as FormingBar rather than promoting it to K1.
	upstream.Close()
	r.DataSource = c.AgentDataSourcePublic
	laterObs, laterLag, laterDelayed, err := market.FeedObservation(ctx, "MES", "5m", time.Now().Unix()+1200)
	if err != nil || laterObs != observed || !laterDelayed || laterLag < 1800 {
		t.Fatalf("offline projection must not advance coveredUnix: obs=%d want=%d lag=%d delayed=%t err=%v", laterObs, observed, laterLag, laterDelayed, err)
	}
	offlineCheck := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Interval: "5m"}}
	series, err := market.LatestBars(ctx, "MES", "5m", 10)
	if err != nil {
		t.Fatal(err)
	}
	computeFeatures(&offlineCheck, series.Bars, 20, laterObs)
	if len(offlineCheck.Bars) != 1 || offlineCheck.FormingBar == nil || offlineCheck.FormingBar.OpenTime != bucket {
		t.Fatalf("partial cached bar promoted during outage: bars=%+v forming=%+v", offlineCheck.Bars, offlineCheck.FormingBar)
	}
	// R2 P1-2: Public HTF companion must also honor its own FeedObservation when main 5m advances past an unrefreshed 1h partial bar.
	var htfMode atomic.Int32
	htfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		iv := r.URL.Query().Get("interval")
		if iv == "60m" {
			if htfMode.Load() == 1 {
				http.Error(w, "1h upstream down", http.StatusServiceUnavailable)
				return
			}
			// 6 closed 1h bars + 1 partial 1h bar at h1Open observed 20m in (h1Open+1200)
			h1Open := int64(36000)
			ts := []int64{h1Open - 6*3600, h1Open - 5*3600, h1Open - 4*3600, h1Open - 3*3600, h1Open - 2*3600, h1Open - 3600, h1Open, h1Open + 1200}
			fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"regularMarketTime":%d},"timestamp":%s,"indicators":{"quote":[{"open":[10,10,10,10,10,10,99,99],"high":[12,12,12,12,12,12,99,99],"low":[9,9,9,9,9,9,99,99],"close":[11,11,11,11,11,11,99,99]}]}}]}}`, h1Open+1200, mustJSON(t, ts))
			return
		}
		if iv == "1d" {
			http.Error(w, "skip 1d", http.StatusServiceUnavailable)
			return
		}
		// 5m advances to 40200 (past h1Open+3600=39600!)
		var ts []int64
		var vals []int
		for i := 25; i >= 1; i-- {
			ts = append(ts, 40200-int64(i)*300)
			vals = append(vals, 11)
		}
		fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"regularMarketTime":40200},"timestamp":%s,"indicators":{"quote":[{"open":%s,"high":%s,"low":%s,"close":%s}]}}]}}`, mustJSON(t, ts), mustJSON(t, vals), mustJSON(t, vals), mustJSON(t, vals), mustJSON(t, vals))
	}))
	defer htfSrv.Close()
	m2, err := marketdata.New(f.ledger, t.TempDir(), marketdata.WithBaseURL(htfSrv.URL))
	if err != nil {
		t.Fatal(err)
	}
	defer m2.Close()
	e2, err := New(f.ledger, "", m2, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer e2.Close()
	// Warm 1h cache with partial bar at 36000 (covered only to 37200), then turn 1h upstream offline while 5m reaches 40200.
	fromTs, toTs := time.Unix(0, 0).UTC(), time.Unix(40000, 0).UTC()
	if _, err := m2.Fetch(ctx, c.KlineFetchRequest{Symbol: "MES", Interval: "1h", FromTime: &fromTs, ToTime: &toTs}); err != nil {
		t.Fatal(err)
	}
	htfMode.Store(1)
	snapHTF, err := e2.snapshot(ctx, c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", BarCount: 20, DataSource: c.AgentDataSourcePublic}, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(snapHTF.HTFContext) == 0 || snapHTF.HTFContext[0].LatestClosedOpenTime == nil || *snapHTF.HTFContext[0].LatestClosedOpenTime != 32400 || snapHTF.HTFContext[0].LatestClose.String() == "99" {
		t.Fatalf("unrefreshed partial 1h bar leaked into HTFContext: %+v", snapHTF.HTFContext)
	}
}

func TestHTFContextExcludesLaterCloses(t *testing.T) {
	f := newFixture(t, 0, func(w http.ResponseWriter, r *http.Request, req wireRequest) { t.Error("preview called model") })
	ctx := context.Background()
	const asOf = int64(1780322400)
	importBars := func(interval c.KlineInterval, step, lastOpen int64, count int) {
		t.Helper()
		var csv strings.Builder
		csv.WriteString("time,open,high,low,close\n")
		for i := count - 1; i >= 0; i-- {
			fmt.Fprintf(&csv, "%d,100,102,99,101\n", lastOpen-int64(i)*step)
		}
		// Both entries are cached but neither has closed by the main K1 close.
		fmt.Fprintf(&csv, "%d,900,901,899,900\n%d,900,901,899,900\n", lastOpen+step, lastOpen+2*step)
		if _, err := f.market.ImportCSV(ctx, c.KlineImportCSVRequest{Symbol: "MES", Interval: interval, CSV: csv.String()}); err != nil {
			t.Fatal(err)
		}
	}
	var mainCSV strings.Builder
	mainCSV.WriteString("time,open,high,low,close\n")
	for i := int64(20); i >= 1; i-- {
		fmt.Fprintf(&mainCSV, "%d,100,102,99,101\n", asOf-i*300)
	}
	if _, err := f.market.ImportCSV(ctx, c.KlineImportCSVRequest{Symbol: "MES", Interval: "5m", CSV: mainCSV.String()}); err != nil {
		t.Fatal(err)
	}
	importBars("1h", 3600, asOf-3600, 22)
	importBars("1d", 86400, asOf-86400, 24)
	p, err := f.e.Preview(ctx, c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", DataSource: c.AgentDataSourceLocal}, false)
	if err != nil || len(p.HTFContext) != 2 || f.provider.count() != 0 {
		t.Fatalf("preview %+v err=%v", p, err)
	}
	for i, want := range []struct {
		role     c.AgentHTFRole
		interval c.KlineInterval
		step     int64
		count    int
	}{
		{c.AgentHTFRoleTrend, "1h", 3600, 22}, {c.AgentHTFRoleBackground, "1d", 86400, 24},
	} {
		s := p.HTFContext[i]
		if s.Role != want.role || s.Interval != want.interval || s.Status != c.AgentHTFStatusReady || s.ClosedBarCount != want.count ||
			s.LatestClosedOpenTime == nil || *s.LatestClosedOpenTime != asOf-want.step || s.LatestClose.String() != "101" ||
			s.LatestEMA20.String() != "101" || s.LatestATR14.String() != "3" || s.EMARelation != "touching" || !strings.HasPrefix(s.RecentSequence, "K1:inside K2:inside") {
			t.Fatalf("companion %d %+v", i, s)
		}
	}
}

func TestCompactStagePrompts(t *testing.T) {
	d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Symbol: "MES", Interval: "5m", Stance: c.AgentStanceBalanced}}
	bars := linearBars(151, 999900)
	computeFeatures(&d, bars, 100, bars[len(bars)-1].OpenTime+300)
	msgs, err := stage1Messages(d, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	legacy := mustJSON(t, struct {
		Bars     c.List[c.AgentSnapshotBar]
		Geometry c.List[c.AgentBarGeometry]
		Features c.AgentWindowFeatures
	}{d.Bars, d.BarGeometry, d.WindowFeatures})
	if len(msgs[1].Content) >= 18000 || len(msgs[1].Content)*4 >= len(legacy) {
		t.Fatalf("stage1 compact=%d legacy=%d", len(msgs[1].Content), len(legacy))
	}
	t.Logf("stage1 input: %d bytes vs %d bytes", len(msgs[1].Content), len(legacy))
	var first struct {
		Rows    []string `json:"bar_rows_newest_first"`
		Columns string   `json:"bar_columns"`
	}
	if err := json.Unmarshal([]byte(msgs[1].Content), &first); err != nil {
		t.Fatal(err)
	}
	if first.Columns != barColumns || len(first.Rows) != 100 || !strings.HasPrefix(first.Rows[0], "K1|") || !strings.HasPrefix(first.Rows[99], "K100|") {
		t.Fatalf("invalid stage1 rows: %+v", first)
	}
	cells := strings.Split(first.Rows[0], "|")
	if len(cells) != 16 || cells[5] != "251" || cells[9] != "0.33" {
		t.Fatalf("unexpected normalized row %v", cells)
	}
	msgs, err = stage2Messages(d, "")
	if err != nil {
		t.Fatal(err)
	}
	var second struct {
		Rows []string `json:"recent_bar_rows"`
	}
	if err := json.Unmarshal([]byte(msgs[1].Content), &second); err != nil || len(second.Rows) != 30 || !strings.HasPrefix(second.Rows[29], "K30|") {
		t.Fatalf("stage2 rows=%v err=%v", second.Rows, err)
	}
}

func TestNormalizedBarsAndRRCanShift(t *testing.T) {
	raw := strings.TrimSuffix(validDiagnosis, "}") + `,"transition_risk":"seq 3","risk_warning":"near seq 5","bar_by_bar_summary":[{"bar":"100"},{"bar":"#12"},{"bar":"seq 44","reason":"seq 10"},{"bar":"k5"},{"bar_from":44,"bar_to":34}]}`
	raw = strings.Replace(raw, `"bar_range":"K1-K3","bar_from":1,"bar_to":3`, `"bar_range":"100-1"`, 1)
	s, err := validateStage1(raw)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"K100", "K12", "K44", "K5", "K44-K34"} {
		if s.BarByBarSummary[i].Bar != want {
			t.Fatalf("bar %d = %+v, want %s", i, s.BarByBarSummary[i], want)
		}
	}
	if s.TransitionRisk != "K3" || s.RiskWarning != "near K5" || s.BarByBarSummary[2].Reason != "K10" {
		t.Fatal("unstructured references were not normalized")
	}
	node := s.GateTrace[0]
	if node.BarRange != "K100-K1" || *node.BarFrom != 100 || *node.BarTo != 1 {
		t.Fatalf("trace range %+v", node)
	}
	shifted, err := shiftKlineRefs(mustJSON(t, s), 3)
	if err != nil || !strings.Contains(string(shifted), `"bar_range":"K103-K4"`) || !strings.Contains(string(shifted), `"bar":"K47-K37"`) {
		t.Fatalf("shifted=%s err=%v", shifted, err)
	}
	plan := strings.Replace(validPlan, `"stop_loss_price":"98"`, `"stop_loss_price":"97"`, 1)
	plan = strings.Replace(plan, `"estimated_win_rate":60`, `"estimated_win_rate":60,"entry_basis_bar":"#5","entry_rule":"after seq 1"`, 1)
	plan = strings.TrimSuffix(plan, "}") + `,"decision_trace":[{"bar_range":"#5-#1","reason":"seq 5"},{"bar_from":4,"bar_to":4}]}`
	s2, err := validateStage2(plan)
	if err != nil {
		t.Fatal(err)
	}
	if s2.Decision.RiskRewardRatio.String() != "1.33" || s2.Decision.PlannedRR2.String() != "2" || s2.Decision.EntryBasisBar != "K5" || s2.Decision.EntryRule != "after K1" || s2.DecisionTrace[0].BarRange != "K5-K1" || s2.DecisionTrace[1].BarRange != "K4" {
		t.Fatalf("plan normalization %+v", s2)
	}
}

func TestWorkbookScopedBaseAndForcedIncremental(t *testing.T) {
	f := newFixture(t, 0, func(w http.ResponseWriter, r *http.Request, req wireRequest) { t.Error("unexpected model request") })
	ctx := context.Background()
	a, b := "a", "b"
	start := time.Now().UTC().Add(-time.Hour)
	for i, wb := range []*string{nil, &a, &b} {
		d := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{ID: fmt.Sprint(i), Symbol: "MES", Interval: "5m", State: c.AgentRunStateDone, CreatedAt: start.Add(time.Duration(i) * time.Minute)}, MountedContext: c.AgentMountedContext{WorkbookID: wb}}
		if i == 2 {
			d.WorkbookID = wb
		}
		if err := f.e.saveLocked(&runJob{detail: d}); err != nil {
			t.Fatal(err)
		}
	}
	for i, wb := range []*string{nil, &a, &b} {
		d, err := f.e.previous(ctx, "MES", "5m", wb)
		if err != nil || d == nil || d.ID != fmt.Sprint(i) {
			t.Fatalf("workbook %v got=%+v err=%v", wb, d, err)
		}
	}
	base := c.AgentRunDetail{AgentRunSummary: c.AgentRunSummary{Symbol: "MES", Interval: "5m", State: c.AgentRunStateDone}, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(2200, "100", "103", "98", "101")}}}
	current := c.AgentRunDetail{AgentRunSummary: base.AgentRunSummary}
	computeFeatures(&current, linearBars(40, 1000), 40, 14000)
	current.Bars[4].Close = price("101")
	if n, _ := incrementalBase(current, &base, true); n != 35 {
		t.Fatalf("forced n=%d, want 35", n)
	}
	if n, _ := incrementalBase(current, &base, false); n != 0 {
		t.Fatalf("automatic analysis used %d new bars", n)
	}
	base.Bars[0].Close = price("100")
	if n, _ := incrementalBase(current, &base, true); n != 0 {
		t.Fatal("accepted revised anchor close")
	}
}

func TestForceStage2KeepsSnapshotAndRestartsSSE(t *testing.T) {
	var stage1Calls, stage2Calls atomic.Int32
	f := newFixture(t, 75, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			stage1Calls.Add(1)
			raw := strings.Replace(validDiagnosis, `"gate_result":"proceed"`, `"gate_result":"wait","risk_warning":"警惕区间扩张","transition_risk":"方向未明","resistance_levels":["185"],"support_levels":["147"]`, 1)
			streamJSON(w, raw)
			return
		}
		stage2Calls.Add(1)
		for _, want := range []string{"原始手册", "风险核验", `"gate_result":"wait"`, "case-match"} {
			if !strings.Contains(req.Messages[1].Content, want) {
				t.Errorf("force stage2 missing %q", want)
			}
		}
		streamJSON(w, validPlan)
	})
	p := c.TradingPlaybook{Enabled: true, Name: "原始手册", CoreLogic: "等待客观收盘证据"}
	execTest(t, f.ledger, "INSERT INTO app_settings(key,value_json) VALUES('trading_playbook',?)", string(mustJSON(t, p)))
	execTest(t, f.ledger, "INSERT INTO workbooks(id,name,kind) VALUES('book','test','LIVE')")
	execTest(t, f.ledger, "INSERT OR IGNORE INTO instruments(symbol,name,asset_class,root_symbol,multiplier,tick_size,default_fee_per_unit) VALUES('MES','test','FUTURES','MES','5','0.25','0')")
	for i := 0; i < 9; i++ {
		id, cycle, realized := fmt.Sprintf("case-%02d", i), "Tight Channel", "1"
		if i == 0 {
			id, cycle = "case-match", "Trading Range"
		} else if i == 1 {
			realized = "-1"
		}
		execTest(t, f.ledger, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,multiplier_snapshot,market_cycle,realized_r,net_pnl) VALUES(?,'book','MES','2026-01-01','2026-01-01T12:00:00Z','2026-01-01T13:00:00Z',4,'LONG','5',?,?,'0')`, id, cycle, realized)
	}
	symbol, workbook := "MES", "book"
	if _, err := memory.CreateEntry(context.Background(), f.ledger, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "MES 风险核验", ContentMD: "MES trading_range 风险核验", Symbol: &symbol}); err != nil {
		t.Fatal(err)
	}
	var initial c.AgentRunDetail
	raw := f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: symbol, Interval: "5m", WorkbookID: &workbook}, 201)
	if err := json.Unmarshal(raw, &initial); err != nil {
		t.Fatal(err)
	}
	wait := f.finish(t, initial.ID)
	requireDone(t, wait)
	plan := wait.Stage2.Decision
	cases := wait.MountedContext.ExperienceCases
	if !wait.GateShortCircuited || stage2Calls.Load() != 0 || len(wait.MountedContext.KnowledgeSnippets) != 1 || len(cases) != 5 || cases[0].TradeID != "case-match" || cases[4].CaseType != "FAILURE" {
		t.Fatalf("incorrect wait evidence: %+v", wait.MountedContext)
	}
	if plan.DiagnosisConfidence != 70 || !strings.Contains(plan.Reasoning, wait.Stage1.ContextSummary) || !reflect.DeepEqual(plan.KeyFactors, wait.Stage1.KeySignals) || !strings.Contains(plan.RiskAssessment, "方向未明") || len(plan.WatchPoints) != 2 || !strings.Contains(plan.WatchPoints[1], "147") {
		t.Fatalf("wait plan %+v", plan)
	}
	// Probe admission while a follow-up owns the run, before its model call starts.
	var conflictErr requestError
	stopChat := errors.New("stop chat before requesting model")
	_, err := f.e.ChatStream(context.Background(), wait.ID, c.AgentChatRequest{Message: "复查原分析"}, func() error {
		_, err := f.e.ForceStage2(context.Background(), wait.ID)
		if !errors.As(err, &conflictErr) || conflictErr.status != 409 {
			t.Errorf("force while chatting returned %v", err)
		}
		return stopChat
	}, nil)
	if !errors.Is(err, stopChat) {
		t.Fatalf("chat admission returned %v", err)
	}
	execTest(t, f.ledger, "DELETE FROM app_settings WHERE key='trading_playbook'")
	calls := f.provider.count()
	var rerun c.AgentRunDetail
	raw = f.request(t, "POST", "/runs/"+wait.ID+"/stage2", nil, 200)
	if err := json.Unmarshal(raw, &rerun); err != nil {
		t.Fatal(err)
	}
	if rerun.State != c.AgentRunStateRouting || rerun.RunGeneration != 2 || rerun.Stage2StartSeq < 2 || rerun.GateShortCircuited || rerun.Stage2 != nil || rerun.OrderType != nil || rerun.Stage2Content != "" {
		t.Fatalf("rerun admission state %+v", rerun.AgentRunSummary)
	}
	f.request(t, "POST", "/runs/"+wait.ID+"/stage2", nil, 409)
	stream := string(f.request(t, "GET", "/runs/"+wait.ID+"/stream", nil, 200))
	if strings.Count(stream, `"kind":"DONE"`) != 1 || !strings.Contains(stream, `"kind":"STAGE2_DONE"`) || strings.Contains(stream, `"kind":"SHORT_CIRCUIT"`) {
		t.Fatalf("replayed stale terminal event: %s", stream)
	}
	done := f.finish(t, wait.ID)
	requireDone(t, done)
	if stage1Calls.Load() != 1 || stage2Calls.Load() != 1 || f.provider.count() != calls || !reflect.DeepEqual(wait.Bars, done.Bars) || !reflect.DeepEqual(wait.Stage1, done.Stage1) || !reflect.DeepEqual(wait.MountedContext, done.MountedContext) || done.Stage2.Decision.OrderType != c.AgentOrderTypeLimit {
		t.Fatal("force stage2 changed lineage or failed to run")
	}
}

func TestForceStage2PreservesEmptyMountedEvidence(t *testing.T) {
	f := newFixture(t, 75, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
			return
		}
		streamJSON(w, validPlan)
	})
	var initRun c.AgentRunDetail
	if err := json.Unmarshal(f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m"}, 201), &initRun); err != nil {
		t.Fatal(err)
	}
	wait := f.finish(t, initRun.ID)
	if !wait.MountedContext.EvidenceMounted || len(wait.MountedContext.KnowledgeSnippets) != 0 || len(wait.MountedContext.ExperienceCases) != 0 {
		t.Fatalf("expected frozen empty evidence, got %+v", wait.MountedContext)
	}
	mes := "MES"
	if _, err := memory.CreateEntry(context.Background(), f.ledger, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, Title: "MES 后补笔记", ContentMD: "MES trading_range 后补笔记", Symbol: &mes}); err != nil {
		t.Fatal(err)
	}
	f.request(t, "POST", "/runs/"+wait.ID+"/stage2", nil, 200)
	done := f.finish(t, wait.ID)
	requireDone(t, done)
	if len(done.MountedContext.KnowledgeSnippets) != 0 || len(done.MountedContext.ExperienceCases) != 0 {
		t.Fatalf("ForceStage2 leaked post-hoc evidence into frozen empty context: %+v", done.MountedContext)
	}
}

func TestBypassGateAndExtremeStance(t *testing.T) {
	var diagnosis atomic.Value
	diagnosis.Store(strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
	f := newFixture(t, 75, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门") {
			streamJSON(w, diagnosis.Load().(string))
			return
		}
		streamJSON(w, validPlan)
	})
	for _, tc := range []struct {
		name          string
		stance        c.AgentStance
		state         string
		bypass, short bool
	}{
		{"explicit bypass with unknown structure", c.AgentStanceBalanced, "unknown", true, false},
		{"extreme with known structure", c.AgentStanceExtreme, "trading_range", false, false},
		{"extreme with unknown structure", c.AgentStanceExtreme, "unknown", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			diagnosis.Store(strings.NewReplacer(`"proceed"`, `"wait"`, "trading_range", tc.state).Replace(validDiagnosis))
			in := c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", Stance: tc.stance, BypassGate: tc.bypass}
			d, err := f.e.Create(context.Background(), in)
			if err != nil {
				t.Fatal(err)
			}
			d = f.finish(t, d.ID)
			requireDone(t, d)
			if d.BypassGate != tc.bypass || d.GateShortCircuited != tc.short || d.Stage2.GateShortCircuited != tc.short {
				t.Fatalf("incorrect routing %+v", d.AgentRunSummary)
			}
		})
	}
}

func TestChatRefreshIncludesNewBarsAndLevelTouches(t *testing.T) {
	var mu sync.Mutex
	var prompt string
	f := newFixture(t, 75, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		switch {
		case req.ResponseFormat == nil:
			mu.Lock()
			prompt = req.Messages[1].Content
			mu.Unlock()
			streamJSON(w, "刷新后到达观察价位。")
		case strings.Contains(req.Messages[0].Content, "阶段一：前置环境闸门"):
			streamJSON(w, validDiagnosis)
		default:
			streamJSON(w, validPlan)
		}
	})
	bars := linearBars(75, time.Now().Unix()-75*300-700)
	f.provider.set(bars, nil)
	d := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, d)
	anchor := d.Bars[len(d.Bars)-1].OpenTime
	bars = append(bars, bar(anchor+300, "103", "104", "99", "102"), bar(anchor+600, "101", "102", "97", "99"), bar(time.Now().Unix()-10, "173", "200", "170", "175"))
	f.provider.set(bars, nil)
	raw := f.request(t, "POST", "/runs/"+d.ID+"/chat", c.AgentChatRequest{Message: "刷新后有哪些变化？", RefreshSnapshot: boolPtr(true)}, 200)
	var turn c.AgentFollowupTurn
	if err := json.Unmarshal(raw, &turn); err != nil || !turn.RefreshedSnapshot || turn.NewClosedBars != 2 {
		t.Fatalf("turn=%+v err=%v", turn, err)
	}
	mu.Lock()
	defer mu.Unlock()
	var payload struct {
		chatAnchor
		Symbol     string              `json:"symbol"`
		HTFContext []c.AgentHTFSummary `json:"htf_context"`
	}
	if err := json.Unmarshal([]byte(prompt), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Symbol != "MES" || len(payload.HTFContext) != 2 || payload.OriginalK1OpenTime != anchor || len(payload.Rows) != 25 || payload.Features.LatestEMA20 == nil || payload.Stage1 == nil || payload.Stage2 == nil {
		t.Fatalf("chat panorama missing fields: %s", prompt)
	}
	delta := payload.RefreshDelta
	if delta == nil || delta.NewClosedBars != 2 || len(delta.NewBarRows) != 2 || delta.FormingBar == nil || delta.FormingBar.Closed ||
		!strings.HasPrefix(delta.NewBarRows[0], "R+1|") || !strings.HasPrefix(delta.NewBarRows[1], "R+2|") {
		t.Fatalf("refresh delta %+v", delta)
	}
	for _, level := range delta.Levels {
		switch level.Kind {
		case "entry", "take_profit":
			if !level.Touched || *level.FirstTouchBarTime != anchor+300 {
				t.Fatalf("first touch %+v", level)
			}
		case "stop_loss":
			if !level.Touched || *level.FirstTouchBarTime != anchor+600 {
				t.Fatalf("stop touch %+v", level)
			}
		}
	}
	if len(delta.Levels) < 4 {
		t.Fatalf("support/resistance absent %+v", delta.Levels)
	}
}

func TestWaitOverlayChecksFormingBar(t *testing.T) {
	plan, err := validateStage2(validPlan)
	if err != nil {
		t.Fatal(err)
	}
	base := &c.AgentRunDetail{Stage2: plan, Bars: c.List[c.AgentSnapshotBar]{{KlineBar: bar(1000, "101", "103", "99", "102")}}}
	d := *base
	d.FormingBar = &c.AgentSnapshotBar{KlineBar: bar(1300, "102", "103", "99", "101")}
	if !waitDecision(d, base).Decision.OverlayCarried {
		t.Fatal("forming bar left plan intact")
	}
	d.FormingBar.High = price("104")
	if waitDecision(d, base).Decision.OverlayCarried {
		t.Fatal("forming bar reached target but old plan carried")
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	b, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
