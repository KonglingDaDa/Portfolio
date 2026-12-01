package aicoach

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"sync"
)

const DefaultChapterMaxTokens = 8192

// Coach orchestrates Stage-1 deterministic evidence projection, Stage-2 TypeSafe Jev judgments,
// and Stage-3 main LLM chapter synthesis with numeric anti-hallucination verification.
type Coach struct {
	completer  Completer
	jev        JevClient
	maxTokens  int
	thresholds TaggingThresholds
}

// CoachOption customizes Coach parameters.
type CoachOption func(*Coach)

// WithMaxTokens overrides the default per-chapter token budget (8192).
func WithMaxTokens(tokens int) CoachOption {
	return func(c *Coach) {
		if tokens > 0 {
			c.maxTokens = tokens
		}
	}
}

// WithTaggingThresholds overrides the Jev probability thresholds for closed-vocabulary tagging.
func WithTaggingThresholds(t TaggingThresholds) CoachOption {
	return func(c *Coach) {
		c.thresholds = t
	}
}

// NewCoach constructs a Coach instance. jev may be nil when TypeSafe Jev is not configured.
func NewCoach(completer Completer, jev JevClient, opts ...CoachOption) *Coach {
	c := &Coach{
		completer:  completer,
		jev:        jev,
		maxTokens:  DefaultChapterMaxTokens,
		thresholds: DefaultTaggingThresholds(),
	}
	for _, opt := range opts {
		opt(c)
	}
	return c
}

// DiagnoseDayAllChapters executes OVERVIEW_CONCLUSION, EXECUTION_DISCIPLINE, and KEY_TRADES
// concurrently against a single shared EvidencePack and merges the validated results.
func (c *Coach) DiagnoseDayAllChapters(ctx context.Context, in DayEvidenceInput) (DayDiagnosisBundle, error) {
	var bundle DayDiagnosisBundle
	if c.completer == nil {
		return bundle, fmt.Errorf("aicoach: completer is required")
	}
	if len(in.Trades) == 0 && in.SavedReview == nil {
		return bundle, fmt.Errorf("aicoach: cannot diagnose an empty trading day with no trades or review")
	}

	prep, jevStatus, jevReason, tagHints, err := c.prepareDayEvidence(ctx, in, true)
	if err != nil {
		return bundle, err
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		wg      sync.WaitGroup
		ovOut   OverviewConclusionOutput
		exOut   ExecutionDisciplineOutput
		ktOut   KeyTradesOutput
		ovErr   error
		exErr   error
		ktErr   error
		ovUnver int
		exUnver int
		ktUnver int
	)

	wg.Add(3)
	go func() {
		defer wg.Done()
		ovOut, ovUnver, ovErr = c.runOverviewConclusion(runCtx, prep)
		if ovErr != nil {
			cancel()
		}
	}()
	go func() {
		defer wg.Done()
		exOut, exUnver, exErr = c.runExecutionDiscipline(runCtx, prep)
		if exErr != nil {
			cancel()
		}
	}()
	go func() {
		defer wg.Done()
		ktOut, ktUnver, ktErr = c.runKeyTrades(runCtx, in, prep, tagHints)
		if ktErr != nil {
			cancel()
		}
	}()
	wg.Wait()

	if err := errors.Join(ovErr, exErr, ktErr); err != nil {
		return bundle, err
	}

	bundle = MergeChapterResults(prep, ovOut, exOut, ktOut)
	bundle.JevStatus = jevStatus
	bundle.JevDegradedReason = jevReason
	bundle.UnverifiedCount = ovUnver + exUnver + ktUnver
	return bundle, nil
}

