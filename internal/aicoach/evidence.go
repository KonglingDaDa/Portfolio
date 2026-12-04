package aicoach

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode"
	"unicode/utf8"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/macrocal"
)

var coachEastern = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.FixedZone("EST", -5*3600)
	}
	return loc
}()

// EvidencePack is the JSON wire representation sent to the LLM.
// When ZenRedacted is true, every pointer for dollar amounts, prices, contract sizes,
// multipliers, and monetary thresholds is nil (omitted from JSON) and all free text is scrubbed.
type EvidencePack struct {
	TradingDay                 string                      `json:"trading_day"`
	ZenRedacted                bool                        `json:"zen_redacted"`
	MarketPhasesEvidenceReady  bool                        `json:"market_phases_evidence_ready"`
	TradeCount                 int                         `json:"trade_count"`
	SuggestedGrade             string                      `json:"suggested_grade"`
	NetPnLUSD                  *string                     `json:"net_pnl_usd,omitempty"`
	RealizedR                  *string                     `json:"realized_r,omitempty"`
	WinRatePct                 *string                     `json:"win_rate_pct,omitempty"`
	DeepestNetLossUSD          *string                     `json:"deepest_net_loss_usd,omitempty"`
	ComplianceRatePct          *string                     `json:"compliance_rate_pct,omitempty"`
	PositionSizingFormulas     map[string]string           `json:"position_sizing_formulas,omitempty"`
	MacroEvents                []macrocal.Event            `json:"macro_events,omitempty"`
	Trades                     []ProjectedTradeEvidence    `json:"trades"`
	KeyTradeIDs                []string                    `json:"key_trade_ids"`
	RedLines                   []ProjectedRedLine          `json:"red_lines"`
	Recent5Days                []ProjectedRecentDay        `json:"recent_5_days,omitempty"`
	HabitTrend20D              *ProjectedHabitTrend20D     `json:"habit_trend_20d,omitempty"`
	MistakeRecurrences10D      []MistakeRecurrence10D      `json:"mistake_recurrences_10d,omitempty"`
	RecentLessons14D           []ProjectedLessonCommitment `json:"recent_lessons_14d,omitempty"`
	ViolatedLessonCommitments  []ProjectedLessonCommitment `json:"violated_lesson_commitments,omitempty"`
	AntiHindsightAlerts        []AntiHindsightAlert        `json:"anti_hindsight_alerts,omitempty"`
	CandidatePatternCards      []PatternCardCandidate      `json:"candidate_pattern_cards,omitempty"`
	RetrievedKnowledgeSnippets []ProjectedRAGSnippet       `json:"retrieved_knowledge_snippets,omitempty"`
	SavedReview                *ProjectedSavedReview       `json:"saved_review,omitempty"`
}

// ProjectedTradeEvidence holds privacy-projected single-trade facts and computed physics.
type ProjectedTradeEvidence struct {
	CloseOutcome                    c.CloseOutcome `json:"close_outcome"`
	ID                              string         `json:"id"`
	Ordinal                         int            `json:"ordinal"`
	Symbol                          string         `json:"symbol"`
	Direction                       string         `json:"direction"`
	TradeStyle                      string         `json:"trade_style"`
	OpenedAtET                      string         `json:"opened_at_et"`
	ClosedAtET                      string         `json:"closed_at_et,omitempty"`
	Session                         string         `json:"session"`
	HoldMinutes                     *string        `json:"hold_minutes,omitempty"`
	HoldBucket                      string         `json:"hold_bucket,omitempty"`
	TotalQty                        *string        `json:"total_qty,omitempty"`
	MaxNetPositionQty               *string        `json:"max_net_position_qty,omitempty"`
	Multiplier                      *string        `json:"multiplier,omitempty"`
	AvgEntryPrice                   *string        `json:"avg_entry_price,omitempty"`
	AvgExitPrice                    *string        `json:"avg_exit_price,omitempty"`
	InitialStopPrice                *string        `json:"initial_stop_price,omitempty"`
	TargetPrice                     *string        `json:"target_price,omitempty"`
	GrossPnLUSD                     *string        `json:"gross_pnl_usd,omitempty"`
	TotalFeesUSD                    *string        `json:"total_fees_usd,omitempty"`
	NetPnLUSD                       *string        `json:"net_pnl_usd,omitempty"`
	InitialRisk1RUSD                *string        `json:"initial_risk_1r_usd,omitempty"`
	TheoreticalStopPoints           *string        `json:"theoretical_stop_points,omitempty"`
	TheoreticalStopLossUSD          *string        `json:"theoretical_stop_loss_usd,omitempty"`
	TheoreticalStopToSingleLimitPct *string        `json:"theoretical_stop_to_single_limit_pct,omitempty"`
	PlannedR                        *string        `json:"planned_r,omitempty"`
	RealizedR                       *string        `json:"realized_r,omitempty"`
	MAER                            *string        `json:"mae_r,omitempty"`
	MFER                            *string        `json:"mfe_r,omitempty"`
	CaptureRatioPct                 *string        `json:"capture_ratio_pct,omitempty"`
	OutcomeLabel                    string         `json:"outcome_label"` // WIN | LOSS | BREAKEVEN
	LegCount                        int            `json:"leg_count"`
	ScaleInCount                    int            `json:"scale_in_count"`
	ScaleOutCount                   int            `json:"scale_out_count"`
	FastestScaleInSec               *int           `json:"fastest_scale_in_sec,omitempty"`
	GapFromPrevCloseSec             *int           `json:"gap_from_prev_close_sec,omitempty"`
	AddedToLoser                    bool           `json:"added_to_loser"`
	ImpulsiveReversal               bool           `json:"impulsive_reversal"`
	ExceedsSingleLossAtStop         bool           `json:"exceeds_single_loss_at_stop"`
	OversizedOrViolatedWinner       bool           `json:"oversized_or_violated_winner"`
	DisciplinedPlannedStop          bool           `json:"disciplined_planned_stop"`
	IsKeyTrade                      bool           `json:"is_key_trade"`
	KeyTradeReasons                 []string       `json:"key_trade_reasons,omitempty"`
	MarketCycle                     string         `json:"market_cycle,omitempty"`
	AlwaysIn                        string         `json:"always_in,omitempty"`
	SetupTags                       []string       `json:"setup_tags,omitempty"`
	MistakeTags                     []string       `json:"mistake_tags,omitempty"`
	SignalBarQuality                string         `json:"signal_bar_quality,omitempty"`
	EntryOrderType                  string         `json:"entry_order_type,omitempty"`
	OpenType                        string         `json:"open_type,omitempty"`
	RefAligned                      *bool          `json:"ref_aligned,omitempty"`
	PlanAdherence                   string         `json:"plan_adherence,omitempty"`
	Grade                           string         `json:"grade,omitempty"`
	ReviewNotes                     string         `json:"review_notes,omitempty"`
	LessonSummary                   string         `json:"lesson_summary,omitempty"`
	AttachmentCount                 int            `json:"attachment_count"`
	AttachmentCaptions              []string       `json:"attachment_captions,omitempty"`
}

// ProjectedRedLine represents a privacy-projected red line status.
type ProjectedRedLine struct {
	Key       string   `json:"key"`
	Enabled   bool     `json:"enabled"`
	UnitKind  string   `json:"unit_kind"`
	Threshold *string  `json:"threshold,omitempty"`
	Actual    *string  `json:"actual,omitempty"`
	RatioPct  *string  `json:"ratio_pct,omitempty"`
	Status    string   `json:"status"`
	TradeIDs  []string `json:"trade_ids,omitempty"`
}

