package ai

import (
	"context"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

// Permanent version of the independent review's real SSE/restart race reproducer.
func TestStaggeredStreamLifecycle(t *testing.T) {
	s := isolatedAI(t)
	id := "job_stream_lifecycle"
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01", JobID: &id}
	job, result, _ := s.jobs.start(in, c.DiagnoseSectionOverviewConclusion)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			for n := 0; n < 40; n++ {
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
				req := httptest.NewRequest("GET", "/api/v1/ai/diagnose-day/stream?workbook_id=wb_default_live&trading_day=2026-06-01", nil).WithContext(ctx)
				s.streamDiagnosisDay(httptest.NewRecorder(), req)
				cancel()
			}
		}()
	}
	close(start)
	for i := 0; i < 1000; i++ {
		s.jobs.publish(job, c.DiagnoseSectionOverviewConclusion, c.AIStreamKindTool, "working")
		s.jobs.finish(job, result, c.DiagnoseDayResponse{}, nil)
		job, result, _ = s.jobs.start(in, c.DiagnoseSectionKeyTrades)
		runtime.Gosched()
	}
	s.jobs.finish(job, result, c.DiagnoseDayResponse{}, nil)
	wg.Wait()
}

type pausedSSEWriter struct {
	*httptest.ResponseRecorder
	once    sync.Once
	opened  chan struct{}
	release chan struct{}
}

func (w *pausedSSEWriter) Flush() {
	w.once.Do(func() {
		close(w.opened)
		<-w.release
	})
	w.ResponseRecorder.Flush()
}

func TestOldSSEAndObserverStayOnTheirGeneration(t *testing.T) {
	s := isolatedAI(t)
	id := "job_generation_boundary"
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01", JobID: &id}
	old, result, _ := s.jobs.start(in, c.DiagnoseSectionOverviewConclusion)
	oldCtx, oldDone := old.ctx, old.done
	observer, flush := s.diagnosisObserver(old, c.DiagnoseSectionOverviewConclusion)
	s.jobs.publish(old, c.DiagnoseSectionOverviewConclusion, c.AIStreamKindTool, "old-generation")
	writer := &pausedSSEWriter{ResponseRecorder: httptest.NewRecorder(), opened: make(chan struct{}), release: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	streamDone := make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(writer.release) }) }
	defer func() {
		release()
		cancel()
		<-streamDone
	}()
	go func() {
		defer close(streamDone)
		req := httptest.NewRequest("GET", "/api/v1/ai/diagnose-day/stream?workbook_id=wb_default_live&trading_day=2026-06-01", nil).WithContext(ctx)
		s.streamDiagnosisDay(writer, req)
	}()
	awaitDone(t, writer.opened) // subscribe has atomically captured the old generation.
	s.jobs.finish(old, result, c.DiagnoseDayResponse{}, nil)
	next, nextResult, _ := s.jobs.start(in, c.DiagnoseSectionKeyTrades)
	defer s.jobs.stop(next, context.Canceled)
	if next == old || old.ctx != oldCtx || old.done != oldDone || next.ctx == oldCtx || next.done == oldDone {
		t.Fatal("restart reused an execution generation")
	}
	observer(c.AIStreamKindContent, "stale-observer")
	flush()
	s.jobs.publish(old, c.DiagnoseSectionOverviewConclusion, c.AIStreamKindTool, "stale-publisher")
	s.jobs.publish(next, c.DiagnoseSectionKeyTrades, c.AIStreamKindTool, "new-generation")
	s.jobs.stopIfCtx(old, oldCtx)
	s.jobs.finish(old, result, c.DiagnoseDayResponse{RunID: "stale-result"}, context.Canceled)
	if s.jobs.stop(old, context.Canceled) || next.ctx.Err() != nil || nextResult.status.State != c.DiagnosisJobPending || result.status.State != c.DiagnosisJobDone {
		t.Fatal("old finish/stop/timeout callback changed generation state")
	}
	sub := s.jobs.subscribe(in.WorkbookID, in.TradingDay)
	if sub == nil {
		t.Fatal("new generation lost its subscription")
	}
	defer s.jobs.unsubscribe(sub)
	release()
	awaitDone(t, streamDone) // Must finish while the new generation remains active.
	text := writer.Body.String()
	if !strings.Contains(text, "old-generation") || !strings.Contains(text, "event: done") || strings.Contains(text, "new-generation") || strings.Contains(text, "stale-") {
		t.Fatal("old SSE crossed its generation boundary or lost its terminal event")
	}
	if sub.job != next || sub.ctx != next.ctx || sub.done != next.done || len(sub.replay) != 1 || sub.replay[0].Delta != "new-generation" || sub.replay[0].Seq <= 1 {
		t.Fatal("new stream snapshot mixed generation state or reset its logical sequence")
	}
	if _, exists := old.sections[c.DiagnoseSectionKeyTrades]; exists {
		t.Fatal("old generation's result map changed during restart")
	}
	// The old handler has now unsubscribed; the new subscription must still work.
	s.jobs.publish(next, c.DiagnoseSectionKeyTrades, c.AIStreamKindTool, "after-old-unsubscribe")
	select {
	case event := <-sub.events:
		if event.Delta != "after-old-unsubscribe" {
			t.Fatal("new subscriber received an old-generation event")
		}
	default:
		t.Fatal("old unsubscribe detached the new generation's subscriber")
	}
}

