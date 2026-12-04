package intraday

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	c "portfolio/internal/contracts"
)

const ReviewMetaColumns = `COALESCE(meta.revision,1), COALESCE(meta.lesson_summary_md,''), COALESCE(meta.signal_bar_quality,''), COALESCE(meta.entry_order_type,''), COALESCE(meta.open_type,''), COALESCE(meta.ref_aligned,0), COALESCE(outcome.close_outcome,'')`
const ReviewMetaJoin = ` LEFT JOIN trade_review_meta meta ON meta.trade_id=trades.id LEFT JOIN trade_close_outcomes outcome ON outcome.trade_id=trades.id `

var errReviewConflict = errors.New("Trade was modified in another session; reload and retry")

func validateReview(p c.TradeReviewPatch) error {
	if p.CloseOutcome != nil && !c.ValidCloseOutcome(*p.CloseOutcome) {
		return invalidRequest("Invalid close_outcome")
	}
	if p.ExpectedRevision != nil && *p.ExpectedRevision < 1 {
		return invalidRequest("expected_revision must be positive")
	}
	if p.RefAligned != nil && (*p.RefAligned < -1 || *p.RefAligned > 1) {
		return invalidRequest("ref_aligned must be -1, 0 or 1")
	}
	if p.TradeStyle != nil && !slices.Contains([]c.TradeStyle{c.TradeStyleSwing, c.TradeStyleScalp}, *p.TradeStyle) {
		return invalidRequest("Invalid trade_style")
	}
	if p.Grade != nil && !slices.Contains([]c.Grade{c.GradeA, c.GradeB, c.GradeC, c.GradeF, c.GradeNone}, *p.Grade) {
		return invalidRequest("Invalid grade")
	}
	if p.PlanAdherence != nil && !slices.Contains([]c.PlanAdherence{c.PlanAdherenceOnPlan, c.PlanAdherencePartial, c.PlanAdherenceOffPlan, c.PlanAdherenceUnrated}, *p.PlanAdherence) {
		return invalidRequest("Invalid plan_adherence")
	}
	for _, f := range []struct {
		name  string
		value *string
		max   int
	}{
		{"notes_md", p.NotesMD, 100000}, {"lesson_summary_md", p.LessonSummaryMD, 20000},
		{"market_cycle", p.MarketCycle, 200}, {"always_in", p.AlwaysIn, 200}, {"signal_bar_quality", p.SignalBarQuality, 200}, {"entry_order_type", p.EntryOrderType, 200}, {"open_type", p.OpenType, 200},
	} {
		if f.value != nil && utf8.RuneCountInString(*f.value) > f.max {
			return invalidRequest(f.name + " exceeds maximum length")
		}
	}
	for _, tags := range []*[]string{p.SetupTags, p.MistakeTags} {
		if tags == nil {
			continue
		}
		if len(*tags) > 100 {
			return invalidRequest("At most 100 tags are allowed")
		}
		for _, tag := range *tags {
			if utf8.RuneCountInString(tag) > 200 {
				return invalidRequest("Tag exceeds maximum length")
			}
		}
	}
	return nil
}

func assign[T any](dst *T, src *T) {
	if src != nil {
		*dst = *src
	}
}

func applyMeta(t *c.Trade, p c.TradeReviewPatch) {
	assign(&t.CloseOutcome, p.CloseOutcome)
	assign(&t.LessonSummaryMD, p.LessonSummaryMD)
	assign(&t.SignalBarQuality, p.SignalBarQuality)
	assign(&t.EntryOrderType, p.EntryOrderType)
	assign(&t.OpenType, p.OpenType)
	assign(&t.RefAligned, p.RefAligned)
}

func inputMeta(in c.TradeInput) c.TradeReviewPatch {
	return c.TradeReviewPatch{CloseOutcome: in.CloseOutcome, ExpectedRevision: in.ExpectedRevision, LessonSummaryMD: in.LessonSummaryMD, SignalBarQuality: in.SignalBarQuality, EntryOrderType: in.EntryOrderType, OpenType: in.OpenType, RefAligned: in.RefAligned}
}