// ProjectedRecentDay represents one day in the 5-day lookback without leaking USD in zen_mode.
type ProjectedRecentDay struct {
	TradingDay string  `json:"trading_day"`
	Grade      string  `json:"grade"`
	TradeCount int     `json:"trade_count"`
	NetPnLUSD  *string `json:"net_pnl_usd,omitempty"`
	RealizedR  *string `json:"realized_r,omitempty"`
	WinRatePct *string `json:"win_rate_pct,omitempty"`
}

// ProjectedHabitTrend20D holds 20-day execution slope metrics.
type ProjectedHabitTrend20D struct {
	ObservedDays          int     `json:"observed_days"`
	DisciplinedDays       int     `json:"disciplined_days"`
	ViolatedDays          int     `json:"violated_days"`
	ComplianceSlopePct    *string `json:"compliance_slope_pct,omitempty"`
	EarlyHalfCompliance   *string `json:"early_half_compliance,omitempty"`
	RecentHalfCompliance  *string `json:"recent_half_compliance,omitempty"`
	TopBreachedRedLineKey string  `json:"top_breached_red_line_key,omitempty"`
}

// ProjectedLessonCommitment represents a sanitized 14-day Trading Lesson and its reconciliation result.
type ProjectedLessonCommitment struct {
	TradingDay        string   `json:"trading_day"`
	Title             string   `json:"title"`
	Action            string   `json:"action"`
	ViolatedToday     bool     `json:"violated_today"`
	ViolatingTradeIDs []string `json:"violating_trade_ids,omitempty"`
	ViolationReason   string   `json:"violation_reason,omitempty"`
}

// ProjectedRAGSnippet holds a privacy-sanitized RAG passage.
type ProjectedRAGSnippet struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Title      string `json:"title"`
	Content    string `json:"content"`
	SourceMeta string `json:"source_meta,omitempty"`
}

// ProjectedSavedReview holds privacy-sanitized existing daily review notes.
type ProjectedSavedReview struct {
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

// AntiHindsightAlert explicitly instructs the coach where Outcome diverges from Process quality.
type AntiHindsightAlert struct {
	TradeID string `json:"trade_id"`
	Kind    string `json:"kind"` // LUCKY_VIOLATION_WINNER | DISCIPLINED_STOP_LOSS
	Summary string `json:"summary"`
}

// PreparedEvidence bundles the JSON-ready EvidencePack, its SHA-256 hash, known allowlists, and numeric ledger.
type PreparedEvidence struct {
	Pack             EvidencePack
	JSONBytes        []byte
	EvidenceHash     string
	AllowedTradeIDs  map[string]bool
	AllowedCardIDs   map[string]bool
	AllowedNumbers   AllowedNumericSet
	KeyTradeIDs      []string
	HasPhaseEvidence bool
}

var (
	reExistingMoneyChip = regexp.MustCompile(`⟦\$:[^⟧]*⟧(?:\[未经账本核实\])?`)
	reZenDollarSign     = regexp.MustCompile(`(?:[+-]\s*\$\s*|\$\s*[+-]?)\d[\d,]*(?:\.\d+)?`)
	reZenWordCurrency   = regexp.MustCompile(`(?i)(?:[+-]?\d[\d,]*(?:\.\d+)?\s*(?:美元|美金|刀|usd)|usd\s*[+-]?\d[\d,]*(?:\.\d+)?)`)
	reZenQtyRange       = regexp.MustCompile(`(?i)\d+(?:\.\d+)?\s*(?:→|->|~|-)\s*\d+(?:\.\d+)?\s*(?:手|股|张|contracts?|cts|shares?|lots?)`)
	reZenQtySingle      = regexp.MustCompile(`(?i)\d+(?:\.\d+)?\s*(?:手|股|张|contracts?\b|cts\b|shares?\b|lots?\b)`)
	reZenAtPrice        = regexp.MustCompile(`@\s*\d[\d,]*(?:\.\d+)?`)
	reZenLabeledPrice   = regexp.MustCompile(`(?:入场均价|出场均价|均价|入场价|出场价|初始止损|止损价|止损位|目标价|目标位)\s*[:：=]?\s*\d[\d,]*(?:\.\d+)?`)
	reZenCommaPrice     = regexp.MustCompile(`\b\d{1,3}(?:,\d{3})+\.\d+\b`)
)

// SanitizeZenFreeText scrubs dollar figures, contract/share counts, and explicit price levels
// from user-authored or retrieved free text while preserving R multiples, percentages, and durations.
func SanitizeZenFreeText(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return raw
	}
	s := reExistingMoneyChip.ReplaceAllString(raw, "[金额已脱敏]")
	s = reZenDollarSign.ReplaceAllString(s, "[金额已脱敏]")
	s = reZenWordCurrency.ReplaceAllString(s, "[金额已脱敏]")
	s = reZenQtyRange.ReplaceAllString(s, "[手数已脱敏]")
	s = reZenQtySingle.ReplaceAllString(s, "[手数已脱敏]")
	s = reZenAtPrice.ReplaceAllString(s, "@ [价格已脱敏]")
	s = reZenLabeledPrice.ReplaceAllString(s, "[价格已脱敏]")
	s = reZenCommaPrice.ReplaceAllString(s, "[价格已脱敏]")
	return s
}

// SplitEntryChecklist separates review prose from any trailing <!-- entry-checklist --> section.
func SplitEntryChecklist(notesMD string) (reviewProse, checklistTail string) {
	idx := strings.Index(notesMD, EntryChecklistMarker)
	if idx < 0 {
		return strings.TrimSpace(notesMD), ""
	}
	return strings.TrimSpace(notesMD[:idx]), notesMD[idx:]
}

// RestoreEntryChecklist merges updated review prose with the preserved <!-- entry-checklist --> tail.
func RestoreEntryChecklist(newReviewProse, originalNotesMD string) string {
	_, tail := SplitEntryChecklist(originalNotesMD)
	clean := strings.TrimSpace(newReviewProse)
	if tail == "" {
		return clean
	}
	if clean == "" {
		return tail
	}
	return clean + "\n\n" + tail
}

// BuildPositionSizingFormula formats an instrument-specific position sizing formula.
func BuildPositionSizingFormula(symbol string, multiplier decimal.Decimal, maxSingleLoss *decimal.Decimal, zenMode bool) string {
	sym := strings.TrimSpace(symbol)
	if sym == "" {
		sym = "合约"
	}
	if zenMode || maxSingleLoss == nil || !maxSingleLoss.IsPositive() || !multiplier.IsPositive() {
		return fmt.Sprintf("%s 最大手数 = floor(单笔1R风险预算 / (止损点数 × 合约乘数))", sym)
	}
	return fmt.Sprintf("%s 最大手数 = floor($%s / (止损点数 × $%s))", sym, cleanDec(*maxSingleLoss), cleanDec(multiplier))
}

// HasMarketPhaseEvidence reports whether sufficient textual or structural chart evidence exists
// to narrate full-day market phases without fabricating unseen bar counts.
func HasMarketPhaseEvidence(in DayEvidenceInput) bool {
	if in.SavedReview != nil {
		if strings.TrimSpace(in.SavedReview.RefEnglishText) != "" ||
			strings.TrimSpace(in.SavedReview.RefChineseTranslation) != "" ||
			len(in.SavedReview.MarketPhases) > 0 {
			return true
		}
	}
	cyclesWithNotes := 0
	for _, t := range in.Trades {
		prose, _ := SplitEntryChecklist(t.NotesMD)
		if strings.TrimSpace(t.MarketCycle) != "" && (len(prose) >= 24 || len(t.AttachmentCaptions) > 0) {
			cyclesWithNotes++
		}
	}
	return cyclesWithNotes >= 2 || (len(in.Trades) == 1 && cyclesWithNotes == 1)
}

