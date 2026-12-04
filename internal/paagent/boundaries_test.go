package paagent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/marketdata"
)

func TestHTTPInvalidSymbolIsBadRequest(t *testing.T) {
	var calls atomic.Int32
	f := newFixture(t, 60, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		calls.Add(1)
		streamJSON(w, validDiagnosis)
	})
	for _, symbol := range []string{"", " ", "MES/../", "MES\\x", "MES\nX", "MES\x00", "MES\tX", strings.Repeat("X", 65)} {
		raw := f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: symbol, Interval: "5m", DataSource: c.AgentDataSourceLocal}, 400)
		var errResponse c.ErrorResponse
		if err := json.Unmarshal(raw, &errResponse); err != nil {
			t.Fatal(err)
		}
		if errResponse.Error.Code != c.CodeInvalidRequest {
			t.Fatalf("invalid symbol error %s", raw)
		}
		f.request(t, "GET", "/context-preview?interval=5m&symbol="+url.QueryEscape(symbol), nil, 400)
	}
	if calls.Load() != 0 || f.provider.count() != 0 {
		t.Fatal("invalid symbols reached provider")
	}
	// Even internal callers that bypass normalization receive a typed request error from marketdata.
	_, err := f.e.snapshot(context.Background(), c.AgentCreateRunRequest{Symbol: "MES/", Interval: "5m", BarCount: 20, DataSource: c.AgentDataSourceLocal}, false)
	re, ok := err.(requestError)
	if !ok || re.status != 400 {
		t.Fatalf("marketdata invalid input not translated: %T %v", err, err)
	}
}
func TestInsideSequenceCountsOnlyInsideBars(t *testing.T) {
	bars := []c.KlineBar{bar(1000, "5", "10", "0", "6"), bar(1300, "5", "9", "1", "6"), bar(1600, "5", "8", "2", "6"), bar(1900, "5", "7", "3", "6"), bar(2200, "5", "6.5", "4", "6"), bar(2500, "4", "12", "1", "11")}
	var d c.AgentRunDetail
	d.Interval = "5m"
	computeFeatures(&d, bars, 20, 10000)
	for i, want := range []string{"none", "none", "ii", "iii", "iii", "none"} {
		if d.BarGeometry[i].InsideSeq != want {
			t.Fatalf("bar %d inside seq=%s want=%s", i, d.BarGeometry[i].InsideSeq, want)
		}
	}
}

type providerFunc func(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, error)

