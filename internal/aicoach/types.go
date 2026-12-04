package aicoach

import (
	"context"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/macrocal"
)

// EntryChecklistMarker separates trade review prose from preserved pre-entry checklist state.
const EntryChecklistMarker = "<!-- entry-checklist -->"

// UnverifiedNumericBadge is appended immediately after any numeric chip not backed by the ledger EvidencePack.
const UnverifiedNumericBadge = "[未经账本核实]"

// Completer executes a structured JSON chat completion against the configured main LLM.
type Completer interface {
	CompleteJSON(ctx context.Context, systemPrompt, userJSON string, maxTokens int) (string, error)
}

// CompleterFunc adapts an ordinary function into a Completer.
type CompleterFunc func(ctx context.Context, systemPrompt, userJSON string, maxTokens int) (string, error)

func (f CompleterFunc) CompleteJSON(ctx context.Context, systemPrompt, userJSON string, maxTokens int) (string, error) {
	return f(ctx, systemPrompt, userJSON, maxTokens)
}

// JevQuestionType identifies a TypeSafe System One (/v1/systemone) primitive.
type JevQuestionType string

const (
	JevTypeChoice JevQuestionType = "choice"
	JevTypeNoul   JevQuestionType = "noul"
)

// JevQuestion models a single question in a TypeSafe /v1/systemone request.
// For Choice, Criteria maps each allowed option key to its behavioral definition.
// For Noul, Criteria optionally maps "true" and "false" to explicit decision boundaries.
type JevQuestion struct {
	Type         JevQuestionType   `json:"type"`
	Instructions any               `json:"instructions"`
	Criteria     map[string]string `json:"criteria,omitempty"`
}

