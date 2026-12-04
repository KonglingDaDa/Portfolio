package paagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"
	"unicode"

	"portfolio/internal/ai"
	c "portfolio/internal/contracts"
)

func (e *Engine) Create(ctx context.Context, r c.AgentCreateRunRequest) (c.AgentRunDetail, error) {
	ctx, finish, err := e.begin(ctx)
	if err != nil {
		return c.AgentRunDetail{}, err
	}
	defer finish()
	if err := normalizeRequest(&r); err != nil {
		return c.AgentRunDetail{}, err
	}
	d, err := e.snapshot(ctx, r, true)
	if err != nil {
		return d, err
	}
	if err = enoughBars(d); err != nil {
		return d, err
	}
	d.MountedContext, _, err = e.mountPlaybook(ctx, r.WorkbookID)
	if err != nil {
		return d, err
	}
	base, err := e.previous(ctx, d.Symbol, d.Interval)
	if err != nil {
		return d, err
	}
	n, _ := incrementalBase(d, base)
	if r.SubmitMode == c.AgentSubmitModeIncremental && n == 0 {
		return d, invalid("没有可用的增量锚点，请使用全量分析")
	}
	d.IsIncremental = n > 0 && r.SubmitMode != c.AgentSubmitModeFull
	if d.IsIncremental {
		d.NewBarsCount = n
	}
	d.ID = newID()
	d.State = c.AgentRunStatePending
	d.CreatedAt = time.Now().UTC()
	d.UpdatedAt = d.CreatedAt
	d.ZenRedacted = e.privacy(ctx)
	initial, err := cloneDetail(d)
	if err != nil {
		return d, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closing {
		return d, conflict("盘面引擎正在关闭")
	}
	jobCtx, cancel := context.WithCancel(e.ctx)
	j := &runJob{detail: d, ctx: jobCtx, cancel: cancel, changed: make(chan struct{}), done: make(chan struct{}), running: true}
	if err = e.saveLocked(j); err != nil {
		cancel()
		return d, err
	}
	e.jobs[d.ID] = j
	e.wg.Add(1)
	go func() {
		defer e.wg.Done()
		defer cancel()
		defer close(j.done)
		e.run(j, base)
		j.mu.Lock()
		j.running = false
		j.mu.Unlock()
	}()
	return initial, nil
}
func (e *Engine) update(j *runJob, stage string, kind c.AgentStreamEventKind, apply func(*c.AgentRunDetail)) error {
	zen := e.privacy(j.ctx)
	j.mu.Lock()
	defer j.mu.Unlock()
	if err := j.ctx.Err(); err != nil {
		return err
	}
	apply(&j.detail)
	j.detail.ZenRedacted = j.detail.ZenRedacted || zen
	j.detail.UpdatedAt = time.Now().UTC()
	emitLocked(j, stage, kind, "")
	return e.saveLocked(j)
}
func (e *Engine) fail(j *runJob, err error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if errors.Is(err, context.Canceled) || j.ctx.Err() != nil {
		j.detail.State = c.AgentRunStateCancelled
		j.detail.ErrorMessage = "分析已取消"
	} else {
		j.detail.State = c.AgentRunStateError
		j.detail.ErrorMessage = contextualError("盘面分析", err)
	}
	j.detail.UpdatedAt = time.Now().UTC()
	emitLocked(j, "", c.AgentStreamEventError, j.detail.ErrorMessage)
	if saveErr := e.saveLocked(j); saveErr != nil {
		j.persistErr = saveErr
		slog.Error("persist chart agent terminal state", "run_id", j.detail.ID, "error", saveErr)
	}
}
func (e *Engine) run(j *runJob, base *c.AgentRunDetail) {
	if err := e.execute(j, base); err != nil {
		e.fail(j, err)
	}
}
func (e *Engine) execute(j *runJob, base *c.AgentRunDetail) error {
	mounted, playbook, err := e.mountPlaybook(j.ctx, j.detail.MountedContext.WorkbookID)
	if err != nil {
		return err
	}
	if err = e.update(j, "stage1", c.AgentStreamEventStage, func(d *c.AgentRunDetail) { d.State = c.AgentRunStateStage1Running; d.MountedContext = mounted }); err != nil {
		return err
	}
	j.mu.Lock()
	d, err := cloneDetail(j.detail)
	j.mu.Unlock()
	if err != nil {
		return err
	}
	messages, err := stage1Messages(d, playbook, base)
	if err != nil {
		return err
	}
	var s1 *c.AgentStage1Diagnosis
	err = e.complete(j, "stage1", messages, func(raw string) error { var err error; s1, err = validateStage1(raw); return err })
	if err != nil {
		return err
	}
	if d.IsIncremental {
		delta := deltaFor(base, d.NewBarsCount)
		if s1.IncrementalDelta != nil {
			delta.ChangedFields = s1.IncrementalDelta.ChangedFields
			if s1.IncrementalDelta.Summary != "" {
				delta.Summary = s1.IncrementalDelta.Summary
			}
		}
		if len(delta.ChangedFields) == 0 {
			delta.ChangedFields = changedStage1Fields(base.Stage1, s1)
		}
		s1.IncrementalDelta = delta
	} else {
		s1.IncrementalDelta = nil
	}
	if err = e.update(j, "stage1", c.AgentStreamEventStage1Done, func(d *c.AgentRunDetail) {
		d.Stage1 = s1
		d.MarketState = &s1.MarketState
		d.Direction = &s1.Direction
		d.State = c.AgentRunStateRouting
	}); err != nil {
		return err
	}
	j.mu.Lock()
	d, err = cloneDetail(j.detail)
	j.mu.Unlock()
	if err != nil {
		return err
	}
	var s2 *c.AgentStage2Decision
	if s1.GateResult == c.AgentGateResultWait {
		overlay, err := e.previousOverlay(j.ctx, d.Symbol, d.Interval)
		if err != nil {
			return err
		}
		s2 = waitDecision(d, overlay)
		if err = e.update(j, "stage2", c.AgentStreamEventShortCircuit, func(d *c.AgentRunDetail) { d.Stage2 = s2; d.GateShortCircuited = true }); err != nil {
			return err
		}
	} else {
		if err = e.mountEvidence(j.ctx, &d); err != nil {
			return err
		}
		if err = e.update(j, "routing", c.AgentStreamEventRoutingDone, func(v *c.AgentRunDetail) { v.MountedContext = d.MountedContext }); err != nil {
			return err
		}
		if err = e.update(j, "stage2", c.AgentStreamEventStage, func(d *c.AgentRunDetail) { d.State = c.AgentRunStateStage2Running }); err != nil {
			return err
		}
		messages, err = stage2Messages(d, playbook)
		if err != nil {
			return err
		}
		err = e.complete(j, "stage2", messages, func(raw string) error { var err error; s2, err = validateStage2(raw); return err })
		if err != nil {
			return err
		}
	}
	if err = e.update(j, "stage2", c.AgentStreamEventStage2Done, func(d *c.AgentRunDetail) {
		d.Stage2 = s2
		d.OrderType = &s2.Decision.OrderType
		d.OrderDirection = s2.Decision.OrderDirection
		d.TradeConfidence = &s2.Decision.TradeConfidence
	}); err != nil {
		return err
	}
	return e.update(j, "", c.AgentStreamEventDone, func(d *c.AgentRunDetail) { d.State = c.AgentRunStateDone })
}
func changedStage1Fields(a, b *c.AgentStage1Diagnosis) c.List[string] {
	if a == nil {
		return c.List[string]{"market_state", "direction", "gate_result"}
	}
	var out c.List[string]
	if a.MarketState != b.MarketState {
		out = append(out, "market_state")
	}
	if a.Direction != b.Direction {
		out = append(out, "direction")
	}
	if a.GateResult != b.GateResult {
		out = append(out, "gate_result")
	}
	if a.ContextSummary != b.ContextSummary {
		out = append(out, "context_summary")
	}
	return out
}
func waitDecision(d c.AgentRunDetail, base *c.AgentRunDetail) *c.AgentStage2Decision {
	s := &c.AgentStage2Decision{GateShortCircuited: true, Decision: c.AgentDecisionPlan{OrderType: c.AgentOrderTypeNoOrder, Reasoning: "前置环境未放行，等待更多已收盘证据"}, Terminal: c.AgentTerminalVerdict{NodeID: "GATE_WAIT", Outcome: c.AgentTerminalOutcomeWait, Label: "前置环境未放行 · 观望等待"}}
	if base == nil || base.Stage2 == nil || len(base.Bars) == 0 || len(d.Bars) == 0 {
		return s
	}
	p := base.Stage2.Decision
	if p.OrderDirection == nil || p.EntryPrice == nil || p.StopLossPrice == nil || p.TakeProfitPrice == nil || p.TakeProfitPrice2 == nil {
		return s
	}
	baseCut := base.Bars[len(base.Bars)-1].OpenTime
	latestCut := d.Bars[len(d.Bars)-1].OpenTime
	if latestCut < baseCut {
		return s
	}
	anchorFound := false
	checked := 0
	intact := true
	for _, k := range d.Bars {
		if k.OpenTime == baseCut {
			anchorFound = true
			if latestCut > baseCut {
				continue
			}
		} else if k.OpenTime < baseCut {
			continue
		}
		checked++
		if *p.OrderDirection == c.DirectionLong {
			if !(k.Low.GreaterThan(p.StopLossPrice.Decimal) && k.High.LessThan(p.TakeProfitPrice.Decimal)) {
				intact = false
				break
			}
		} else if *p.OrderDirection == c.DirectionShort {
			if !(k.High.LessThan(p.StopLossPrice.Decimal) && k.Low.GreaterThan(p.TakeProfitPrice.Decimal)) {
				intact = false
				break
			}
		} else {
			intact = false
			break
		}
	}
	if anchorFound && checked > 0 && intact {
		s.Decision.EntryPrice = p.EntryPrice
		s.Decision.StopLossPrice = p.StopLossPrice
		s.Decision.TakeProfitPrice = p.TakeProfitPrice
		s.Decision.TakeProfitPrice2 = p.TakeProfitPrice2
		s.Decision.OrderDirection = p.OrderDirection
		s.Decision.OverlayCarried = true
	}
	return s
}

// Each stream kind retains a possible currency suffix until its boundary is known.
// Sanitizing isolated deltas would leak an amount split as "$" then "123".
var currencySuffix = regexp.MustCompile(`(?i)(?:⟦(?:\$(?::[+-]?(?:[0-9][0-9,]*(?:\.[0-9]*)?)?)?)?|(?:US\$|USD|\$)\s*[+-]?(?:[0-9][0-9,]*(?:\.[0-9]*)?)?\s*|[+-]?[0-9][0-9,]*(?:\.[0-9]*)?\s*(?:U(?:S(?:D)?)?|美(?:元|金)?)?\s*|U(?:S)?|美|[+-])$`)

type moneyStream struct {
	pending    string
	quarantine bool
}

func (s *moneyStream) push(delta string, final bool) string {
	var out strings.Builder
	for _, r := range delta {
		if s.quarantine {
			if unicode.IsSpace(r) || strings.ContainsRune("0123456789.,+-USusDd$美元金⟦⟧:", r) {
				continue
			}
			s.quarantine = false
		}
		s.pending += string(r)
		if len(s.pending) > 1024 {
			out.WriteString("[金额已隐藏]")
			s.pending = ""
			s.quarantine = true
			continue
		}
		cut := len(s.pending)
		if loc := currencySuffix.FindStringIndex(s.pending); loc != nil {
			cut = loc[0]
		}
		if cut > 0 {
			out.WriteString(ai.ScrubCurrency(s.pending[:cut]))
			s.pending = s.pending[cut:]
		}
	}
	if final {
		out.WriteString(ai.ScrubCurrency(s.pending))
		s.pending = ""
		s.quarantine = false
	}
	return out.String()
}
func (e *Engine) complete(j *runJob, stage string, messages []ai.StreamMessage, validate func(string) error) error {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		if err := j.ctx.Err(); err != nil {
			return err
		}
		started := time.Now()
		buffers := map[c.AIStreamKind]*moneyStream{}
		publish := func(kind c.AIStreamKind, delta string) {
			if delta == "" {
				return
			}
			zen := e.privacy(j.ctx)
			j.mu.Lock()
			defer j.mu.Unlock()
			if j.ctx.Err() != nil {
				return
			}
			j.detail.ZenRedacted = j.detail.ZenRedacted || zen
			event := c.AgentStreamEventContent
			if kind == c.AIStreamKindThinking {
				event = c.AgentStreamEventThinking
				if stage == "stage1" {
					j.detail.Stage1Thinking += delta
				} else {
					j.detail.Stage2Thinking += delta
				}
			} else {
				if stage == "stage1" {
					j.detail.Stage1Content += delta
				} else {
					j.detail.Stage2Content += delta
				}
			}
			emitLocked(j, stage, event, delta)
		}
		observer := func(kind c.AIStreamKind, delta string) {
			buffer := buffers[kind]
			if buffer == nil {
				buffer = &moneyStream{}
				buffers[kind] = buffer
			}
			publish(kind, buffer.push(delta, false))
		}
		result, err := ai.StreamChartCompletion(j.ctx, e.ledger, e.stateDir, messages, true, observer)
		for _, kind := range []c.AIStreamKind{c.AIStreamKindThinking, c.AIStreamKindContent} {
			if b := buffers[kind]; b != nil {
				publish(kind, b.push("", true))
			}
		}
		if err == nil {
			err = validate(result.Content)
		}
		debug := c.AgentDebugStage{Stage: stage, SystemPrompt: messages[0].Content, UserPrompt: messages[1].Content, RawReasoning: ai.ScrubCurrency(result.Reasoning), RawResponse: ai.ScrubCurrency(result.Content), RetryCount: attempt, DurationMs: time.Since(started).Milliseconds()}
		if err != nil {
			debug.ValidationNote = ai.ScrubCurrency(err.Error())
		}
		j.mu.Lock()
		j.detail.DebugStages = append(j.detail.DebugStages, debug)
		saveErr := e.saveLocked(j)
		j.mu.Unlock()
		if saveErr != nil {
			return saveErr
		}
		if err == nil {
			return nil
		}
		lastErr = err
		if j.ctx.Err() != nil {
			return j.ctx.Err()
		}
		// Retry only schema/decision errors. Transport/config errors cannot be corrected by prompting.
		if result.Content == "" {
			return err
		}
		messages = append(messages, ai.StreamMessage{Role: "assistant", Content: ai.ScrubCurrency(result.Content)}, ai.StreamMessage{Role: "user", Content: "输出校验失败：" + err.Error() + "。请修正并重新输出完整 JSON，勿省略必填字段。"})
	}
	return fmt.Errorf("模型输出在两次纠正后仍不合规：%w", lastErr)
}

