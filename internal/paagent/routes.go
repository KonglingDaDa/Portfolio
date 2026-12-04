package paagent

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"portfolio/internal/ai"
	c "portfolio/internal/contracts"
)

func writeError(w http.ResponseWriter, r *http.Request, err error) {
	var re requestError
	if errors.As(err, &re) {
		code := c.CodeInvalidRequest
		if re.status == 404 {
			code = c.CodeNotFound
		} else if re.status == 409 {
			code = c.CodeConflict
		}
		c.WriteError(w, re.status, code, re.message)
		return
	}
	ai.WriteAIError(w, r, err)
}
func (e *Engine) RegisterRoutes(mux *http.ServeMux) {
	register := func(pattern string, handler func(http.ResponseWriter, *http.Request) error) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			ctx, done, err := e.begin(r.Context())
			if err != nil {
				writeError(w, r, err)
				return
			}
			defer done()
			r = r.WithContext(ctx)
			if err = handler(w, r); err != nil {
				writeError(w, r, err)
			}
		})
	}
	prefix := c.APIPrefix + "/agent"
	register("GET "+prefix+"/context-preview", func(w http.ResponseWriter, r *http.Request) error {
		q := r.URL.Query()
		request := c.AgentCreateRunRequest{Symbol: q.Get("symbol"), Interval: c.KlineInterval(q.Get("interval")), DataSource: c.AgentDataSource(q.Get("data_source"))}
		var err error
		if q.Has("bar_count") {
			request.BarCount, err = strconv.Atoi(q.Get("bar_count"))
			if err != nil {
				return invalid("bar_count 必须是整数")
			}
		}
		if q.Has("workbook_id") {
			v := q.Get("workbook_id")
			request.WorkbookID = &v
		}
		refresh := false
		if q.Has("refresh") {
			refresh, err = strconv.ParseBool(q.Get("refresh"))
			if err != nil {
				return invalid("refresh 必须是布尔值")
			}
		}
		out, err := e.Preview(r.Context(), request, refresh)
		if err == nil {
			c.WriteJSON(w, 200, out)
		}
		return err
	})
	register("GET "+prefix+"/runs", func(w http.ResponseWriter, r *http.Request) error {
		limit := 50
		var err error
		if raw := r.URL.Query().Get("limit"); raw != "" {
			limit, err = strconv.Atoi(raw)
			if err != nil {
				return invalid("limit 必须是整数")
			}
		}
		out, err := e.List(r.Context(), strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("symbol"))), c.KlineInterval(r.URL.Query().Get("interval")), limit)
		if err == nil {
			c.WriteJSON(w, 200, out)
		}
		return err
	})
	register("POST "+prefix+"/runs", func(w http.ResponseWriter, r *http.Request) error {
		var input c.AgentCreateRunRequest
		if err := c.DecodeJSON(w, r, &input, 1<<20); err != nil {
			return invalid("无效分析请求：" + err.Error())
		}
		out, err := e.Create(r.Context(), input)
		if err == nil {
			c.WriteJSON(w, 201, out)
		}
		return err
	})
	register("GET "+prefix+"/runs/{id}", func(w http.ResponseWriter, r *http.Request) error {
		out, err := e.Get(r.Context(), r.PathValue("id"))
		if err == nil {
			c.WriteJSON(w, 200, out)
		}
		return err
	})
	register("DELETE "+prefix+"/runs/{id}", func(w http.ResponseWriter, r *http.Request) error {
		err := e.Delete(r.Context(), r.PathValue("id"))
		if err == nil {
			w.WriteHeader(204)
		}
		return err
	})
	register("POST "+prefix+"/runs/{id}/cancel", func(w http.ResponseWriter, r *http.Request) error {
		out, err := e.Cancel(r.Context(), r.PathValue("id"))
		if err == nil {
			c.WriteJSON(w, 200, out)
		}
		return err
	})
	register("POST "+prefix+"/runs/{id}/stage2", func(w http.ResponseWriter, r *http.Request) error {
		out, err := e.ForceStage2(r.Context(), r.PathValue("id"))
		if err == nil {
			c.WriteJSON(w, 200, out)
		}
		return err
	})
	register("POST "+prefix+"/runs/{id}/chat", func(w http.ResponseWriter, r *http.Request) error {
		var input c.AgentChatRequest
		if err := c.DecodeJSON(w, r, &input, 1<<20); err != nil {
			return invalid("无效追问请求：" + err.Error())
		}
		if !strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
			out, err := e.Chat(r.Context(), r.PathValue("id"), input)
			if err == nil {
				c.WriteJSON(w, 200, out)
			}
			return err
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			return fmt.Errorf("streaming unavailable")
		}
		controller := http.NewResponseController(w)
		started := false
		writeFrame := func(frame any) error {
			raw, err := scrubJSON(frame)
			if err != nil {
				return err
			}
			if deadlineErr := controller.SetWriteDeadline(time.Now().Add(10 * time.Second)); deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
				return deadlineErr
			}
			if _, err = fmt.Fprintf(w, "data: %s\n\n", raw); err != nil {
				return err
			}
			flusher.Flush()
			return nil
		}
		out, err := e.ChatStream(r.Context(), r.PathValue("id"), input, func() error {
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-cache, no-store")
			w.Header().Set("X-Accel-Buffering", "no")
			w.WriteHeader(200)
			flusher.Flush()
			started = true
			return nil
		}, func(kind c.AIStreamKind, delta string) {
			_ = writeFrame(struct {
				Kind  c.AIStreamKind `json:"kind"`
				Delta string         `json:"delta"`
			}{kind, delta})
		})
		if err != nil {
			if !started {
				return err
			}
			_ = writeFrame(struct {
				Kind  string `json:"kind"`
				Error string `json:"error"`
			}{"ERROR", contextualError("追问", err)})
			return nil
		}
		_ = writeFrame(struct {
			Kind string              `json:"kind"`
			Turn c.AgentFollowupTurn `json:"turn"`
		}{"TURN", out})
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
		return nil
	})
	register("GET "+prefix+"/runs/{id}/stream", e.stream)
}
func (e *Engine) stream(w http.ResponseWriter, r *http.Request) error {
	j, err := e.job(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	if _, err = e.Get(r.Context(), r.PathValue("id")); err != nil {
		return err
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		return fmt.Errorf("streaming unavailable")
	}
	cursor := int64(0)
	if raw := r.Header.Get("Last-Event-ID"); raw != "" {
		cursor, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || cursor < 0 {
			return invalid("Last-Event-ID 必须是非负整数")
		}
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	flusher.Flush()
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	controller := http.NewResponseController(w)
	for {
		j.mu.Lock()
		total := len(j.events)
		start := min(cursor, int64(total))
		// Replaying the prior DONE would terminate a new subscriber before the rerun.
		for i := int64(total) - 1; i >= start; i-- {
			event := j.events[i]
			if event.Kind == c.AgentStreamEventStage && event.Stage == "stage2" && event.State == c.AgentRunStateRouting {
				start = i
				break
			}
		}
		events := append([]c.AgentStreamEvent(nil), j.events[start:]...)
		hasTerminal := total > 0 && (j.events[total-1].Kind == c.AgentStreamEventDone || j.events[total-1].Kind == c.AgentStreamEventError)
		changed := j.changed
		done := terminal(j.detail.State) || j.deleted
		state := j.detail.State
		j.mu.Unlock()
		for _, event := range events {
			if event.Seq <= cursor {
				continue
			}
			raw, err := encodeEvent(event)
			if err != nil {
				return nil
			}
			if deadlineErr := controller.SetWriteDeadline(time.Now().Add(10 * time.Second)); deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
				return nil
			}
			if _, err = fmt.Fprintf(w, "id: %d\ndata: %s\n\n", event.Seq, raw); err != nil {
				return nil
			}
			cursor = event.Seq
			flusher.Flush()
		}
		if done {
			// A restarted interrupted run has no original terminal event; publish its stored terminal state.
			if !hasTerminal && cursor < int64(total+1) {
				event := c.AgentStreamEvent{Seq: int64(total + 1), RunID: r.PathValue("id"), Kind: c.AgentStreamEventError, State: state, OccurredAt: time.Now().UTC()}
				if state == c.AgentRunStateDone {
					event.Kind = c.AgentStreamEventDone
				}
				raw, err := encodeEvent(event)
				if err == nil {
					if _, err = fmt.Fprintf(w, "id: %d\ndata: %s\n\n", event.Seq, raw); err != nil {
						return nil
					}
					flusher.Flush()
				}
			}
			return nil
		}
		select {
		case <-changed:
		case <-r.Context().Done():
			return nil
		case <-keepalive.C:
			if deadlineErr := controller.SetWriteDeadline(time.Now().Add(10 * time.Second)); deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
				return nil
			}
			if _, err = fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return nil
			}
			flusher.Flush()
		}
	}
}