func (f providerFunc) Fetch(ctx context.Context, s string, i c.KlineInterval, from, to time.Time) ([]c.KlineBar, error) {
	return f(ctx, s, i, from, to)
}
func TestPublicSnapshotClassifiesAfterFetchBoundary(t *testing.T) {
	f := newFixture(t, 0, func(w http.ResponseWriter, r *http.Request, req wireRequest) { t.Error("preview called model") })
	var target int64
	provider := providerFunc(func(ctx context.Context, s string, i c.KlineInterval, from, to time.Time) ([]c.KlineBar, error) {
		if i != "5m" {
			return nil, nil
		}
		target = to.Unix() + 1
		bars := linearBars(20, target-20*300)
		timer := time.NewTimer(time.Until(time.Unix(target, 0)) + 10*time.Millisecond)
		defer timer.Stop()
		select {
		case <-timer.C:
			return bars, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})
	market, err := marketdata.New(f.ledger, "", marketdata.WithProvider(provider))
	if err != nil {
		t.Fatal(err)
	}
	defer market.Close()
	engine, err := New(f.ledger, "", market, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer engine.Close()
	p, err := engine.Preview(context.Background(), c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", DataSource: c.AgentDataSourcePublic, BarCount: 20}, true)
	if err != nil {
		t.Fatal(err)
	}
	if p.ClosedBarCount != 20 || p.FormingBarOpenTime != nil || p.LatestClosedOpenTime == nil || *p.LatestClosedOpenTime != target-300 {
		t.Fatalf("classified using pre-fetch time: %+v", p)
	}
}
func TestSnapshotSupports500BarsAndPublicEmptyCacheFailure(t *testing.T) {
	f := newFixture(t, 570, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
	})
	p, err := f.e.Preview(context.Background(), c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", BarCount: 500}, true)
	if err != nil {
		t.Fatal(err)
	}
	if p.ClosedBarCount != 500 {
		t.Fatalf("500 bar request truncated: %d", p.ClosedBarCount)
	}
	count := f.provider.count()
	p, err = f.e.Preview(context.Background(), c.AgentCreateRunRequest{Symbol: "MES", Interval: "5m", BarCount: 500, DataSource: c.AgentDataSourceLocal}, true)
	if err != nil {
		t.Fatal(err)
	}
	if p.ClosedBarCount != 500 || f.provider.count() != count {
		t.Fatal("local preview fetched external data")
	}
	f.provider.set(nil, fmt.Errorf("test unavailable"))
	f.request(t, "POST", "/runs", c.AgentCreateRunRequest{Symbol: "NQ", Interval: "5m", DataSource: c.AgentDataSourcePublic}, 400)
}
func TestDeleteCancelsRunningAnalysisAndChat(t *testing.T) {
	for _, chat := range []bool{false, true} {
		t.Run(fmt.Sprint("chat=", chat), func(t *testing.T) {
			started := make(chan struct{})
			exited := make(chan struct{})
			f := newFixture(t, 60, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
				if chat && req.ResponseFormat != nil {
					streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				sendChunk(w, "reasoning_content", "正在等待更多证据。")
				close(started)
				<-r.Context().Done()
				close(exited)
			})
			d := f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull)
			var chatFinished chan error
			if chat {
				requireDone(t, f.finish(t, d.ID))
				chatFinished = make(chan error, 1)
				go func() {
					_, err := f.e.Chat(context.Background(), d.ID, c.AgentChatRequest{Message: "请补充风险"})
					chatFinished <- err
				}()
			}
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("upstream did not start")
			}
			if !f.e.HasActiveJobs() {
				t.Fatal("active work invisible")
			}
			f.request(t, "DELETE", "/runs/"+d.ID, nil, 204)
			select {
			case <-exited:
			case <-time.After(5 * time.Second):
				t.Fatal("delete leaked upstream")
			}
			if chat {
				select {
				case err := <-chatFinished:
					if err == nil {
						t.Fatal("chat did not cancel")
					}
				case <-time.After(5 * time.Second):
					t.Fatal("chat did not exit")
				}
			}
			f.request(t, "GET", "/runs/"+d.ID, nil, 404)
			var count int
			if err := f.e.store.QueryRow("SELECT count(*) FROM pa_agent_runs").Scan(&count); err != nil || count != 0 {
				t.Fatal("delete resurrected run")
			}
		})
	}
}
func TestConcurrentFollowupAdmissionAndClose(t *testing.T) {
	started := make(chan struct{})
	exited := make(chan struct{})
	f := newFixture(t, 60, func(w http.ResponseWriter, r *http.Request, req wireRequest) {
		if req.ResponseFormat != nil {
			streamJSON(w, strings.Replace(validDiagnosis, `"proceed"`, `"wait"`, 1))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunk(w, "content", "风险需核实。")
		close(started)
		<-r.Context().Done()
		close(exited)
	})
	d := f.finish(t, f.create(t, c.AgentDataSourcePublic, c.AgentSubmitModeFull).ID)
	requireDone(t, d)
	chatDone := make(chan error, 1)
	go func() {
		_, err := f.e.Chat(context.Background(), d.ID, c.AgentChatRequest{Message: "风险"})
		chatDone <- err
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("chat not started")
	}
	if _, err := f.e.Chat(context.Background(), d.ID, c.AgentChatRequest{Message: "第二个并发问题"}); err == nil {
		t.Fatal("concurrent followup admitted")
	}
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 10; j++ {
				if _, err := f.e.Get(context.Background(), d.ID); err != nil {
					t.Error(err)
				}
			}
		}()
	}
	wg.Wait()
	if err := f.e.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-chatDone:
		if err == nil {
			t.Fatal("Close did not cancel chat")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close left chat alive")
	}
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		t.Fatal("upstream alive after Close")
	}
}