// BuildDayEvidencePack constructs a PreparedEvidence from Stage-1 SQLite inputs,
// enforcing 100% zero dollar/price/qty serialization when in.ZenMode is true.
func BuildDayEvidencePack(in DayEvidenceInput) (PreparedEvidence, error) {
	var prep PreparedEvidence
	prep.AllowedTradeIDs = make(map[string]bool, len(in.Trades))
	prep.AllowedCardIDs = make(map[string]bool, len(in.PatternCards))
	prep.HasPhaseEvidence = HasMarketPhaseEvidence(in)

	zen := in.ZenMode
	sanitize := func(s string) string {
		if zen {
			return SanitizeZenFreeText(s)
		}
		return s
	}

	var maxSingleLoss *decimal.Decimal
	breachedPosTrades := map[string]bool{}
	breachedAnyTrades := map[string]bool{}
	projectedLines := make([]ProjectedRedLine, 0, len(in.RedLines))
	for _, rl := range in.RedLines {
		if rl.Key == "max_single_loss" && rl.Enabled && rl.Threshold.IsPositive() {
			v := rl.Threshold
			maxSingleLoss = &v
		}
		if rl.Status == "BREACHED" {
			for _, tid := range rl.TradeIDs {
				breachedAnyTrades[tid] = true
				if rl.Key == "max_position_qty" {
					breachedPosTrades[tid] = true
				}
			}
		}
		prl := ProjectedRedLine{
			Key:      rl.Key,
			Enabled:  rl.Enabled,
			UnitKind: rl.UnitKind,
			RatioPct: fmtOptDec(rl.RatioPct, 2),
			Status:   rl.Status,
			TradeIDs: slices.Clone(rl.TradeIDs),
		}
		// In ZenMode, strip dollar and contract-count thresholds & actuals; keep only percentage/count metrics.
		if !zen || (rl.UnitKind != "money" && rl.UnitKind != "qty" && rl.Key != "max_daily_loss" && rl.Key != "max_single_loss" && rl.Key != "max_position_qty") {
			tStr := cleanDec(rl.Threshold)
			aStr := cleanDec(rl.Actual)
			prl.Threshold = &tStr
			prl.Actual = &aStr
		}
		projectedLines = append(projectedLines, prl)
	}

	macroEvents := slices.Clone(in.MacroEvents)
	if len(macroEvents) == 0 && strings.TrimSpace(in.TradingDay) != "" {
		macroEvents = macrocal.EventsForDay(in.TradingDay)
	}

	// Sort trades chronologically for deterministic cadence & reversal calculation.
	sortedTrades := slices.Clone(in.Trades)
	slices.SortStableFunc(sortedTrades, func(a, b TradeEvidenceInput) int {
		if c := a.OpenedAt.Compare(b.OpenedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})

	formulas := make(map[string]string)
	projectedTrades := make([]ProjectedTradeEvidence, 0, len(sortedTrades))
	var prevClose *time.Time
	var prevWasLoss bool
	var prevDir string
	hundred := decimal.NewFromInt(100)
	one := decimal.NewFromInt(1)

	for idx, t := range sortedTrades {
		ordinal := t.Ordinal
		if ordinal <= 0 {
			ordinal = idx + 1
		}
		prep.AllowedTradeIDs[t.ID] = true
		if t.Symbol != "" {
			if _, exists := formulas[t.Symbol]; !exists {
				formulas[t.Symbol] = BuildPositionSizingFormula(t.Symbol, t.MultiplierSnapshot, maxSingleLoss, zen)
			}
		}

		pt := ProjectedTradeEvidence{
			ID:               t.ID,
			Ordinal:          ordinal,
			Symbol:           t.Symbol,
			Direction:        t.Direction,
			TradeStyle:       t.TradeStyle,
			OpenedAtET:       t.OpenedAt.In(coachEastern).Format("15:04:05"),
			Session:          sessionBucketET(t.OpenedAt),
			PlannedR:         fmtOptDec(t.PlannedR, 2),
			RealizedR:        fmtOptDec(t.RealizedR, 2),
			MAER:             fmtOptDec(t.MAER, 2),
			MFER:             fmtOptDec(t.MFER, 2),
			CloseOutcome:     t.CloseOutcome,
			OutcomeLabel:     outcomeLabel(t.CloseOutcome, t.NetPnL),
			MarketCycle:      strings.TrimSpace(t.MarketCycle),
			AlwaysIn:         strings.TrimSpace(t.AlwaysIn),
			SetupTags:        slices.Clone(t.SetupTags),
			MistakeTags:      slices.Clone(t.MistakeTags),
			SignalBarQuality: strings.TrimSpace(t.SignalBarQuality),
			EntryOrderType:   strings.TrimSpace(t.EntryOrderType),
			OpenType:         strings.TrimSpace(t.OpenType),
			RefAligned:       t.RefAligned,
			PlanAdherence:    strings.TrimSpace(t.PlanAdherence),
			Grade:            strings.TrimSpace(t.Grade),
			AttachmentCount:  t.AttachmentCount,
		}

		prose, _ := SplitEntryChecklist(t.NotesMD)
		pt.ReviewNotes = sanitize(prose)
		pt.LessonSummary = sanitize(strings.TrimSpace(t.LessonSummaryMD))
		for _, capText := range t.AttachmentCaptions {
			if trimmed := strings.TrimSpace(capText); trimmed != "" {
				pt.AttachmentCaptions = append(pt.AttachmentCaptions, sanitize(trimmed))
			}
		}

		closeTime := t.OpenedAt
		if t.ClosedAt != nil {
			closeTime = *t.ClosedAt
			pt.ClosedAtET = t.ClosedAt.In(coachEastern).Format("15:04:05")
			dur := t.ClosedAt.Sub(t.OpenedAt)
			if dur >= 0 {
				mins := decimal.NewFromFloat(dur.Minutes()).Round(1).String()
				pt.HoldMinutes = &mins
				pt.HoldBucket = holdDurationBucket(dur)
			}
		}

		if t.MFER != nil && t.MFER.Cmp(one) >= 0 && t.RealizedR != nil {
			capPct := t.RealizedR.Mul(hundred).DivRound(*t.MFER, 1).String()
			pt.CaptureRatioPct = &capPct
		}

		// Analyze execution legs for peak size, scale-ins, scale-outs, and true averaging down.
		legStats := computeLegPhysics(t.Direction, t.Executions)
		pt.LegCount = legStats.legCount
		pt.ScaleInCount = legStats.scaleInCount
		pt.ScaleOutCount = legStats.scaleOutCount
		pt.FastestScaleInSec = legStats.fastestScaleInSec
		pt.AddedToLoser = legStats.addedToLoser || hasTagFold(t.MistakeTags, "Added to Loser")

		// Cadence relative to previous trade close (<60s impulsive reversal / re-entry).
		if prevClose != nil {
			gapSec := int(t.OpenedAt.Sub(*prevClose).Seconds())
			if gapSec >= 0 {
				pt.GapFromPrevCloseSec = &gapSec
				if gapSec < 60 && (prevWasLoss || (prevDir != "" && prevDir != t.Direction)) {
					pt.ImpulsiveReversal = true
				}
			}
		}
		if hasTagFold(t.MistakeTags, "Impulsive Reversal") {
			pt.ImpulsiveReversal = true
		}

		// Peak position size & anti-hindsight nominal initial stop risk calculation.
		peakQty := legStats.maxNetQty
		if peakQty.IsZero() && t.TotalQty != nil {
			peakQty = t.TotalQty.Abs()
		}
		if t.AvgEntryPrice != nil && t.InitialStopPrice != nil && peakQty.IsPositive() && t.MultiplierSnapshot.IsPositive() {
			stopPts := t.AvgEntryPrice.Sub(*t.InitialStopPrice).Abs()
			theoLoss := stopPts.Mul(peakQty).Mul(t.MultiplierSnapshot)
			ptsStr := cleanDec(stopPts)
			pt.TheoreticalStopPoints = &ptsStr
			if !zen {
				lossStr := cleanDec(theoLoss)
				pt.TheoreticalStopLossUSD = &lossStr
			}
			if maxSingleLoss != nil && maxSingleLoss.IsPositive() {
				ratio := theoLoss.Mul(hundred).DivRound(*maxSingleLoss, 1)
				rStr := cleanDec(ratio)
				pt.TheoreticalStopToSingleLimitPct = &rStr
				if theoLoss.GreaterThan(*maxSingleLoss) {
					pt.ExceedsSingleLossAtStop = true
				}
			}
		}

		deepMAE := t.MAER != nil && t.MAER.GreaterThanOrEqual(one)
		if c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) > 0 && (pt.ExceedsSingleLossAtStop || breachedPosTrades[t.ID] || pt.AddedToLoser || deepMAE || pt.Grade == "F" || pt.PlanAdherence == "OFF_PLAN") {
			pt.OversizedOrViolatedWinner = true
		}
		if c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) < 0 && !pt.ExceedsSingleLossAtStop && !breachedAnyTrades[t.ID] && !pt.AddedToLoser && !pt.ImpulsiveReversal &&
			len(t.MistakeTags) == 0 && (pt.PlanAdherence == "ON_PLAN" || pt.Grade == "A" || pt.Grade == "B") {
			pt.DisciplinedPlannedStop = true
		}

		if !zen {
			if t.TotalQty != nil {
				s := cleanDec(*t.TotalQty)
				pt.TotalQty = &s
			}
			if peakQty.IsPositive() {
				s := cleanDec(peakQty)
				pt.MaxNetPositionQty = &s
			}
			if t.MultiplierSnapshot.IsPositive() {
				s := cleanDec(t.MultiplierSnapshot)
				pt.Multiplier = &s
			}
			pt.AvgEntryPrice = fmtOptDec(t.AvgEntryPrice, 4)
			pt.AvgExitPrice = fmtOptDec(t.AvgExitPrice, 4)
			pt.InitialStopPrice = fmtOptDec(t.InitialStopPrice, 4)
			pt.TargetPrice = fmtOptDec(t.TargetPrice, 4)
			pt.GrossPnLUSD = fmtOptDec(t.GrossPnL, 2)
			feesStr := cleanDec(t.TotalFees)
			pt.TotalFeesUSD = &feesStr
			netStr := signedDec(t.NetPnL)
			pt.NetPnLUSD = &netStr
			pt.InitialRisk1RUSD = fmtOptDec(t.InitialRisk1R, 2)
		}

		projectedTrades = append(projectedTrades, pt)
		ct := closeTime
		prevClose = &ct
		prevWasLoss = c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) < 0
		prevDir = t.Direction
	}

	// Deterministic key trade selection & anti-hindsight alerts.
	keyIDs := markKeyTrades(projectedTrades, sortedTrades, breachedAnyTrades)
	prep.KeyTradeIDs = keyIDs

	var alerts []AntiHindsightAlert
	for _, pt := range projectedTrades {
		if pt.OversizedOrViolatedWinner {
			summary := fmt.Sprintf("交易 %s 虽账面盈利，但存在过程风控越界（名义止损超单笔红线/亏损加仓/扛过1R止损或违纪），严禁因盈利美化入场与仓位错误。", pt.ID)
			alerts = append(alerts, AntiHindsightAlert{TradeID: pt.ID, Kind: "LUCKY_VIOLATION_WINNER", Summary: summary})
		} else if pt.DisciplinedPlannedStop {
			summary := fmt.Sprintf("交易 %s 按计划试错并在预定红线内小亏止损离场，属价格行为学正常概率成本，应肯定执行纪律而非事后苛责方向。", pt.ID)
			alerts = append(alerts, AntiHindsightAlert{TradeID: pt.ID, Kind: "DISCIPLINED_STOP_LOSS", Summary: summary})
		}
	}

	// Reconcile 14-day Trading Lessons against today's trade physics.
	reconciledLessons, violatedLessons := reconcileCommitments(projectedTrades, in.RedLines, in.RecentLessons14D, sanitize)

	var recent5 []ProjectedRecentDay
	for _, d := range in.Recent5Days {
		item := ProjectedRecentDay{
			TradingDay: d.TradingDay,
			Grade:      d.Grade,
			TradeCount: d.TradeCount,
			RealizedR:  fmtOptDec(d.RealizedR, 2),
			WinRatePct: fmtOptDec(d.WinRatePct, 1),
		}
		if !zen {
			s := signedDec(d.NetPnL)
			item.NetPnLUSD = &s
		}
		recent5 = append(recent5, item)
	}

	var trend20 *ProjectedHabitTrend20D
	if in.HabitTrend20D != nil {
		trend20 = &ProjectedHabitTrend20D{
			ObservedDays:          in.HabitTrend20D.ObservedDays,
			DisciplinedDays:       in.HabitTrend20D.DisciplinedDays,
			ViolatedDays:          in.HabitTrend20D.ViolatedDays,
			ComplianceSlopePct:    fmtOptDec(in.HabitTrend20D.ComplianceSlopePct, 2),
			EarlyHalfCompliance:   fmtOptDec(in.HabitTrend20D.EarlyHalfCompliance, 1),
			RecentHalfCompliance:  fmtOptDec(in.HabitTrend20D.RecentHalfCompliance, 1),
			TopBreachedRedLineKey: in.HabitTrend20D.TopBreachedRedLineKey,
		}
	}

	cards := make([]PatternCardCandidate, 0, len(in.PatternCards))
	for _, c := range in.PatternCards {
		prep.AllowedCardIDs[c.ID] = true
		cCopy := c
		cCopy.Summary = sanitize(c.Summary)
		cards = append(cards, cCopy)
	}

	snippets := make([]ProjectedRAGSnippet, 0, len(in.RAGCandidates))
	for _, cand := range in.RAGCandidates {
		snippets = append(snippets, ProjectedRAGSnippet{
			ID:         cand.ID,
			Kind:       cand.Kind,
			Title:      sanitize(cand.Title),
			Content:    sanitize(cand.Content),
			SourceMeta: sanitize(cand.SourceMeta),
		})
	}

	var saved *ProjectedSavedReview
	if in.SavedReview != nil {
		phases := make([]MarketPhaseItem, 0, len(in.SavedReview.MarketPhases))
		for _, mp := range in.SavedReview.MarketPhases {
			mpCopy := mp
			mpCopy.Title = sanitize(mp.Title)
			mpCopy.Narrative = sanitize(mp.Narrative)
			if zen {
				mpCopy.MeasuredMoveTarget = nil
			}
			phases = append(phases, mpCopy)
		}
		saved = &ProjectedSavedReview{
			DailyGrade:            in.SavedReview.DailyGrade,
			GradeComment:          sanitize(in.SavedReview.GradeComment),
			ExecutiveSummary:      sanitize(in.SavedReview.ExecutiveSummary),
			EdgeNote:              sanitize(in.SavedReview.EdgeNote),
			DangerNote:            sanitize(in.SavedReview.DangerNote),
			MarketPhases:          phases,
			RefSourceTitle:        sanitize(in.SavedReview.RefSourceTitle),
			RefEnglishText:        sanitize(in.SavedReview.RefEnglishText),
			RefChineseTranslation: sanitize(in.SavedReview.RefChineseTranslation),
			ScratchpadMD:          sanitize(in.SavedReview.ScratchpadMD),
		}
	}

	pack := EvidencePack{
		TradingDay:                 in.TradingDay,
		ZenRedacted:                zen,
		MarketPhasesEvidenceReady:  prep.HasPhaseEvidence,
		TradeCount:                 len(projectedTrades),
		SuggestedGrade:             in.SuggestedGrade,
		RealizedR:                  fmtOptDec(in.RealizedR, 2),
		WinRatePct:                 fmtOptDec(in.WinRatePct, 1),
		ComplianceRatePct:          fmtOptDec(in.ComplianceRatePct, 1),
		PositionSizingFormulas:     formulas,
		MacroEvents:                macroEvents,
		Trades:                     projectedTrades,
		KeyTradeIDs:                keyIDs,
		RedLines:                   projectedLines,
		Recent5Days:                recent5,
		HabitTrend20D:              trend20,
		MistakeRecurrences10D:      slices.Clone(in.MistakeRecurrences10D),
		RecentLessons14D:           reconciledLessons,
		ViolatedLessonCommitments:  violatedLessons,
		AntiHindsightAlerts:        alerts,
		CandidatePatternCards:      cards,
		RetrievedKnowledgeSnippets: snippets,
		SavedReview:                saved,
	}
	if !zen {
		netStr := signedDec(in.NetPnL)
		pack.NetPnLUSD = &netStr
		deepStr := signedDec(in.DeepestNetLoss)
		pack.DeepestNetLossUSD = &deepStr
	}

	raw, err := json.Marshal(pack)
	if err != nil {
		return prep, fmt.Errorf("aicoach: marshal evidence pack: %w", err)
	}
	sum := sha256.Sum256(raw)
	prep.Pack = pack
	prep.JSONBytes = raw
	prep.EvidenceHash = hex.EncodeToString(sum[:])
	prep.AllowedNumbers = BuildAllowedNumericSet(in)
	return prep, nil
}