// DiagnoseDayChapter executes a single requested chapter (or FULL) and returns the populated bundle.
func (c *Coach) DiagnoseDayChapter(ctx context.Context, chapter Chapter, in DayEvidenceInput) (DayDiagnosisBundle, error) {
	var bundle DayDiagnosisBundle
	if c.completer == nil {
		return bundle, fmt.Errorf("aicoach: completer is required")
	}
	if len(in.Trades) == 0 && in.SavedReview == nil {
		return bundle, fmt.Errorf("aicoach: cannot diagnose an empty trading day with no trades or review")
	}

	switch chapter {
	case ChapterOverviewConclusion:
		prep, jevStatus, jevReason, _, err := c.prepareDayEvidence(ctx, in, false)
		if err != nil {
			return bundle, err
		}
		ovOut, unver, err := c.runOverviewConclusion(ctx, prep)
		if err != nil {
			return bundle, err
		}
		bundle.OverviewConclusionOutput = ovOut
		bundle.EvidenceHash = prep.EvidenceHash
		bundle.ZenRedacted = prep.Pack.ZenRedacted
		bundle.JevStatus = jevStatus
		bundle.JevDegradedReason = jevReason
		bundle.UnverifiedCount = unver
		return bundle, nil

	case ChapterExecutionDiscipline:
		prep, jevStatus, jevReason, _, err := c.prepareDayEvidence(ctx, in, false)
		if err != nil {
			return bundle, err
		}
		exOut, unver, err := c.runExecutionDiscipline(ctx, prep)
		if err != nil {
			return bundle, err
		}
		bundle.ExecutionDisciplineOutput = exOut
		bundle.EvidenceHash = prep.EvidenceHash
		bundle.ZenRedacted = prep.Pack.ZenRedacted
		bundle.JevStatus = jevStatus
		bundle.JevDegradedReason = jevReason
		bundle.UnverifiedCount = unver
		return bundle, nil

	case ChapterKeyTrades:
		prep, jevStatus, jevReason, tagHints, err := c.prepareDayEvidence(ctx, in, true)
		if err != nil {
			return bundle, err
		}
		ktOut, unver, err := c.runKeyTrades(ctx, in, prep, tagHints)
		if err != nil {
			return bundle, err
		}
		bundle.KeyTradesOutput = ktOut
		bundle.EvidenceHash = prep.EvidenceHash
		bundle.ZenRedacted = prep.Pack.ZenRedacted
		bundle.JevStatus = jevStatus
		bundle.JevDegradedReason = jevReason
		bundle.UnverifiedCount = unver
		return bundle, nil

	case ChapterFull, "":
		return c.DiagnoseDayFull(ctx, in)

	default:
		return bundle, fmt.Errorf("aicoach: unsupported chapter %q", chapter)
	}
}

// DiagnoseDayFull runs a single-call full-day diagnosis for callers preferring one round-trip.
func (c *Coach) DiagnoseDayFull(ctx context.Context, in DayEvidenceInput) (DayDiagnosisBundle, error) {
	var bundle DayDiagnosisBundle
	if c.completer == nil {
		return bundle, fmt.Errorf("aicoach: completer is required")
	}
	prep, jevStatus, jevReason, tagHints, err := c.prepareDayEvidence(ctx, in, true)
	if err != nil {
		return bundle, err
	}

	userJSON, err := attachKeyTradeHints(prep.JSONBytes, tagHints)
	if err != nil {
		return bundle, err
	}
	rawReply, err := c.completer.CompleteJSON(ctx, BuildJournalSystemPrompt(ChapterFull, in.ZenMode), userJSON, c.maxTokens)
	if err != nil {
		return bundle, fmt.Errorf("aicoach: complete FULL diagnosis: %w", err)
	}

	var combined struct {
		OverviewConclusionOutput
		ExecutionDisciplineOutput
		KeyTradesOutput
	}
	if err := DecodeModelJSON(rawReply, &combined); err != nil {
		return bundle, fmt.Errorf("aicoach: decode FULL diagnosis JSON: %w", err)
	}

	if err := validateAndSanitizeOverview(&combined.OverviewConclusionOutput, prep); err != nil {
		return bundle, err
	}
	if err := validateAndSanitizeExecution(&combined.ExecutionDisciplineOutput, prep); err != nil {
		return bundle, err
	}
	if err := validateAndSanitizeKeyTrades(&combined.KeyTradesOutput, in, prep, tagHints); err != nil {
		return bundle, err
	}

	ovUnver := VerifyOverviewConclusion(&combined.OverviewConclusionOutput, prep.AllowedNumbers)
	exUnver := VerifyExecutionDiscipline(&combined.ExecutionDisciplineOutput, prep.AllowedNumbers)
	ktUnver := VerifyKeyTrades(&combined.KeyTradesOutput, prep.AllowedNumbers)
	if prep.Pack.ZenRedacted {
		scrubZenBundleStrings(&combined.OverviewConclusionOutput, &combined.ExecutionDisciplineOutput, &combined.KeyTradesOutput)
	}

	bundle = MergeChapterResults(prep, combined.OverviewConclusionOutput, combined.ExecutionDisciplineOutput, combined.KeyTradesOutput)
	bundle.JevStatus = jevStatus
	bundle.JevDegradedReason = jevReason
	bundle.UnverifiedCount = ovUnver + exUnver + ktUnver
	return bundle, nil
}

// MergeChapterResults combines the three chapter outputs into a coherent DayDiagnosisBundle,
// uniting linked pattern card IDs from both section 05 and section 02 key trades.
func MergeChapterResults(
	prep PreparedEvidence,
	ov OverviewConclusionOutput,
	ex ExecutionDisciplineOutput,
	kt KeyTradesOutput,
) DayDiagnosisBundle {
	patternIDs := slices.Clone(ov.LinkedPatternIDs)
	for _, m := range ov.MatchedPatternCards {
		patternIDs = append(patternIDs, m.PatternID)
	}
	for _, draft := range kt.KeyTrades {
		patternIDs = append(patternIDs, draft.MatchedPatternIDs...)
	}
	ov.LinkedPatternIDs = uniqueValidIDs(patternIDs, prep.AllowedCardIDs)
	if ov.LinkedPatternIDs == nil {
		ov.LinkedPatternIDs = []string{}
	}
	return DayDiagnosisBundle{
		OverviewConclusionOutput:  ov,
		ExecutionDisciplineOutput: ex,
		KeyTradesOutput:           kt,
		EvidenceHash:              prep.EvidenceHash,
		ZenRedacted:               prep.Pack.ZenRedacted,
	}
}