// Extends the review's connection-pool wait reproducer to the actual SQLite
// writer wait and chapter merge. All state lives in isolatedAI's temporary DB.
func TestPrivacyLatchWhilePersistenceWaits(t *testing.T) {
	for _, waitFor := range []string{"connection", "writer"} {
		t.Run(waitFor, func(t *testing.T) {
			s := isolatedAI(t)
			in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
			evidence := []byte(`{"net_pnl":"903.75"}`)
			for _, zen := range []bool{false, true} {
				previous := c.DiagnoseDayResponse{ExecutiveSummary: "public predecessor $903.75", ZenRedacted: zen}
				if zen {
					previous.ExecutiveSummary = "private predecessor"
				}
				if err := s.saveDayRun(context.Background(), in, c.DiagnoseSectionAll, "fixture", evidence, &previous); err != nil {
					t.Fatal(err)
				}
			}
			s.database.SetMaxOpenConns(1)
			if waitFor == "writer" {
				s.database.SetMaxOpenConns(2)
			}
			held, err := s.database.Conn(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			var releaseOnce sync.Once
			release := func() {
				releaseOnce.Do(func() {
					if waitFor == "writer" {
						if _, err := held.ExecContext(context.Background(), "ROLLBACK"); err != nil {
							t.Error(err)
						}
					}
					if err := held.Close(); err != nil {
						t.Error(err)
					}
				})
			}
			defer release()
			if waitFor == "writer" {
				if _, err := held.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(withTaskPrivacy(context.Background()), 5*time.Second)
			defer cancel()
			before := s.database.Stats().WaitCount
			out := c.DiagnoseDayResponse{ExecutionNotes: c.List[c.ExecutionNote]{{Category: "process", Comment: "Recorded $903.75"}}}
			result := make(chan error, 1)
			go func() {
				result <- s.saveDayRun(ctx, in, c.DiagnoseSectionExecutionDiscipline, "fixture", evidence, &out)
			}()
			deadline := time.Now().Add(time.Second)
			waiting := func() bool {
				stats := s.database.Stats()
				if waitFor == "writer" {
					return stats.InUse == 2
				}
				return stats.WaitCount > before
			}
			for !waiting() && time.Now().Before(deadline) {
				runtime.Gosched()
			}
			if !waiting() {
				t.Fatal("save did not reach the database wait")
			}
			upgraded := make(chan struct{})
			go func() { retainTaskZen(ctx, true); close(upgraded) }()
			select {
			case <-upgraded:
			case <-time.After(time.Second):
				release()
				t.Fatal("save held privacy while waiting for the database: reversed lock order")
			}
			release()
			if err := <-result; err != nil {
				t.Fatal(err)
			}
			var zen bool
			var raw string
			if err := s.database.QueryRow("SELECT zen_redacted,output_json FROM ai_runs WHERE id=?", out.RunID).Scan(&zen, &raw); err != nil {
				t.Fatal(err)
			}
			if !zen || !out.ZenRedacted || strings.Contains(raw, "903.75") || out.ExecutiveSummary != "private predecessor" {
				t.Fatal("privacy snapshot, merged chapter and persisted output disagreed")
			}
		})
	}
}

func TestPrivacyCommitBoundaryAndRollbackRelease(t *testing.T) {
	s := isolatedAI(t)
	ctx := withTaskPrivacy(context.Background())
	entered, release, committed := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	go func() {
		defer close(committed)
		if err := withTaskPrivacyCommit(ctx, false, func(zen bool) error {
			if zen {
				t.Error("unexpected initial privacy snapshot")
			}
			close(entered)
			<-release
			return nil
		}); err != nil {
			t.Error(err)
		}
	}()
	awaitDone(t, entered)
	state := ctx.Value(taskPrivacyKey{}).(*taskPrivacy)
	if state.mu.TryLock() {
		state.mu.Unlock()
		t.Fatal("commit snapshot does not hold the privacy mutex")
	}
	started, upgraded := make(chan struct{}), make(chan struct{})
	go func() { close(started); retainTaskZen(ctx, true); close(upgraded) }()
	awaitDone(t, started)
	select {
	case <-upgraded:
		t.Fatal("privacy upgrade crossed the active commit boundary")
	default:
	}
	unblock()
	awaitDone(t, committed)
	awaitDone(t, upgraded)
	if !retainTaskZen(ctx, false) {
		t.Fatal("upgrade was not visible after the commit boundary")
	}
	// Force an error after both the SQLite writer and privacy mutex are held.
	out := c.DiagnoseDayResponse{ExecutiveSummary: "Unsupported 87R"}
	in := c.DiagnoseDayRequest{WorkbookID: "wb_default_live", TradingDay: "2026-06-01"}
	if err := s.saveDayRun(ctx, in, c.DiagnoseSectionAll, "fixture", []byte(`{}`), &out); err == nil {
		t.Fatal("invalid R was accepted during private persistence")
	}
	if !state.mu.TryLock() {
		t.Fatal("rollback retained the privacy mutex")
	}
	state.mu.Unlock()
	var count int
	if err := s.database.QueryRow("SELECT count(*) FROM ai_runs").Scan(&count); err != nil || count != 0 {
		t.Fatal("failed private save was committed or retained the database writer")
	}
}