type legPhysics struct {
	legCount          int
	scaleInCount      int
	scaleOutCount     int
	fastestScaleInSec *int
	maxNetQty         decimal.Decimal
	addedToLoser      bool
}

func computeLegPhysics(direction string, legs []LegInput) legPhysics {
	var out legPhysics
	if len(legs) == 0 {
		return out
	}
	sorted := slices.Clone(legs)
	slices.SortStableFunc(sorted, func(a, b LegInput) int {
		if c := a.ExecutedAt.Compare(b.ExecutedAt); c != 0 {
			return c
		}
		return cmp.Compare(a.ID, b.ID)
	})
	out.legCount = len(sorted)

	openSide := "BUY"
	if strings.EqualFold(direction, "SHORT") {
		openSide = "SELL"
	}

	openQty := decimal.Zero
	avgCost := decimal.Zero
	var prevAddAt *time.Time

	for _, leg := range sorted {
		qty := leg.Qty.Abs()
		if qty.IsZero() {
			continue
		}
		if strings.EqualFold(leg.Action, openSide) {
			if openQty.IsPositive() {
				out.scaleInCount++
				if (openSide == "BUY" && leg.Price.LessThan(avgCost)) ||
					(openSide == "SELL" && leg.Price.GreaterThan(avgCost)) {
					out.addedToLoser = true
				}
				if prevAddAt != nil {
					sec := int(leg.ExecutedAt.Sub(*prevAddAt).Seconds())
					if sec >= 0 && (out.fastestScaleInSec == nil || sec < *out.fastestScaleInSec) {
						out.fastestScaleInSec = &sec
					}
				}
			}
			newQty := openQty.Add(qty)
			avgCost = avgCost.Mul(openQty).Add(leg.Price.Mul(qty)).Div(newQty)
			openQty = newQty
			if openQty.GreaterThan(out.maxNetQty) {
				out.maxNetQty = openQty
			}
			at := leg.ExecutedAt
			prevAddAt = &at
		} else {
			if openQty.GreaterThan(qty) {
				out.scaleOutCount++
				openQty = openQty.Sub(qty)
			} else {
				openQty = decimal.Zero
				avgCost = decimal.Zero
			}
		}
	}
	return out
}