func (c *Coach) prepareDayEvidence(
	ctx context.Context,
	in DayEvidenceInput,
	withTradeTagJev bool,
) (PreparedEvidence, JevEvaluationStatus, string, map[string]TradeTagSuggestion, error) {
	status := JevStatusUnconfigured
	var reasons []string

	// Stage 2A: Screen & rerank RAG candidates before building EvidencePack.
	filteredIn := in
	if len(in.RAGCandidates) > 0 {
		querySummary := map[string]any{
			"trading_day": in.TradingDay,
			"trade_count": len(in.Trades),
		}
		ragRes := FilterAndRerankRAG(ctx, c.jev, querySummary, in.RAGCandidates, 6)
		filteredIn.RAGCandidates = ragRes.Accepted
		if ragRes.Status == JevStatusApplied {
			status = JevStatusApplied
		} else if ragRes.Status == JevStatusDegraded {
			status = JevStatusDegraded
			reasons = append(reasons, ragRes.DegradedReason)
		}
	}

	prep, err := BuildDayEvidencePack(filteredIn)
	if err != nil {
		return prep, status, strings.Join(reasons, "; "), nil, err
	}

	// Stage 2B: Run Jev closed-vocabulary tagging on key trades when requested.
	hints := make(map[string]TradeTagSuggestion)
	if withTradeTagJev && len(prep.KeyTradeIDs) > 0 {
		refContext := ""
		if prep.Pack.SavedReview != nil {
			refContext = strings.TrimSpace(prep.Pack.SavedReview.RefChineseTranslation + "\n" + prep.Pack.SavedReview.RefEnglishText)
		}
		keySet := make(map[string]bool, len(prep.KeyTradeIDs))
		for _, id := range prep.KeyTradeIDs {
			keySet[id] = true
		}
		for _, pt := range prep.Pack.Trades {
			if !keySet[pt.ID] {
				continue
			}
			sug := EvaluateTradeTags(ctx, c.jev, pt, refContext, c.thresholds)
			hints[pt.ID] = sug
			if sug.Status == JevStatusApplied && status != JevStatusDegraded {
				status = JevStatusApplied
			} else if sug.Status == JevStatusDegraded {
				status = JevStatusDegraded
				reasons = append(reasons, sug.DegradedReason)
			}
		}
	}

	return prep, status, strings.Join(uniqueStrings(reasons), "; "), hints, nil
}

func (c *Coach) runOverviewConclusion(ctx context.Context, prep PreparedEvidence) (OverviewConclusionOutput, int, error) {
	var out OverviewConclusionOutput
	raw, err := c.completer.CompleteJSON(ctx, BuildJournalSystemPrompt(ChapterOverviewConclusion, prep.Pack.ZenRedacted), string(prep.JSONBytes), c.maxTokens)
	if err != nil {
		return out, 0, fmt.Errorf("aicoach: complete OVERVIEW_CONCLUSION: %w", err)
	}
	if err := DecodeModelJSON(raw, &out); err != nil {
		return out, 0, fmt.Errorf("aicoach: decode OVERVIEW_CONCLUSION JSON: %w", err)
	}
	if err := validateAndSanitizeOverview(&out, prep); err != nil {
		return out, 0, err
	}
	unver := VerifyOverviewConclusion(&out, prep.AllowedNumbers)
	if prep.Pack.ZenRedacted {
		scrubZenBundleStrings(&out, nil, nil)
	}
	return out, unver, nil
}

func (c *Coach) runExecutionDiscipline(ctx context.Context, prep PreparedEvidence) (ExecutionDisciplineOutput, int, error) {
	var out ExecutionDisciplineOutput
	raw, err := c.completer.CompleteJSON(ctx, BuildJournalSystemPrompt(ChapterExecutionDiscipline, prep.Pack.ZenRedacted), string(prep.JSONBytes), c.maxTokens)
	if err != nil {
		return out, 0, fmt.Errorf("aicoach: complete EXECUTION_DISCIPLINE: %w", err)
	}
	if err := DecodeModelJSON(raw, &out); err != nil {
		return out, 0, fmt.Errorf("aicoach: decode EXECUTION_DISCIPLINE JSON: %w", err)
	}
	if err := validateAndSanitizeExecution(&out, prep); err != nil {
		return out, 0, err
	}
	unver := VerifyExecutionDiscipline(&out, prep.AllowedNumbers)
	if prep.Pack.ZenRedacted {
		scrubZenBundleStrings(nil, &out, nil)
	}
	return out, unver, nil
}