// JevAnswer models a single answer returned under a question's key from TypeSafe /v1/systemone.
type JevAnswer struct {
	Type          JevQuestionType    `json:"type"`
	Choice        string             `json:"choice,omitempty"`
	Confidence    float64            `json:"confidence,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
	Noul          float64            `json:"noul,omitempty"`
}

// JevClient evaluates one or more independent System One judgments over a shared state object.
type JevClient interface {
	Evaluate(ctx context.Context, state any, questions map[string]JevQuestion) (map[string]JevAnswer, error)
}

// JevClientFunc adapts an ordinary function into a JevClient.
type JevClientFunc func(ctx context.Context, state any, questions map[string]JevQuestion) (map[string]JevAnswer, error)

func (f JevClientFunc) Evaluate(ctx context.Context, state any, questions map[string]JevQuestion) (map[string]JevAnswer, error) {
	return f(ctx, state, questions)
}

// JevEvaluationStatus records whether pluggable Jev ran, was unconfigured, or degraded gracefully.
type JevEvaluationStatus string

const (
	JevStatusUnconfigured JevEvaluationStatus = "UNCONFIGURED"
	JevStatusApplied      JevEvaluationStatus = "APPLIED"
	JevStatusDegraded     JevEvaluationStatus = "DEGRADED"
)

// Chapter identifies a parallelizable section of the daily journal AI diagnosis.
type Chapter string

const (
	ChapterOverviewConclusion  Chapter = "OVERVIEW_CONCLUSION"
	ChapterExecutionDiscipline Chapter = "EXECUTION_DISCIPLINE"
	ChapterKeyTrades           Chapter = "KEY_TRADES"
	ChapterFull                Chapter = "FULL"
)

// ReflectionFacet anchors a reflection prompt to a specific interactive sub-panel of a trade row.
type ReflectionFacet string

const (
	FacetScaleIn ReflectionFacet = "scale_in"
	FacetMAE     ReflectionFacet = "mae"
	FacetLegs    ReflectionFacet = "legs"
	FacetNotes   ReflectionFacet = "notes"
)

// ExecutionDimensionKey names the 4 canonical execution review slots in section 03 EXECUTION.
type ExecutionDimensionKey string

const (
	ExecDimEntryContext      ExecutionDimensionKey = "ENTRY_CONTEXT"
	ExecDimPositionSizing    ExecutionDimensionKey = "POSITION_SIZING"
	ExecDimExitManagement    ExecutionDimensionKey = "EXIT_MANAGEMENT"
	ExecDimCadenceDiscipline ExecutionDimensionKey = "CADENCE_DISCIPLINE"
)

var (
	StandardMarketCycles = []string{
		"Breakout",
		"Tight Channel",
		"Broad Channel",
		"Trading Range",
		"Reversal",
	}

	StandardAlwaysIn = []string{
		"Always In Long",
		"Always In Short",
		"Neutral",
	}

	StandardSetups = []string{
		"H1",
		"H2",
		"L1",
		"L2",
		"Second Entry",
		"Wedge",
		"Double Top/Bottom",
		"Failed Breakout",
		"Breakout Pullback",
		"Final Flag",
		"Major Trend Reversal",
		"S/R Reversal",
		"Opening Reversal",
		"Prior H/L",
	}

	StandardMistakes = []string{
		"Added to Loser",
		"Wrong Context",
		"Early Exit",
		"Revenge Trade",
		"Chasing",
		"Oversized",
		"Moved Stop",
		"Impulsive Reversal",
		"Late Entry",
		"No Stop",
		"No Setup",
	}

	ValidReflectionFacets = []ReflectionFacet{
		FacetScaleIn,
		FacetMAE,
		FacetLegs,
		FacetNotes,
	}

	CanonicalExecutionCategories = map[ExecutionDimensionKey]string{
		ExecDimEntryContext:      "结构识别与入场时机",
		ExecDimPositionSizing:    "仓位与名义止损匹配",
		ExecDimExitManagement:    "出场与利润保护",
		ExecDimCadenceDiscipline: "止损后的反手与交易节奏",
	}
)

// LegInput supplies a single execution fill leg for deterministic physical analysis.
type LegInput struct {
	ID         string           `json:"id"`
	ExecutedAt time.Time        `json:"executed_at"`
	Action     string           `json:"action"` // BUY | SELL
	Qty        decimal.Decimal  `json:"qty"`
	Price      decimal.Decimal  `json:"price"`
	Fee        *decimal.Decimal `json:"fee,omitempty"`
	LegNote    string           `json:"leg_note,omitempty"`
}

// TradeEvidenceInput carries raw single-trade ledger facts from SQLite.
type TradeEvidenceInput struct {
	CloseOutcome       c.CloseOutcome   `json:"close_outcome"`
	ID                 string           `json:"id"`
	Ordinal            int              `json:"ordinal"`
	Symbol             string           `json:"symbol"`
	Direction          string           `json:"direction"`   // LONG | SHORT
	TradeStyle         string           `json:"trade_style"` // SWING | SCALP
	OpenedAt           time.Time        `json:"opened_at"`
	ClosedAt           *time.Time       `json:"closed_at,omitempty"`
	TotalQty           *decimal.Decimal `json:"total_qty,omitempty"`
	MultiplierSnapshot decimal.Decimal  `json:"multiplier_snapshot"`
	TickSize           *decimal.Decimal `json:"tick_size,omitempty"`
	AvgEntryPrice      *decimal.Decimal `json:"avg_entry_price,omitempty"`
	AvgExitPrice       *decimal.Decimal `json:"avg_exit_price,omitempty"`
	InitialStopPrice   *decimal.Decimal `json:"initial_stop_price,omitempty"`
	TargetPrice        *decimal.Decimal `json:"target_price,omitempty"`
	GrossPnL           *decimal.Decimal `json:"gross_pnl,omitempty"`
	TotalFees          decimal.Decimal  `json:"total_fees"`
	NetPnL             decimal.Decimal  `json:"net_pnl"`
	InitialRisk1R      *decimal.Decimal `json:"initial_risk_1r,omitempty"`
	PlannedR           *decimal.Decimal `json:"planned_r,omitempty"`
	RealizedR          *decimal.Decimal `json:"realized_r,omitempty"`
	MAEPrice           *decimal.Decimal `json:"mae_price,omitempty"`
	MFEPrice           *decimal.Decimal `json:"mfe_price,omitempty"`
	MAER               *decimal.Decimal `json:"mae_r,omitempty"`
	MFER               *decimal.Decimal `json:"mfe_r,omitempty"`
	MarketCycle        string           `json:"market_cycle,omitempty"`
	AlwaysIn           string           `json:"always_in,omitempty"`
	SetupTags          []string         `json:"setup_tags,omitempty"`
	MistakeTags        []string         `json:"mistake_tags,omitempty"`
	SignalBarQuality   string           `json:"signal_bar_quality,omitempty"`
	EntryOrderType     string           `json:"entry_order_type,omitempty"`
	OpenType           string           `json:"open_type,omitempty"`
	RefAligned         *bool            `json:"ref_aligned,omitempty"`
	PlanAdherence      string           `json:"plan_adherence,omitempty"`
	Grade              string           `json:"grade,omitempty"`
	NotesMD            string           `json:"notes_md,omitempty"`
	LessonSummaryMD    string           `json:"lesson_summary_md,omitempty"`
	AttachmentCount    int              `json:"attachment_count"`
	AttachmentCaptions []string         `json:"attachment_captions,omitempty"`
	Executions         []LegInput       `json:"executions,omitempty"`
}

// RedLineEvidenceInput captures one of the 6 hard discipline red lines.
type RedLineEvidenceInput struct {
	Key       string           `json:"key"`
	Enabled   bool             `json:"enabled"`
	UnitKind  string           `json:"unit_kind"` // money | qty | pct | count
	Threshold decimal.Decimal  `json:"threshold"`
	Actual    decimal.Decimal  `json:"actual"`
	RatioPct  *decimal.Decimal `json:"ratio_pct,omitempty"`
	Status    string           `json:"status"` // DISABLED | OK | WARNING | BREACHED
	TradeIDs  []string         `json:"trade_ids,omitempty"`
}

// RecentDayRollup summarizes one recent trading day in the 5-day SQL lookback.
type RecentDayRollup struct {
	TradingDay string           `json:"trading_day"`
	Grade      string           `json:"grade"`
	TradeCount int              `json:"trade_count"`
	NetPnL     decimal.Decimal  `json:"net_pnl"`
	RealizedR  *decimal.Decimal `json:"realized_r,omitempty"`
	WinRatePct *decimal.Decimal `json:"win_rate_pct,omitempty"`
}

// HabitTrend20D summarizes the 20-day execution & discipline trajectory computed in SQL.
type HabitTrend20D struct {
	ObservedDays          int              `json:"observed_days"`
	DisciplinedDays       int              `json:"disciplined_days"`
	ViolatedDays          int              `json:"violated_days"`
	ComplianceSlopePct    *decimal.Decimal `json:"compliance_slope_pct,omitempty"` // Positive = improving, negative = slipping
	EarlyHalfCompliance   *decimal.Decimal `json:"early_half_compliance,omitempty"`
	RecentHalfCompliance  *decimal.Decimal `json:"recent_half_compliance,omitempty"`
	TopBreachedRedLineKey string           `json:"top_breached_red_line_key,omitempty"`
}

// MistakeRecurrence10D summarizes how often a mistake recurred across the past 10 trading days.
type MistakeRecurrence10D struct {
	Tag             string `json:"tag"`
	DaysWithMistake int    `json:"days_with_mistake"`
	WindowDays      int    `json:"window_days"`
	TodayCount      int    `json:"today_count"`
}

// RecentLessonCommitment represents a Trading Lesson authored by the trader in the past 14 days.
type RecentLessonCommitment struct {
	TradingDay        string   `json:"trading_day"`
	Title             string   `json:"title"`
	Action            string   `json:"action"`
	TradeID           string   `json:"trade_id,omitempty"`
	ViolatedToday     bool     `json:"violated_today,omitempty"`
	ViolatingTradeIDs []string `json:"violating_trade_ids,omitempty"`
	ViolationReason   string   `json:"violation_reason,omitempty"`
}

// PatternCardCandidate represents a local Al Brooks pattern card eligible for matching.
type PatternCardCandidate struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Category       string `json:"category"`
	Summary        string `json:"summary"`
	BookName       string `json:"book_name,omitempty"`
	ChapterRef     string `json:"chapter_ref,omitempty"`
	PrintPage      string `json:"print_page,omitempty"`
	PDFPage        string `json:"pdf_page,omitempty"`
	IsBookExplicit bool   `json:"is_book_explicit"`
}

// RAGCandidate represents a retrieved memory or external passage prior to Jev security/relevance reranking.
type RAGCandidate struct {
	ID         string  `json:"id"`
	Kind       string  `json:"kind"` // BOOK_NOTE | EPISODE | HABIT_TREND | EXTERNAL_REF
	Title      string  `json:"title"`
	Content    string  `json:"content"`
	SourceMeta string  `json:"source_meta,omitempty"`
	RRFScore   float64 `json:"rrf_score"`
}

// MarketPhaseItem represents one chronological market phase on section 01 OVERVIEW.
type MarketPhaseItem struct {
	Title              string  `json:"title"`
	StartTime          *string `json:"start_time,omitempty"`
	EndTime            *string `json:"end_time,omitempty"`
	FirstBar           *int    `json:"first_bar,omitempty"`
	LastBar            *int    `json:"last_bar,omitempty"`
	Narrative          string  `json:"narrative"`
	Bias               *string `json:"bias,omitempty"`
	MeasuredMoveTarget *string `json:"measured_move_target,omitempty"`
}

// SavedDailyReviewInput carries any existing user-authored daily review fields.
type SavedDailyReviewInput struct {
	DailyGrade            string            `json:"daily_grade,omitempty"`
	GradeComment          string            `json:"grade_comment,omitempty"`
	ExecutiveSummary      string            `json:"executive_summary,omitempty"`
	EdgeNote              string            `json:"edge_note,omitempty"`
	DangerNote            string            `json:"danger_note,omitempty"`
	MarketPhases          []MarketPhaseItem `json:"market_phases,omitempty"`
	RefSourceTitle        string            `json:"ref_source_title,omitempty"`
	RefEnglishText        string            `json:"ref_english_text,omitempty"`
	RefChineseTranslation string            `json:"ref_chinese_translation,omitempty"`
	ScratchpadMD          string            `json:"scratchpad_md,omitempty"`
}

// DayEvidenceInput aggregates all Stage-1 deterministic inputs for diagnosing a trading day.
type DayEvidenceInput struct {
	WorkbookID            string                   `json:"workbook_id"`
	TradingDay            string                   `json:"trading_day"`
	ZenMode               bool                     `json:"zen_mode"`
	NetPnL                decimal.Decimal          `json:"net_pnl"`
	RealizedR             *decimal.Decimal         `json:"realized_r,omitempty"`
	WinRatePct            *decimal.Decimal         `json:"win_rate_pct,omitempty"`
	DeepestNetLoss        decimal.Decimal          `json:"deepest_net_loss"`
	ComplianceRatePct     *decimal.Decimal         `json:"compliance_rate_pct,omitempty"`
	SuggestedGrade        string                   `json:"suggested_grade"`
	Trades                []TradeEvidenceInput     `json:"trades"`
	RedLines              []RedLineEvidenceInput   `json:"red_lines"`
	Recent5Days           []RecentDayRollup        `json:"recent_5_days,omitempty"`
	HabitTrend20D         *HabitTrend20D           `json:"habit_trend_20d,omitempty"`
	MistakeRecurrences10D []MistakeRecurrence10D   `json:"mistake_recurrences_10d,omitempty"`
	RecentLessons14D      []RecentLessonCommitment `json:"recent_lessons_14d,omitempty"`
	PatternCards          []PatternCardCandidate   `json:"pattern_cards,omitempty"`
	RAGCandidates         []RAGCandidate           `json:"rag_candidates,omitempty"`
	MacroEvents           []macrocal.Event         `json:"macro_events,omitempty"`
	SavedReview           *SavedDailyReviewInput   `json:"saved_review,omitempty"`
}

// StructuredPoint represents an anchored item in What Worked or What Didn't.
type StructuredPoint struct {
	Title             string  `json:"title"`
	Detail            string  `json:"detail"`
	TradeID           *string `json:"trade_id,omitempty"`
	ViolatedLessonDay *string `json:"violated_lesson_day,omitempty"`
}

// FormulaLesson represents an executable Trading Lesson rule ("Trigger -> Quantifiable Action/Formula").
type FormulaLesson struct {
	Title   string  `json:"title"`
	Trigger string  `json:"trigger,omitempty"`
	Action  string  `json:"action"`
	Formula string  `json:"formula,omitempty"`
	TradeID *string `json:"trade_id,omitempty"`
}

// ReflectionPrompt represents one of the 2–3 deep post-market reflection questions in section 05 REVIEW.
type ReflectionPrompt struct {
	Question string          `json:"question"`
	Why      string          `json:"why,omitempty"`
	TradeID  string          `json:"trade_id"`
	Facet    ReflectionFacet `json:"facet"`
}

// MatchedPatternCard links a local Al Brooks pattern card with explicit book vs inference attribution.
type MatchedPatternCard struct {
	PatternID          string `json:"pattern_id"`
	RelevanceNote      string `json:"relevance_note"`
	BookExplicitAspect string `json:"book_explicit_aspect,omitempty"`
	TraderInference    string `json:"trader_inference,omitempty"`
}

// ExecutionDimensionNote represents one of the 4 keyed execution review cards in section 03 EXECUTION.
type ExecutionDimensionNote struct {
	DimensionKey ExecutionDimensionKey `json:"dimension_key"`
	Category     string                `json:"category"`
	Tone         string                `json:"tone"` // GOOD | WARN | DANGER | NEUTRAL
	Comment      string                `json:"comment"`
	TradeID      *string               `json:"trade_id,omitempty"`
}

// KeyTradeDraft represents the AI coach's draft for a single key trade in section 02 KEY TRADES.
type KeyTradeDraft struct {
	TradeID                   string   `json:"trade_id"`
	ExperienceNotesMD         string   `json:"experience_notes_md"`
	LessonSummaryMD           string   `json:"lesson_summary_md"`
	ProcessVsOutcomeNote      string   `json:"process_vs_outcome_note,omitempty"`
	SuggestedMarketCycle      string   `json:"suggested_market_cycle,omitempty"`
	SuggestedAlwaysIn         string   `json:"suggested_always_in,omitempty"`
	SuggestedSetupTags        []string `json:"suggested_setup_tags,omitempty"`
	SuggestedMistakeTags      []string `json:"suggested_mistake_tags,omitempty"`
	SuggestedSignalBarQuality string   `json:"suggested_signal_bar_quality,omitempty"`
	SuggestedEntryOrderType   string   `json:"suggested_entry_order_type,omitempty"`
	SuggestedOpenType         string   `json:"suggested_open_type,omitempty"`
	SuggestedRefAligned       *bool    `json:"suggested_ref_aligned,omitempty"`
	SuggestedPlanAdherence    string   `json:"suggested_plan_adherence,omitempty"`
	SuggestedGrade            string   `json:"suggested_grade,omitempty"`
	MatchedPatternIDs         []string `json:"matched_pattern_ids,omitempty"`
}

// OverviewConclusionOutput is the output of ChapterOverviewConclusion.
type OverviewConclusionOutput struct {
	SuggestedDailyGrade              string               `json:"suggested_daily_grade"`
	GradeComment                     string               `json:"grade_comment"`
	ExecutiveSummary                 string               `json:"executive_summary"`
	EdgeNote                         string               `json:"edge_note"`
	DangerNote                       string               `json:"danger_note"`
	ExecutionHeadline                string               `json:"execution_headline,omitempty"`
	QualitativePills                 []string             `json:"qualitative_pills,omitempty"`
	MarketPhases                     []MarketPhaseItem    `json:"market_phases"`
	MarketPhasesInsufficientEvidence bool                 `json:"market_phases_insufficient_evidence"`
	WorkedItems                      []StructuredPoint    `json:"worked_items"`
	DidntItems                       []StructuredPoint    `json:"didnt_items"`
	WhatWorkedTitles                 []string             `json:"what_worked"`
	WhatDidntTitles                  []string             `json:"what_didnt"`
	Lessons                          []FormulaLesson      `json:"lessons"`
	MatchedPatternCards              []MatchedPatternCard `json:"matched_pattern_cards,omitempty"`
	LinkedPatternIDs                 []string             `json:"linked_pattern_ids"`
	ReflectionPrompts                []ReflectionPrompt   `json:"reflection_prompts"`
}

// ExecutionDisciplineOutput is the output of ChapterExecutionDiscipline.
type ExecutionDisciplineOutput struct {
	ExecutionNotes       []ExecutionDimensionNote `json:"execution_notes"`
	RedLineVerdict       string                   `json:"red_line_verdict"`
	RepeatOffenseSummary string                   `json:"repeat_offense_summary,omitempty"`
}

// KeyTradesOutput is the output of ChapterKeyTrades.
type KeyTradesOutput struct {
	KeyTrades []KeyTradeDraft `json:"key_trades"`
}

// DayDiagnosisBundle merges all three parallel chapters plus provenance metadata.
type DayDiagnosisBundle struct {
	OverviewConclusionOutput
	ExecutionDisciplineOutput
	KeyTradesOutput
	EvidenceHash      string              `json:"evidence_hash"`
	ZenRedacted       bool                `json:"zen_redacted"`
	JevStatus         JevEvaluationStatus `json:"jev_status"`
	JevDegradedReason string              `json:"jev_degraded_reason,omitempty"`
	UnverifiedCount   int                 `json:"unverified_count"`
}