func writeReviewMeta(ctx context.Context, tx *sql.Tx, t *c.Trade) error {
	// The database connection uses BEGIN IMMEDIATE; the read/check/write sequence
	// is serialized with all other writers, including legacy PUT callers.
	err := tx.QueryRowContext(ctx, `INSERT INTO trade_review_meta(trade_id,revision,lesson_summary_md,signal_bar_quality,entry_order_type,open_type,ref_aligned)
 VALUES (?,?,?,?,?,?,?) ON CONFLICT(trade_id) DO UPDATE SET revision=trade_review_meta.revision+1,
 lesson_summary_md=excluded.lesson_summary_md,signal_bar_quality=excluded.signal_bar_quality,
 entry_order_type=excluded.entry_order_type,open_type=excluded.open_type,ref_aligned=excluded.ref_aligned,
 updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING revision`, t.ID, t.Revision, t.LessonSummaryMD, t.SignalBarQuality, t.EntryOrderType, t.OpenType, t.RefAligned).Scan(&t.Revision)
	return err
}

func preserveChecklist(old, next string) string {
	const marker = "<!-- entry-checklist -->"
	// The ledger owns the immutable checklist, including when the client
	// supplies a forged, truncated, or duplicate marker.
	if i := strings.Index(next, marker); i >= 0 {
		next = next[:i]
	}
	if i := strings.Index(old, marker); i >= 0 {
		if next != "" && !strings.HasSuffix(next, "\n") {
			next += "\n\n"
		}
		next += old[i:]
	}
	return next
}

func (s ledger) patchReview(w http.ResponseWriter, r *http.Request) {
	var patch *c.TradeReviewPatch
	if err := c.DecodeJSON(w, r, &patch, 2<<20); err != nil || patch == nil {
		replyError(w, r, invalidRequest("Expected trade review JSON"))
		return
	}
	if err := validateReview(*patch); err != nil {
		replyError(w, r, err)
		return
	}
	ctx := r.Context()
	out, err := transact(ctx, s.db, func(tx *sql.Tx) (c.TradeDetail, error) {
		t, err := readDetail(ctx, tx, r.PathValue("id"))
		if err != nil {
			return t, err
		}
		if patch.ExpectedRevision != nil && *patch.ExpectedRevision != t.Revision {
			return t, errReviewConflict
		}
		if t.ClosedAt == nil && patch.CloseOutcome != nil && *patch.CloseOutcome != c.CloseOutcomeUnset {
			return t, invalidRequest("持仓中交易不能设置平仓结果")
		}
		assign(&t.TradeStyle, patch.TradeStyle)
		assign(&t.MarketCycle, patch.MarketCycle)
		assign(&t.AlwaysIn, patch.AlwaysIn)
		assign(&t.PlanAdherence, patch.PlanAdherence)
		assign(&t.Grade, patch.Grade)
		if patch.SetupTags != nil {
			t.SetupTags = c.List[string](*patch.SetupTags)
		}
		if patch.MistakeTags != nil {
			t.MistakeTags = c.List[string](*patch.MistakeTags)
		}
		if patch.NotesMD != nil {
			t.NotesMD = preserveChecklist(t.NotesMD, *patch.NotesMD)
		}
		applyMeta(&t.Trade, *patch)
		setups, err := json.Marshal(t.SetupTags)
		if err != nil {
			return t, err
		}
		mistakes, err := json.Marshal(t.MistakeTags)
		if err != nil {
			return t, err
		}
		_, err = tx.ExecContext(ctx, `UPDATE trades SET trade_style=?,market_cycle=?,always_in=?,setup_tags_json=?,mistake_tags_json=?,plan_adherence=?,grade=?,notes_md=? WHERE id=?`, t.TradeStyle, t.MarketCycle, t.AlwaysIn, string(setups), string(mistakes), t.PlanAdherence, t.Grade, t.NotesMD, t.ID)
		if err != nil {
			return t, err
		}
		t.Revision++
		if err = writeReviewMeta(ctx, tx, &t.Trade); err != nil {
			return t, err
		}
		if err = writeCloseOutcome(ctx, tx, &t.Trade); err != nil {
			return t, err
		}
		return readDetail(ctx, tx, t.ID)
	})
	if err != nil {
		replyError(w, r, err)
		return
	}
	if s.onReviewSaved != nil {
		s.onReviewSaved(ctx, s.db, out.WorkbookID, out.TradingDay)
	}
	c.WriteJSON(w, http.StatusOK, out)
}