func (c *Coach) runKeyTrades(
	ctx context.Context,
	in DayEvidenceInput,
	prep PreparedEvidence,
	tagHints map[string]TradeTagSuggestion,
) (KeyTradesOutput, int, error) {
	var out KeyTradesOutput
	if len(prep.KeyTradeIDs) == 0 {
		out.KeyTrades = []KeyTradeDraft{}
		return out, 0, nil
	}
	userJSON, err := attachKeyTradeHints(prep.JSONBytes, tagHints)
	if err != nil {
		return out, 0, err
	}
	raw, err := c.completer.CompleteJSON(ctx, BuildJournalSystemPrompt(ChapterKeyTrades, prep.Pack.ZenRedacted), userJSON, c.maxTokens)
	if err != nil {
		return out, 0, fmt.Errorf("aicoach: complete KEY_TRADES: %w", err)
	}
	if err := DecodeModelJSON(raw, &out); err != nil {
		return out, 0, fmt.Errorf("aicoach: decode KEY_TRADES JSON: %w", err)
	}
	if err := validateAndSanitizeKeyTrades(&out, in, prep, tagHints); err != nil {
		return out, 0, err
	}
	unver := VerifyKeyTrades(&out, prep.AllowedNumbers)
	if prep.Pack.ZenRedacted {
		scrubZenBundleStrings(nil, nil, &out)
	}
	return out, unver, nil
}

func attachKeyTradeHints(basePackJSON []byte, hints map[string]TradeTagSuggestion) (string, error) {
	if len(hints) == 0 {
		return string(basePackJSON), nil
	}
	var obj map[string]any
	if err := json.Unmarshal(basePackJSON, &obj); err != nil {
		return "", fmt.Errorf("aicoach: unmarshal base pack for tag hints: %w", err)
	}
	obj["jev_tag_suggestions"] = hints
	encoded, err := json.Marshal(obj)
	if err != nil {
		return "", fmt.Errorf("aicoach: marshal enriched pack: %w", err)
	}
	return string(encoded), nil
}

// StripBalancedCodeFence strips a single balanced outer Markdown code fence (```json ... ```)
// without touching inner Markdown content.
func StripBalancedCodeFence(raw string) string {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, "```") || !strings.HasSuffix(s, "```") {
		return s
	}
	firstNewline := strings.IndexByte(s, '\n')
	if firstNewline < 0 {
		return s
	}
	body := strings.TrimSpace(s[firstNewline+1 : len(s)-3])
	if body == "" {
		return s
	}
	return body
}

// DecodeModelJSON strips any outer Markdown fence and decodes a single JSON object into dest.
func DecodeModelJSON(raw string, dest any) error {
	cleaned := StripBalancedCodeFence(raw)
	dec := json.NewDecoder(bytes.NewReader([]byte(cleaned)))
	if err := dec.Decode(dest); err != nil {
		return fmt.Errorf("invalid JSON payload: %w", err)
	}
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		return fmt.Errorf("expected exactly one JSON object in model reply")
	}
	return nil
}

var reHallucinatedBarRef = regexp.MustCompile(`(?i)\bbar\s*\d+|\b微通道\b|\bmicro[- ]?channel\b`)