func (e *Engine) Preview(ctx context.Context, r c.AgentCreateRunRequest, refresh bool) (c.AgentContextPreview, error) {
	var out c.AgentContextPreview
	if err := normalizeRequest(&r); err != nil {
		return out, err
	}
	d, err := e.snapshot(ctx, r, refresh)
	if err != nil {
		return out, err
	}
	out = c.AgentContextPreview{Symbol: d.Symbol, ProviderSymbol: d.ProviderSymbol, Interval: d.Interval, ClosedBarCount: len(d.Bars), ServerNowMs: time.Now().UnixMilli(), FetchNotice: ai.ScrubCurrency(d.FetchNotice)}
	if len(d.Bars) > 0 {
		v := d.Bars[len(d.Bars)-1].OpenTime
		out.LatestClosedOpenTime = &v
	}
	if d.FormingBar != nil {
		out.FormingBarOpenTime = &d.FormingBar.OpenTime
	}
	base, err := e.previous(ctx, d.Symbol, d.Interval)
	if err != nil {
		return out, err
	}
	n, _ := incrementalBase(d, base)
	out.IncrementalAvailable = n > 0
	out.NewClosedBars = n
	if n > 0 {
		out.BaseRunID = &base.ID
	}
	mounted, _, err := e.mountPlaybook(ctx, r.WorkbookID)
	if err != nil {
		return out, err
	}
	out.PlaybookActive = mounted.PlaybookActive
	out.PlaybookName = mounted.PlaybookName
	if err = e.ledger.QueryRowContext(ctx, "SELECT count(*) FROM memory_entries").Scan(&out.MemoryEntryCount); err != nil {
		return out, err
	}
	cases, err := e.experience(ctx, d.Symbol, r.WorkbookID)
	if err != nil {
		return out, err
	}
	out.MatchingCaseCount = len(cases)
	return out, nil
}

func encodeEvent(event c.AgentStreamEvent) ([]byte, error) { return json.Marshal(event) }