func markKeyTrades(projected []ProjectedTradeEvidence, raw []TradeEvidenceInput, breached map[string]bool) []string {
	if len(projected) == 0 {
		return nil
	}
	bestIdx, worstIdx := -1, -1
	for i := range raw {
		if bestIdx == -1 || raw[i].NetPnL.GreaterThan(raw[bestIdx].NetPnL) {
			bestIdx = i
		}
		if worstIdx == -1 || raw[i].NetPnL.LessThan(raw[worstIdx].NetPnL) {
			worstIdx = i
		}
	}

	type scored struct {
		idx   int
		score int
	}
	var candidates []scored
	one := decimal.NewFromInt(1)
	oneHalf := decimal.NewFromFloat(1.5)

	for i := range projected {
		pt := &projected[i]
		var reasons []string
		score := 0
		if len(projected) == 1 {
			reasons = append(reasons, "当日唯一交易")
			score += 100
		}
		if i == bestIdx && raw[i].NetPnL.IsPositive() {
			reasons = append(reasons, "单日最大盈利核心单")
			score += 80
		}
		if i == worstIdx && raw[i].NetPnL.IsNegative() {
			reasons = append(reasons, "单日最大亏损漏水单")
			score += 85
		}
		if breached[pt.ID] || pt.ExceedsSingleLossAtStop {
			reasons = append(reasons, "触及纪律红线或名义止损超限")
			score += 90
		}
		if pt.AddedToLoser {
			reasons = append(reasons, "逆势亏损加仓")
			score += 75
		}
		if pt.ImpulsiveReversal {
			reasons = append(reasons, "平仓后 <60s 冲动反手")
			score += 70
		}
		if pt.ScaleInCount >= 2 {
			reasons = append(reasons, "多次加仓仓位演进")
			score += 45
		}
		if raw[i].MAER != nil && raw[i].MAER.GreaterThanOrEqual(one) {
			reasons = append(reasons, "MAE ≥ 1R 深度浮亏")
			score += 50
		}
		if raw[i].MFER != nil && raw[i].MFER.GreaterThanOrEqual(oneHalf) &&
			raw[i].RealizedR != nil && raw[i].RealizedR.LessThan(raw[i].MFER.Mul(decimal.NewFromFloat(0.35))) {
			reasons = append(reasons, "MFE ≥ 1.5R 后大幅回吐")
			score += 50
		}
		if len(reasons) > 0 {
			pt.KeyTradeReasons = reasons
			candidates = append(candidates, scored{idx: i, score: score})
		}
	}

	// Ensure at least up to 3 trades are marked when trades exist even on quiet clean days.
	if len(candidates) == 0 {
		limit := min(3, len(projected))
		for i := 0; i < limit; i++ {
			projected[i].KeyTradeReasons = []string{"当日代表性成交样本"}
			candidates = append(candidates, scored{idx: i, score: 10 - i})
		}
	}

	// Cap key trades at 6 on high-frequency days while keeping highest priority & chronological order.
	slices.SortStableFunc(candidates, func(a, b scored) int {
		if c := cmp.Compare(b.score, a.score); c != 0 {
			return c
		}
		return cmp.Compare(a.idx, b.idx)
	})
	if len(candidates) > 6 {
		candidates = candidates[:6]
	}
	slices.SortFunc(candidates, func(a, b scored) int { return cmp.Compare(a.idx, b.idx) })

	ids := make([]string, 0, len(candidates))
	for _, c := range candidates {
		projected[c.idx].IsKeyTrade = true
		ids = append(ids, projected[c.idx].ID)
	}
	return ids
}