func validateAndSanitizeOverview(out *OverviewConclusionOutput, prep PreparedEvidence) error {
	if strings.TrimSpace(out.ExecutiveSummary) == "" ||
		strings.TrimSpace(out.EdgeNote) == "" ||
		strings.TrimSpace(out.DangerNote) == "" {
		return fmt.Errorf("aicoach: OVERVIEW_CONCLUSION missing required executive_summary, edge_note, or danger_note")
	}
	if out.SuggestedDailyGrade == "" {
		out.SuggestedDailyGrade = prep.Pack.SuggestedGrade
	}
	if !slices.Contains([]string{"A", "B", "C", "F", "NONE"}, out.SuggestedDailyGrade) {
		out.SuggestedDailyGrade = prep.Pack.SuggestedGrade
		if out.SuggestedDailyGrade == "" {
			out.SuggestedDailyGrade = "B"
		}
	}
	if strings.TrimSpace(out.GradeComment) == "" {
		out.GradeComment = out.ExecutiveSummary
	}

	// 1. Evidence Honesty Guardrail for market_phases.
	if !prep.HasPhaseEvidence {
		out.MarketPhasesInsufficientEvidence = true
		var honestPhases []MarketPhaseItem
		for _, mp := range out.MarketPhases {
			mp.FirstBar = nil
			mp.LastBar = nil
			mp.MeasuredMoveTarget = nil
			if reHallucinatedBarRef.MatchString(mp.Title) || reHallucinatedBarRef.MatchString(mp.Narrative) {
				continue
			}
			honestPhases = append(honestPhases, mp)
		}
		if honestPhases == nil {
			honestPhases = []MarketPhaseItem{}
		}
		out.MarketPhases = honestPhases
	} else if out.MarketPhases == nil {
		out.MarketPhases = []MarketPhaseItem{}
	}

	// 2. Anti-Hindsight Guardrail: lucky violation winners cannot get an "all clear" DangerNote.
	for _, alert := range prep.Pack.AntiHindsightAlerts {
		if alert.Kind == "LUCKY_VIOLATION_WINNER" && looksBenignDangerNote(out.DangerNote) {
			out.DangerNote = alert.Summary + " " + out.DangerNote
			break
		}
	}

	// 3. Validate trade IDs and sync WorkedItems / DidntItems titles.
	for i := range out.WorkedItems {
		item := &out.WorkedItems[i]
		if err := checkOptionalTradeID(&item.TradeID, prep.AllowedTradeIDs); err != nil {
			return err
		}
	}
	for i := range out.DidntItems {
		item := &out.DidntItems[i]
		if err := checkOptionalTradeID(&item.TradeID, prep.AllowedTradeIDs); err != nil {
			return err
		}
	}

	// 4. 14-Day Commitment Reconciliation Guardrail: ensure violated commitments are surfaced!
	if len(prep.Pack.ViolatedLessonCommitments) > 0 {
		v := prep.Pack.ViolatedLessonCommitments[0]
		if !strings.Contains(out.DangerNote, v.TradingDay) && !strings.Contains(out.DangerNote, "立规") && !strings.Contains(out.DangerNote, "违背") && !strings.Contains(out.DangerNote, v.Title) {
			out.DangerNote = fmt.Sprintf("【立规再犯警示：%s 刚立下『%s』，今日在 %s 再次违背（%s）】%s",
				v.TradingDay, v.Title, strings.Join(v.ViolatingTradeIDs, ","), v.ViolationReason, out.DangerNote)
		}
		hasMarkedViolation := false
		for _, item := range out.DidntItems {
			if item.ViolatedLessonDay != nil && *item.ViolatedLessonDay != "" {
				hasMarkedViolation = true
				break
			}
		}
		if !hasMarkedViolation {
			dayCopy := v.TradingDay
			var tidPtr *string
			if len(v.ViolatingTradeIDs) > 0 && prep.AllowedTradeIDs[v.ViolatingTradeIDs[0]] {
				tCopy := v.ViolatingTradeIDs[0]
				tidPtr = &tCopy
			}
			out.DidntItems = append([]StructuredPoint{{
				Title:             fmt.Sprintf("明知故犯 %s 所立铁律：%s", v.TradingDay, v.Title),
				Detail:            v.ViolationReason,
				TradeID:           tidPtr,
				ViolatedLessonDay: &dayCopy,
			}}, out.DidntItems...)
		}
	}

	if out.WorkedItems == nil {
		out.WorkedItems = []StructuredPoint{}
	}
	if out.DidntItems == nil {
		out.DidntItems = []StructuredPoint{}
	}
	out.WhatWorkedTitles = extractPointTitles(out.WorkedItems, out.WhatWorkedTitles)
	out.WhatDidntTitles = extractPointTitles(out.DidntItems, out.WhatDidntTitles)

	// 5. Validate Lessons (reject pure platitudes & enforce formula/trigger-action clarity).
	validLessons := make([]FormulaLesson, 0, len(out.Lessons))
	for i := range out.Lessons {
		l := out.Lessons[i]
		if err := checkOptionalTradeID(&l.TradeID, prep.AllowedTradeIDs); err != nil {
			return err
		}
		if strings.TrimSpace(l.Title) == "" || strings.TrimSpace(l.Action) == "" {
			continue
		}
		if isPurePlatitude(l.Action) && strings.TrimSpace(l.Formula) == "" {
			continue
		}
		if !strings.Contains(l.Action, "→") && !strings.Contains(l.Action, "->") && strings.TrimSpace(l.Trigger) != "" {
			l.Action = strings.TrimSpace(l.Trigger) + " → " + strings.TrimSpace(l.Action)
		}
		validLessons = append(validLessons, l)
	}
	out.Lessons = validLessons

	// 6. Validate PatternCard IDs strictly against candidate allowlist.
	var validMatches []MatchedPatternCard
	var linked []string
	for _, m := range out.MatchedPatternCards {
		pid := strings.TrimSpace(m.PatternID)
		if pid == "" {
			continue
		}
		if !prep.AllowedCardIDs[pid] {
			return fmt.Errorf("aicoach: model referenced unknown pattern_id %q", pid)
		}
		m.PatternID = pid
		validMatches = append(validMatches, m)
		linked = append(linked, pid)
	}
	for _, pid := range out.LinkedPatternIDs {
		pid = strings.TrimSpace(pid)
		if pid == "" {
			continue
		}
		if !prep.AllowedCardIDs[pid] {
			return fmt.Errorf("aicoach: model referenced unknown linked_pattern_id %q", pid)
		}
		linked = append(linked, pid)
	}
	out.MatchedPatternCards = validMatches
	out.LinkedPatternIDs = uniqueStrings(linked)
	if out.LinkedPatternIDs == nil {
		out.LinkedPatternIDs = []string{}
	}

	// 7. Validate ReflectionPrompts (facet: scale_in|mae|legs|notes + known trade_id).
	var validPrompts []ReflectionPrompt
	for _, rp := range out.ReflectionPrompts {
		tid := strings.TrimSpace(rp.TradeID)
		if tid == "" || !prep.AllowedTradeIDs[tid] {
			return fmt.Errorf("aicoach: reflection_prompt referenced unknown or empty trade_id %q", rp.TradeID)
		}
		if !slices.Contains(ValidReflectionFacets, rp.Facet) {
			return fmt.Errorf("aicoach: reflection_prompt has invalid facet %q (expected scale_in|mae|legs|notes)", rp.Facet)
		}
		if strings.TrimSpace(rp.Question) == "" {
			continue
		}
		rp.TradeID = tid
		validPrompts = append(validPrompts, rp)
	}
	if len(validPrompts) > 3 {
		validPrompts = validPrompts[:3]
	}
	if validPrompts == nil {
		validPrompts = []ReflectionPrompt{}
	}
	out.ReflectionPrompts = validPrompts
	return nil
}

