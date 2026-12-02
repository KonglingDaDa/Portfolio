package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	c "portfolio/internal/contracts"
)

const (
	diagnosisReplayEvents = 160
	diagnosisReplayBytes  = 24 << 10
	diagnosisStreamChunk  = 2048
)

// publish never writes to a client. A stalled subscriber loses its oldest
// queued event, independently of other subscribers and the inference request.
func (r *jobRegistry) publish(job *diagnosisJob, section c.DiagnoseSection, kind c.AIStreamKind, delta string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !job.metadata.Active {
		return
	}
	for delta != "" {
		n := min(len(delta), diagnosisStreamChunk)
		for n < len(delta) && !utf8.RuneStart(delta[n]) {
			n--
		}
		if n == 0 { // Invalid provider UTF-8 must not prevent forward progress.
			n = 1
		}
		job.seq++
		event := c.AIStreamEvent{Seq: job.seq, Section: section, Kind: kind, Delta: strings.Clone(delta[:n]), OccurredAt: time.Now().UTC()}
		delta = delta[n:]
		raw, _ := json.Marshal(event)
		for len(job.replay) > 0 && (len(job.replay) >= diagnosisReplayEvents || job.replayBytes+len(raw) > diagnosisReplayBytes) {
			old, _ := json.Marshal(job.replay[0])
			job.replayBytes -= len(old)
			copy(job.replay, job.replay[1:])
			job.replay[len(job.replay)-1] = c.AIStreamEvent{}
			job.replay = job.replay[:len(job.replay)-1]
		}
		job.replay = append(job.replay, event)
		job.replayBytes += len(raw)
		for ch := range job.subscribers {
			select {
			case ch <- event:
			default:
				select {
				case <-ch:
				default:
				}
				select {
				case ch <- event:
				default:
				}
			}
		}
	}
}

func (r *jobRegistry) closeStreamLocked(job *diagnosisJob) {
	job.metadata.Active = false
	clear(job.replay)
	job.replay = nil
	job.replayBytes = 0
	close(job.done)
}

// A subscription captures one generation and all of its stream boundaries
// under the registry lock. It never follows a later generation of the JobID.
type diagnosisSubscription struct {
	job    *diagnosisJob
	ctx    context.Context
	done   <-chan struct{}
	replay []c.AIStreamEvent
	events chan c.AIStreamEvent
}

// Snapshot and registration are atomic: a publication belongs either to the
// replay or to the live channel, never neither (or both).
func (r *jobRegistry) subscribe(workbook, day string) *diagnosisSubscription {
	r.mu.Lock()
	defer r.mu.Unlock()
	job := r.jobs[jobKey(workbook, day)]
	if job == nil || !job.metadata.Active {
		return nil
	}
	ch := make(chan c.AIStreamEvent, 64)
	job.subscribers[ch] = struct{}{}
	return &diagnosisSubscription{
		job: job, ctx: job.ctx, done: job.done,
		replay: append([]c.AIStreamEvent(nil), job.replay...), events: ch,
	}
}

func (r *jobRegistry) unsubscribe(sub *diagnosisSubscription) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(sub.job.subscribers, sub.events)
	for len(sub.events) > 0 {
		<-sub.events
	}
}

func (s service) streamDiagnosisDay(w http.ResponseWriter, r *http.Request) {
	workbook, day := r.URL.Query().Get("workbook_id"), r.URL.Query().Get("trading_day")
	if strings.TrimSpace(workbook) == "" || len(workbook) > 256 {
		badRequest(w, "Expected workbook_id and trading_day")
		return
	}
	if _, err := time.Parse(time.DateOnly, day); err != nil {
		badRequest(w, "Invalid trading_day; expected YYYY-MM-DD")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		c.WriteError(w, http.StatusInternalServerError, c.CodeInternal, "Streaming is unavailable")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	defer controller.SetWriteDeadline(time.Time{})
	write := func(frame string) bool {
		if r.Context().Err() != nil {
			return false
		}
		// Bound a blocked socket write, including after cancellation/completion.
		_ = controller.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if _, err := fmt.Fprint(w, frame); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	done := func() { write("event: done\ndata: {\"active\":false}\n\n") }
	sub := s.jobs.subscribe(workbook, day)
	if sub == nil {
		done()
		return
	}
	defer s.jobs.unsubscribe(sub)
	replay, ch := sub.replay, sub.events
	// The live setting is checked for every write, including replay queued while
	// privacy was off. Such chunks may start/end halfway through a monetary token;
	// conservative digit masking is required at this last boundary.
	private := false
	privacyCtx := shareTaskPrivacy(r.Context(), sub.ctx)
	send := func(event c.AIStreamEvent) bool {
		zen, err := s.zenMode(privacyCtx)
		if err != nil {
			return false // Never emit unredacted text when the setting is unavailable.
		}
		private = private || zen
		if private {
			event.Delta = redactStreamReplay(event.Delta)
		}
		raw, _ := json.Marshal(event)
		return write("data: " + string(raw) + "\n\n")
	}
	flusher.Flush() // An active but not-yet-publishing job still opens promptly.
	for i := range replay {
		if !send(replay[i]) {
			clear(replay)
			return
		}
		replay[i] = c.AIStreamEvent{}
	}
	replay = nil
	idle := time.NewTimer(15 * time.Second)
	defer idle.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case event := <-ch:
			if !send(event) {
				return
			}
			idle.Reset(15 * time.Second)
		case <-sub.done:
			// Completion is published after the last delta. Drain the bounded
			// queue so selecting done cannot race away the final content chunk.
			for {
				select {
				case event := <-ch:
					if !send(event) {
						return
					}
				default:
					done()
					return
				}
			}
		case <-idle.C:
			if !write(": keepalive\n\n") {
				return
			}
			idle.Reset(15 * time.Second)
		}
	}
}