func reconcileCommitments(
	trades []ProjectedTradeEvidence,
	redLines []RedLineEvidenceInput,
	lessons []RecentLessonCommitment,
	sanitize func(string) string,
) (all []ProjectedLessonCommitment, violated []ProjectedLessonCommitment) {
	breachedKeys := map[string][]string{}
	for _, rl := range redLines {
		if rl.Status == "BREACHED" {
			breachedKeys[rl.Key] = rl.TradeIDs
		}
	}

	var addedToLoserIDs, impulsiveIDs, middayScalpIDs, oversizedIDs, rapidAddIDs []string
	for _, t := range trades {
		if t.AddedToLoser {
			addedToLoserIDs = append(addedToLoserIDs, t.ID)
		}
		if t.ImpulsiveReversal || hasTagFold(t.MistakeTags, "Revenge Trade") {
			impulsiveIDs = append(impulsiveIDs, t.ID)
		}
		if t.Session == "MIDDAY" && strings.EqualFold(t.TradeStyle, "SCALP") {
			middayScalpIDs = append(middayScalpIDs, t.ID)
		}
		if t.ExceedsSingleLossAtStop || hasTagFold(t.MistakeTags, "Oversized") {
			oversizedIDs = append(oversizedIDs, t.ID)
		}
		if hasTagFold(t.MistakeTags, "Chasing") || (t.FastestScaleInSec != nil && *t.FastestScaleInSec <= 15) {
			rapidAddIDs = append(rapidAddIDs, t.ID)
		}
	}

	for _, l := range lessons {
		proj := ProjectedLessonCommitment{
			TradingDay:        l.TradingDay,
			Title:             sanitize(strings.TrimSpace(l.Title)),
			Action:            sanitize(strings.TrimSpace(l.Action)),
			ViolatedToday:     l.ViolatedToday,
			ViolatingTradeIDs: slices.Clone(l.ViolatingTradeIDs),
			ViolationReason:   sanitize(strings.TrimSpace(l.ViolationReason)),
		}

		if !proj.ViolatedToday {
			haystack := strings.ToLower(l.Title + " " + l.Action)
			switch {
			case containsAny(haystack, "反手", "60s", "60秒", "秒内", "冲动", "报复", "revenge", "impulsive") && len(impulsiveIDs) > 0:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = impulsiveIDs
				proj.ViolationReason = "今日再次出现平仓后 <60s 冲动反手或报复性重入"
			case containsAny(haystack, "亏损加仓", "逆势加仓", "摊平", "added to loser") && len(addedToLoserIDs) > 0:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = addedToLoserIDs
				proj.ViolationReason = "今日再次在持仓浮亏状态下逆价补仓摊平"
			case containsAny(haystack, "午盘", "midday", "11:00") && containsAny(haystack, "scalp", "频繁", "观望", "停手", "剥头皮") && len(middayScalpIDs) >= 2:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = middayScalpIDs
				proj.ViolationReason = "今日午盘低流动性时段再次密集打 Scalp"
			case containsAny(haystack, "倒推手数", "最大手数", "手数上限", "floor(", "止损点数", "仓位过重", "oversized") && (len(oversizedIDs) > 0 || len(breachedKeys["max_position_qty"]) > 0):
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = uniqueStrings(append(slices.Clone(oversizedIDs), breachedKeys["max_position_qty"]...))
				proj.ViolationReason = "今日仓位未按初始止损点数严格倒推，名义风险或持仓手数越界"
			case containsAny(haystack, "追单", "密集加仓", "秒内", "chasing") && len(rapidAddIDs) > 0:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = rapidAddIDs
				proj.ViolationReason = "今日再次出现同根 K 线短时间密集追单/加仓"
			case containsAny(haystack, "回吐", "收工", "保护利润") && len(breachedKeys["max_profit_drawback_pct"]) > 0:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = breachedKeys["max_profit_drawback_pct"]
				proj.ViolationReason = "今日已实现盈利自峰值大幅回吐越过保护红线仍未收工"
			case containsAny(haystack, "连亏", "停手") && len(breachedKeys["max_consecutive_losses"]) > 0:
				proj.ViolatedToday = true
				proj.ViolatingTradeIDs = breachedKeys["max_consecutive_losses"]
				proj.ViolationReason = "今日触发连续亏损阈值后未执行停手纪律"
			}
		}

		all = append(all, proj)
		if proj.ViolatedToday {
			violated = append(violated, proj)
		}
	}
	return all, violated
}

// AllowedNumericEntry tracks an allowed ledger value and whether opposite signs are valid in prose.
type AllowedNumericEntry struct {
	Value     decimal.Decimal
	AllowBoth bool // True for magnitudes/thresholds that prose may cite with or without a minus sign.
}

// AllowedNumericSet holds the set of verifiable USD amounts and R multiples for a single AI run.
type AllowedNumericSet struct {
	ZenMode bool
	USD     []AllowedNumericEntry
	R       []AllowedNumericEntry
}

// AddUSD registers an allowed dollar figure.
func (s *AllowedNumericSet) AddUSD(v decimal.Decimal, allowBothSigns bool) {
	if s.ZenMode {
		return
	}
	s.USD = append(s.USD, AllowedNumericEntry{Value: v, AllowBoth: allowBothSigns || v.IsNegative() || v.IsZero()})
}

// AddR registers an allowed R-multiple figure.
func (s *AllowedNumericSet) AddR(v decimal.Decimal, allowBothSigns bool) {
	s.R = append(s.R, AllowedNumericEntry{Value: v, AllowBoth: allowBothSigns || v.IsNegative() || v.IsZero()})
}