func validateAndSanitizeExecution(out *ExecutionDisciplineOutput, prep PreparedEvidence) error {
	if len(out.ExecutionNotes) == 0 {
		return fmt.Errorf("aicoach: EXECUTION_DISCIPLINE returned empty execution_notes")
	}
	seenDims := map[ExecutionDimensionKey]bool{}
	for i := range out.ExecutionNotes {
		n := &out.ExecutionNotes[i]
		if err := checkOptionalTradeID(&n.TradeID, prep.AllowedTradeIDs); err != nil {
			return err
		}
		if strings.TrimSpace(n.Comment) == "" {
			return fmt.Errorf("aicoach: execution_note comment must not be empty")
		}
		if n.DimensionKey == "" {
			n.DimensionKey = inferExecutionDim(n.Category, i)
		}
		canonicalCat, ok := CanonicalExecutionCategories[n.DimensionKey]
		if !ok {
			return fmt.Errorf("aicoach: invalid execution dimension_key %q", n.DimensionKey)
		}
		if strings.TrimSpace(n.Category) == "" {
			n.Category = canonicalCat
		}
		if !slices.Contains([]string{"GOOD", "WARN", "DANGER", "NEUTRAL"}, n.Tone) {
			n.Tone = "NEUTRAL"
		}
		seenDims[n.DimensionKey] = true
	}
	_ = seenDims
	return nil
}

func validateAndSanitizeKeyTrades(
	out *KeyTradesOutput,
	in DayEvidenceInput,
	prep PreparedEvidence,
	tagHints map[string]TradeTagSuggestion,
) error {
	hasExternalRef := in.SavedReview != nil &&
		(strings.TrimSpace(in.SavedReview.RefEnglishText) != "" || strings.TrimSpace(in.SavedReview.RefChineseTranslation) != "")

	tradeByID := make(map[string]ProjectedTradeEvidence, len(prep.Pack.Trades))
	for _, pt := range prep.Pack.Trades {
		tradeByID[pt.ID] = pt
	}

	for i := range out.KeyTrades {
		kt := &out.KeyTrades[i]
		kt.TradeID = strings.TrimSpace(kt.TradeID)
		pt, ok := tradeByID[kt.TradeID]
		if !ok {
			return fmt.Errorf("aicoach: key_trade referenced unknown trade_id %q", kt.TradeID)
		}
		if strings.TrimSpace(kt.ExperienceNotesMD) == "" || strings.TrimSpace(kt.LessonSummaryMD) == "" {
			return fmt.Errorf("aicoach: key_trade %q missing experience_notes_md or lesson_summary_md", kt.TradeID)
		}

		hasTradeChartText := prep.HasPhaseEvidence || strings.TrimSpace(pt.ReviewNotes) != "" ||
			len(pt.AttachmentCaptions) > 0 || len(pt.SetupTags) > 0 || pt.MarketCycle != ""

		// Filter closed vocabularies strictly.
		if !slices.Contains(StandardMarketCycles, kt.SuggestedMarketCycle) || !hasTradeChartText {
			kt.SuggestedMarketCycle = pt.MarketCycle
		}
		if !slices.Contains(StandardAlwaysIn, kt.SuggestedAlwaysIn) || !hasTradeChartText {
			kt.SuggestedAlwaysIn = pt.AlwaysIn
		}
		if hasTradeChartText {
			kt.SuggestedSetupTags = filterAllowedTags(kt.SuggestedSetupTags, StandardSetups)
		} else {
			kt.SuggestedSetupTags = slices.Clone(pt.SetupTags)
		}
		if kt.SuggestedSetupTags == nil {
			kt.SuggestedSetupTags = []string{}
		}

		mistakes := filterAllowedTags(kt.SuggestedMistakeTags, StandardMistakes)
		// Merge deterministic physical mistakes + Jev suggestions so objective errors are never dropped.
		if pt.AddedToLoser && !hasTagFold(mistakes, "Added to Loser") {
			mistakes = append(mistakes, "Added to Loser")
		}
		if pt.ImpulsiveReversal && !hasTagFold(mistakes, "Impulsive Reversal") {
			mistakes = append(mistakes, "Impulsive Reversal")
		}
		if pt.ExceedsSingleLossAtStop && !hasTagFold(mistakes, "Oversized") {
			mistakes = append(mistakes, "Oversized")
		}
		if hint, hasHint := tagHints[kt.TradeID]; hasHint && hint.Status == JevStatusApplied {
			if len(kt.SuggestedSetupTags) == 0 && len(hint.SetupTags) > 0 && hasTradeChartText {
				kt.SuggestedSetupTags = slices.Clone(hint.SetupTags)
			}
			if kt.SuggestedMarketCycle == "" && hint.MarketCycle != "" && hasTradeChartText {
				kt.SuggestedMarketCycle = hint.MarketCycle
			}
			for _, m := range hint.MistakeTags {
				if !hasTagFold(mistakes, m) {
					mistakes = append(mistakes, m)
				}
			}
		}
		if mistakes == nil {
			mistakes = []string{}
		}
		kt.SuggestedMistakeTags = mistakes

		if !slices.Contains([]string{"STRONG", "MEDIUM", "WEAK", "DOJI", ""}, kt.SuggestedSignalBarQuality) || !hasTradeChartText {
			kt.SuggestedSignalBarQuality = pt.SignalBarQuality
		}
		if !slices.Contains([]string{"STOP", "LIMIT", "MARKET", ""}, kt.SuggestedEntryOrderType) {
			kt.SuggestedEntryOrderType = pt.EntryOrderType
		}
		if !slices.Contains([]string{"TREND_FROM_OPEN", "OPEN_REVERSAL", "TRADING_RANGE_OPEN", "BREAKOUT_MODE", ""}, kt.SuggestedOpenType) || !hasTradeChartText {
			kt.SuggestedOpenType = pt.OpenType
		}
		if !hasExternalRef {
			kt.SuggestedRefAligned = nil
		}
		if !slices.Contains([]string{"ON_PLAN", "PARTIAL", "OFF_PLAN"}, kt.SuggestedPlanAdherence) {
			kt.SuggestedPlanAdherence = "PARTIAL"
		}
		if !slices.Contains([]string{"A", "B", "C", "F"}, kt.SuggestedGrade) {
			kt.SuggestedGrade = "B"
		}

		var validCards []string
		for _, pid := range kt.MatchedPatternIDs {
			pid = strings.TrimSpace(pid)
			if pid == "" {
				continue
			}
			if !prep.AllowedCardIDs[pid] {
				return fmt.Errorf("aicoach: key_trade %q referenced unknown pattern_id %q", kt.TradeID, pid)
			}
			validCards = append(validCards, pid)
		}
		kt.MatchedPatternIDs = uniqueStrings(validCards)
		if kt.MatchedPatternIDs == nil {
			kt.MatchedPatternIDs = []string{}
		}
	}
	return nil
}

func checkOptionalTradeID(ptr **string, allowed map[string]bool) error {
	if *ptr == nil {
		return nil
	}
	trimmed := strings.TrimSpace(**ptr)
	if trimmed == "" || strings.EqualFold(trimmed, "null") || strings.EqualFold(trimmed, "none") {
		*ptr = nil
		return nil
	}
	if !allowed[trimmed] {
		return fmt.Errorf("aicoach: model referenced unknown trade_id %q", trimmed)
	}
	*ptr = &trimmed
	return nil
}

func extractPointTitles(items []StructuredPoint, fallback []string) []string {
	if len(items) > 0 {
		out := make([]string, 0, len(items))
		for _, it := range items {
			label := strings.TrimSpace(it.Title)
			if label == "" {
				label = strings.TrimSpace(it.Detail)
			}
			if label != "" {
				out = append(out, label)
			}
		}
		return out
	}
	if fallback != nil {
		return fallback
	}
	return []string{}
}

func inferExecutionDim(category string, idx int) ExecutionDimensionKey {
	low := strings.ToLower(category)
	switch {
	case containsAny(low, "结构", "入场", "时机", "entry", "context"):
		return ExecDimEntryContext
	case containsAny(low, "仓位", "止损匹配", "加仓", "手数", "position", "sizing"):
		return ExecDimPositionSizing
	case containsAny(low, "出场", "利润", "回吐", "mae", "mfe", "exit"):
		return ExecDimExitManagement
	case containsAny(low, "反手", "节奏", "连亏", "频", "cadence"):
		return ExecDimCadenceDiscipline
	default:
		order := []ExecutionDimensionKey{ExecDimEntryContext, ExecDimPositionSizing, ExecDimExitManagement, ExecDimCadenceDiscipline}
		return order[idx%len(order)]
	}
}