// BuildAllowedNumericSet extracts all legitimate USD and R figures (including deterministic sums) from DayEvidenceInput.
func BuildAllowedNumericSet(in DayEvidenceInput) AllowedNumericSet {
	set := AllowedNumericSet{ZenMode: in.ZenMode}
	set.AddUSD(decimal.Zero, true)
	set.AddR(decimal.Zero, true)

	set.AddUSD(in.NetPnL, false)
	set.AddUSD(in.DeepestNetLoss, true)
	if in.RealizedR != nil {
		set.AddR(*in.RealizedR, false)
	}

	var maxSingle *decimal.Decimal
	for _, rl := range in.RedLines {
		if rl.UnitKind == "money" || rl.Key == "max_daily_loss" || rl.Key == "max_single_loss" {
			set.AddUSD(rl.Threshold, true)
			set.AddUSD(rl.Actual, true)
			if rl.Key == "max_single_loss" && rl.Enabled && rl.Threshold.IsPositive() {
				v := rl.Threshold
				maxSingle = &v
			}
		}
	}

	runningUSD := decimal.Zero
	peakUSD := decimal.Zero
	winSumUSD := decimal.Zero
	lossSumUSD := decimal.Zero
	var bestTradeUSD *decimal.Decimal

	runningR := decimal.Zero
	winSumR := decimal.Zero
	lossSumR := decimal.Zero
	var bestTradeR *decimal.Decimal

	for _, t := range in.Trades {
		set.AddUSD(t.NetPnL, false)
		set.AddUSD(t.TotalFees, true)
		if t.MultiplierSnapshot.IsPositive() {
			set.AddUSD(t.MultiplierSnapshot, true)
		}
		if t.GrossPnL != nil {
			set.AddUSD(*t.GrossPnL, false)
		}
		if t.InitialRisk1R != nil {
			set.AddUSD(*t.InitialRisk1R, true)
		}

		// Theoretical stop risk USD = |entry - stop| * peakQty * multiplier.
		legs := computeLegPhysics(t.Direction, t.Executions)
		peakQty := legs.maxNetQty
		if peakQty.IsZero() && t.TotalQty != nil {
			peakQty = t.TotalQty.Abs()
		}
		if t.AvgEntryPrice != nil && t.InitialStopPrice != nil && peakQty.IsPositive() && t.MultiplierSnapshot.IsPositive() {
			theo := t.AvgEntryPrice.Sub(*t.InitialStopPrice).Abs().Mul(peakQty).Mul(t.MultiplierSnapshot)
			set.AddUSD(theo, true)
			if maxSingle != nil {
				set.AddUSD(theo.Sub(*maxSingle), true)
			}
		}

		runningUSD = runningUSD.Add(t.NetPnL)
		set.AddUSD(runningUSD, false)
		if runningUSD.GreaterThan(peakUSD) {
			peakUSD = runningUSD
			set.AddUSD(peakUSD, false)
		}
		if c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) > 0 {
			winSumUSD = winSumUSD.Add(t.NetPnL)
		} else if c.ClassifyCloseOutcome(t.CloseOutcome, t.NetPnL.Sign()) < 0 {
			lossSumUSD = lossSumUSD.Add(t.NetPnL)
		}
		if bestTradeUSD == nil || t.NetPnL.GreaterThan(*bestTradeUSD) {
			v := t.NetPnL
			bestTradeUSD = &v
		}

		for _, rp := range []*decimal.Decimal{t.RealizedR, t.PlannedR, t.MAER, t.MFER} {
			if rp != nil {
				allowBoth := rp == t.MAER || rp == t.PlannedR
				set.AddR(*rp, allowBoth)
			}
		}
		if t.RealizedR != nil {
			runningR = runningR.Add(*t.RealizedR)
			set.AddR(runningR, false)
			if c.ClassifyCloseOutcome(t.CloseOutcome, t.RealizedR.Sign()) > 0 {
				winSumR = winSumR.Add(*t.RealizedR)
			} else if c.ClassifyCloseOutcome(t.CloseOutcome, t.RealizedR.Sign()) < 0 {
				lossSumR = lossSumR.Add(*t.RealizedR)
			}
			if bestTradeR == nil || t.RealizedR.GreaterThan(*bestTradeR) {
				v := *t.RealizedR
				bestTradeR = &v
			}
		}
	}

	set.AddUSD(winSumUSD, false)
	set.AddUSD(lossSumUSD, true)
	if bestTradeUSD != nil && len(in.Trades) > 1 {
		// Allows "其余交易合计 -$1,282.5" style decomposition from screenshot #18.
		set.AddUSD(in.NetPnL.Sub(*bestTradeUSD), false)
	}

	set.AddR(winSumR, false)
	set.AddR(lossSumR, true)
	if bestTradeR != nil && in.RealizedR != nil && len(in.Trades) > 1 {
		set.AddR(in.RealizedR.Sub(*bestTradeR), false)
	}

	for _, d := range in.Recent5Days {
		set.AddUSD(d.NetPnL, false)
		if d.RealizedR != nil {
			set.AddR(*d.RealizedR, false)
		}
	}

	return set
}

// MatchesUSD reports whether candidate matches an allowed ledger USD figure within standard display rounding.
func (s AllowedNumericSet) MatchesUSD(candidate decimal.Decimal, explicitSign int) bool {
	if s.ZenMode {
		return false
	}
	return matchNumericEntries(candidate, explicitSign, s.USD)
}

// MatchesR reports whether candidate matches an allowed ledger R multiple within standard display rounding.
func (s AllowedNumericSet) MatchesR(candidate decimal.Decimal, explicitSign int) bool {
	return matchNumericEntries(candidate, explicitSign, s.R)
}

func matchNumericEntries(candidate decimal.Decimal, explicitSign int, entries []AllowedNumericEntry) bool {
	candAbs := candidate.Abs()
	candIsInt := candidate.Equal(candidate.Truncate(0))
	pennyTol := decimal.NewFromFloat(0.01)
	tenthTol := decimal.NewFromFloat(0.05)

	for _, entry := range entries {
		// Sign compatibility: if prose explicitly writes "-$903.75" (explicitSign < 0)
		// for a strictly positive profit (+903.75, AllowBoth=false), reject the sign flip.
		if !entry.AllowBoth {
			if explicitSign < 0 && entry.Value.IsPositive() {
				continue
			}
			if explicitSign > 0 && entry.Value.IsNegative() {
				continue
			}
		}
		targetAbs := entry.Value.Abs()
		if candAbs.Equal(targetAbs) ||
			candAbs.Sub(targetAbs).Abs().LessThanOrEqual(pennyTol) ||
			targetAbs.Round(2).Equal(candAbs) ||
			targetAbs.Round(1).Equal(candAbs) ||
			(candAbs.Equal(candAbs.Round(1)) && candAbs.Sub(targetAbs).Abs().LessThanOrEqual(tenthTol)) {
			return true
		}
		if candIsInt && (targetAbs.Round(0).Equal(candAbs) || targetAbs.RoundBank(0).Equal(candAbs)) {
			return true
		}
	}
	return false
}

var reCombinedNumericTokens = regexp.MustCompile(
	`⟦\$:([^⟧]+)⟧(?:\[未经账本核实\])?` +
		`|⟦R:([^⟧]+)⟧(?:\[未经账本核实\])?` +
		`|(?:[+-]\s*\$\s*|\$\s*[+-]?)\d+(?:,\d{3})*(?:\.\d+)?(?:\[未经账本核实\])?` +
		`|[+-]?\d+(?:,\d{3})*(?:\.\d+)?R\b(?:\[未经账本核实\])?`,
)

// VerifyAndWrapText scans AI-generated prose for existing ⟦$:...⟧ / ⟦R:...⟧ chips and bare $123.45 / +2.5R numbers,
// normalizes them into canonical chip tokens, verifies each number against AllowedNumericSet (with display rounding),
// and appends [未经账本核实] to any hallucinated figure absent from the EvidencePack.
// Running VerifyAndWrapText multiple times on the same text is idempotent.
func VerifyAndWrapText(text string, allowed AllowedNumericSet) (string, int) {
	if text == "" {
		return "", 0
	}
	matches := reCombinedNumericTokens.FindAllStringSubmatchIndex(text, -1)
	if len(matches) == 0 {
		return text, 0
	}

	var b strings.Builder
	b.Grow(len(text) + 32)
	last := 0
	unverified := 0

	for _, loc := range matches {
		start, end := loc[0], loc[1]
		rawMatch := text[start:end]

		isChipMoney := loc[2] >= 0
		isChipR := loc[4] >= 0
		isBareR := !isChipMoney && !isChipR && !strings.Contains(rawMatch, "$")

		// Guard against false-matching bare R inside ASCII identifiers like "MFER", "MAER", or "Bar1R".
		if isBareR && start > 0 {
			prevRune, _ := utf8.DecodeLastRuneInString(text[:start])
			if (prevRune >= 'a' && prevRune <= 'z') || (prevRune >= 'A' && prevRune <= 'Z') ||
				(prevRune >= '0' && prevRune <= '9') || prevRune == '_' {
				continue
			}
		}

		b.WriteString(text[last:start])
		last = end

		switch {
		case isChipMoney:
			inner := text[loc[2]:loc[3]]
			chip, ok := formatAndCheckMoney(inner, allowed)
			b.WriteString(chip)
			if !ok {
				b.WriteString(UnverifiedNumericBadge)
				unverified++
			}
		case isChipR:
			inner := text[loc[4]:loc[5]]
			chip, ok := formatAndCheckR(inner, allowed)
			b.WriteString(chip)
			if !ok {
				b.WriteString(UnverifiedNumericBadge)
				unverified++
			}
		case isBareR:
			cleanRaw := strings.TrimSuffix(rawMatch, UnverifiedNumericBadge)
			chip, ok := formatAndCheckR(cleanRaw, allowed)
			b.WriteString(chip)
			if !ok {
				b.WriteString(UnverifiedNumericBadge)
				unverified++
			}
		default:
			cleanRaw := strings.TrimSuffix(rawMatch, UnverifiedNumericBadge)
			chip, ok := formatAndCheckMoney(cleanRaw, allowed)
			b.WriteString(chip)
			if !ok {
				b.WriteString(UnverifiedNumericBadge)
				unverified++
			}
		}
	}

	b.WriteString(text[last:])
	return b.String(), unverified
}