func filterAllowedTags(in []string, allowed []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, raw := range in {
		trimmed := strings.TrimSpace(raw)
		for _, canonical := range allowed {
			if strings.EqualFold(trimmed, canonical) || strings.HasPrefix(strings.ToLower(trimmed), strings.ToLower(canonical)+" /") {
				if !seen[canonical] {
					seen[canonical] = true
					out = append(out, canonical)
				}
				break
			}
		}
	}
	return out
}

func uniqueValidIDs(ids []string, allowed map[string]bool) []string {
	var out []string
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id != "" && allowed[id] && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func looksBenignDangerNote(s string) bool {
	low := strings.TrimSpace(s)
	return containsAny(low, "暂无明确发现", "暂无风险", "无明显风险", "无违规", "风控完全合规") &&
		!containsAny(low, "超", "越界", "偏高", "警告", "隐患", "加仓")
}

func scrubZenBundleStrings(ov *OverviewConclusionOutput, ex *ExecutionDisciplineOutput, kt *KeyTradesOutput) {
	if ov != nil {
		ov.GradeComment = SanitizeZenFreeText(ov.GradeComment)
		ov.ExecutiveSummary = SanitizeZenFreeText(ov.ExecutiveSummary)
		ov.EdgeNote = SanitizeZenFreeText(ov.EdgeNote)
		ov.DangerNote = SanitizeZenFreeText(ov.DangerNote)
		ov.ExecutionHeadline = SanitizeZenFreeText(ov.ExecutionHeadline)
		for i := range ov.QualitativePills {
			ov.QualitativePills[i] = SanitizeZenFreeText(ov.QualitativePills[i])
		}
		for i := range ov.MarketPhases {
			ov.MarketPhases[i].Title = SanitizeZenFreeText(ov.MarketPhases[i].Title)
			ov.MarketPhases[i].Narrative = SanitizeZenFreeText(ov.MarketPhases[i].Narrative)
			ov.MarketPhases[i].MeasuredMoveTarget = nil
		}
		for i := range ov.WorkedItems {
			ov.WorkedItems[i].Title = SanitizeZenFreeText(ov.WorkedItems[i].Title)
			ov.WorkedItems[i].Detail = SanitizeZenFreeText(ov.WorkedItems[i].Detail)
		}
		for i := range ov.DidntItems {
			ov.DidntItems[i].Title = SanitizeZenFreeText(ov.DidntItems[i].Title)
			ov.DidntItems[i].Detail = SanitizeZenFreeText(ov.DidntItems[i].Detail)
		}
		for i := range ov.WhatWorkedTitles {
			ov.WhatWorkedTitles[i] = SanitizeZenFreeText(ov.WhatWorkedTitles[i])
		}
		for i := range ov.WhatDidntTitles {
			ov.WhatDidntTitles[i] = SanitizeZenFreeText(ov.WhatDidntTitles[i])
		}
		for i := range ov.Lessons {
			ov.Lessons[i].Title = SanitizeZenFreeText(ov.Lessons[i].Title)
			ov.Lessons[i].Trigger = SanitizeZenFreeText(ov.Lessons[i].Trigger)
			ov.Lessons[i].Action = SanitizeZenFreeText(ov.Lessons[i].Action)
			ov.Lessons[i].Formula = SanitizeZenFreeText(ov.Lessons[i].Formula)
		}
		for i := range ov.ReflectionPrompts {
			ov.ReflectionPrompts[i].Question = SanitizeZenFreeText(ov.ReflectionPrompts[i].Question)
			ov.ReflectionPrompts[i].Why = SanitizeZenFreeText(ov.ReflectionPrompts[i].Why)
		}
	}
	if ex != nil {
		for i := range ex.ExecutionNotes {
			ex.ExecutionNotes[i].Comment = SanitizeZenFreeText(ex.ExecutionNotes[i].Comment)
		}
		ex.RedLineVerdict = SanitizeZenFreeText(ex.RedLineVerdict)
		ex.RepeatOffenseSummary = SanitizeZenFreeText(ex.RepeatOffenseSummary)
	}
	if kt != nil {
		for i := range kt.KeyTrades {
			kt.KeyTrades[i].ExperienceNotesMD = SanitizeZenFreeText(kt.KeyTrades[i].ExperienceNotesMD)
			kt.KeyTrades[i].LessonSummaryMD = SanitizeZenFreeText(kt.KeyTrades[i].LessonSummaryMD)
			kt.KeyTrades[i].ProcessVsOutcomeNote = SanitizeZenFreeText(kt.KeyTrades[i].ProcessVsOutcomeNote)
		}
	}
}