func formatAndCheckMoney(raw string, allowed AllowedNumericSet) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	sign := 0
	signPrefix := ""
	for _, ch := range trimmed {
		if ch == '+' {
			sign = 1
			signPrefix = "+"
			break
		}
		if ch == '-' {
			sign = -1
			signPrefix = "-"
			break
		}
		if unicode.IsDigit(ch) {
			break
		}
	}
	digitsOnly := strings.NewReplacer("$", "", ",", "", "+", "", "-", "", " ", "").Replace(trimmed)
	val, err := decimal.NewFromString(digitsOnly)
	if err != nil {
		return "⟦$:" + trimmed + "⟧", false
	}
	if sign < 0 {
		val = val.Neg()
	}
	token := "⟦$:" + signPrefix + digitsOnly + "⟧"
	return token, allowed.MatchesUSD(val, sign)
}

func formatAndCheckR(raw string, allowed AllowedNumericSet) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	trimmedNoR := strings.TrimSuffix(strings.TrimSuffix(trimmed, "R"), "r")
	trimmedNoR = strings.TrimSpace(trimmedNoR)
	sign := 0
	signPrefix := ""
	if strings.HasPrefix(trimmedNoR, "+") {
		sign = 1
		signPrefix = "+"
	} else if strings.HasPrefix(trimmedNoR, "-") {
		sign = -1
		signPrefix = "-"
	}
	digitsOnly := strings.NewReplacer(",", "", "+", "", "-", "", " ", "").Replace(trimmedNoR)
	val, err := decimal.NewFromString(digitsOnly)
	if err != nil {
		return "⟦R:" + trimmed + "⟧", false
	}
	if sign < 0 {
		val = val.Neg()
	}
	token := "⟦R:" + signPrefix + digitsOnly + "R⟧"
	return token, allowed.MatchesR(val, sign)
}

// VerifyOverviewConclusion applies numeric verification & chip wrapping across OverviewConclusionOutput.
func VerifyOverviewConclusion(out *OverviewConclusionOutput, allowed AllowedNumericSet) int {
	total := 0
	apply := func(s *string) {
		w, n := VerifyAndWrapText(*s, allowed)
		*s = w
		total += n
	}
	apply(&out.GradeComment)
	apply(&out.ExecutiveSummary)
	apply(&out.EdgeNote)
	apply(&out.DangerNote)
	apply(&out.ExecutionHeadline)
	for i := range out.QualitativePills {
		apply(&out.QualitativePills[i])
	}
	for i := range out.MarketPhases {
		apply(&out.MarketPhases[i].Title)
		apply(&out.MarketPhases[i].Narrative)
	}
	for i := range out.WorkedItems {
		apply(&out.WorkedItems[i].Title)
		apply(&out.WorkedItems[i].Detail)
	}
	for i := range out.DidntItems {
		apply(&out.DidntItems[i].Title)
		apply(&out.DidntItems[i].Detail)
	}
	for i := range out.WhatWorkedTitles {
		apply(&out.WhatWorkedTitles[i])
	}
	for i := range out.WhatDidntTitles {
		apply(&out.WhatDidntTitles[i])
	}
	for i := range out.Lessons {
		apply(&out.Lessons[i].Title)
		apply(&out.Lessons[i].Trigger)
		apply(&out.Lessons[i].Action)
		apply(&out.Lessons[i].Formula)
	}
	for i := range out.MatchedPatternCards {
		apply(&out.MatchedPatternCards[i].RelevanceNote)
		apply(&out.MatchedPatternCards[i].BookExplicitAspect)
		apply(&out.MatchedPatternCards[i].TraderInference)
	}
	for i := range out.ReflectionPrompts {
		apply(&out.ReflectionPrompts[i].Question)
		apply(&out.ReflectionPrompts[i].Why)
	}
	return total
}

// VerifyExecutionDiscipline applies numeric verification & chip wrapping across ExecutionDisciplineOutput.
func VerifyExecutionDiscipline(out *ExecutionDisciplineOutput, allowed AllowedNumericSet) int {
	total := 0
	apply := func(s *string) {
		w, n := VerifyAndWrapText(*s, allowed)
		*s = w
		total += n
	}
	for i := range out.ExecutionNotes {
		apply(&out.ExecutionNotes[i].Comment)
	}
	apply(&out.RedLineVerdict)
	apply(&out.RepeatOffenseSummary)
	return total
}

// VerifyKeyTrades applies numeric verification & chip wrapping across KeyTradesOutput.
func VerifyKeyTrades(out *KeyTradesOutput, allowed AllowedNumericSet) int {
	total := 0
	apply := func(s *string) {
		w, n := VerifyAndWrapText(*s, allowed)
		*s = w
		total += n
	}
	for i := range out.KeyTrades {
		apply(&out.KeyTrades[i].ExperienceNotesMD)
		apply(&out.KeyTrades[i].LessonSummaryMD)
		apply(&out.KeyTrades[i].ProcessVsOutcomeNote)
	}
	return total
}

func sessionBucketET(at time.Time) string {
	local := at.In(coachEastern)
	minute := local.Hour()*60 + local.Minute()
	switch {
	case minute < 9*60+30 || minute >= 16*60:
		return "ETH"
	case minute < 11*60:
		return "OPEN"
	case minute < 13*60+30:
		return "MIDDAY"
	default:
		return "CLOSE"
	}
}

func holdDurationBucket(d time.Duration) string {
	switch {
	case d < 5*time.Minute:
		return "<5m"
	case d < 15*time.Minute:
		return "5–15m"
	case d < 30*time.Minute:
		return "15–30m"
	case d < 60*time.Minute:
		return "30–60m"
	default:
		return "60m+"
	}
}

func outcomeLabel(outcome c.CloseOutcome, v decimal.Decimal) string {
	switch c.ClassifyCloseOutcome(outcome, v.Sign()) {
	case 1:
		return "WIN"
	case -1:
		return "LOSS"
	default:
		return "BREAKEVEN"
	}
}

func cleanDec(d decimal.Decimal) string {
	s := d.String()
	if strings.Contains(s, ".") {
		s = strings.TrimRight(s, "0")
		s = strings.TrimRight(s, ".")
	}
	if s == "" || s == "-0" {
		return "0"
	}
	return s
}

func signedDec(d decimal.Decimal) string {
	s := cleanDec(d)
	if d.IsPositive() {
		return "+" + s
	}
	return s
}

func fmtOptDec(d *decimal.Decimal, maxPlaces int32) *string {
	if d == nil {
		return nil
	}
	s := cleanDec(d.Round(maxPlaces))
	return &s
}

func hasTagFold(tags []string, target string) bool {
	targetLow := strings.ToLower(strings.TrimSpace(target))
	for _, tag := range tags {
		low := strings.ToLower(strings.TrimSpace(tag))
		if low == targetLow || strings.HasPrefix(low, targetLow+" /") || strings.HasPrefix(low, targetLow+"/") {
			return true
		}
	}
	return false
}

func containsAny(haystack string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(haystack, n) {
			return true
		}
	}
	return false
}

func uniqueStrings(in []string) []string {
	seen := make(map[string]bool, len(in))
	var out []string
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}
