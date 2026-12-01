package journal

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

var errReviewConflict = errors.New("Review was modified in another session; reload and retry")

type Option func(*service)

func WithMacroProvider(fn func(string) []c.MacroEvent) Option {
	return func(s *service) { s.macroProvider = fn }
}
func WithOnReviewSaved(fn func(context.Context, *sql.DB, string, string)) Option {
	return func(s *service) { s.onReviewSaved = fn }
}

func syncReviewItems(items *c.List[c.ReviewItem], titles *c.List[string]) {
	if len(*items) > 0 {
		*titles = c.List[string]{}
		for _, item := range *items {
			if strings.TrimSpace(item.Title) != "" {
				*titles = append(*titles, item.Title)
			}
		}
	} else {
		*items = c.List[c.ReviewItem]{}
		for _, title := range *titles {
			*items = append(*items, c.ReviewItem{Title: title})
		}
	}
}

func readReviewMeta(ctx context.Context, q Queryer, v *c.DailyReview) error {
	var worked, didnt, prompts, provenance string
	err := q.QueryRowContext(ctx, `SELECT revision,worked_items_json,didnt_items_json,reflection_prompts_json,ai_provenance_json FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, v.WorkbookID, v.TradingDay).Scan(&v.Revision, &worked, &didnt, &prompts, &provenance)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil {
		for _, field := range []struct {
			raw string
			dst any
		}{{worked, &v.Conclusion.WorkedItems}, {didnt, &v.Conclusion.DidntItems}, {prompts, &v.Conclusion.ReflectionPrompts}, {provenance, &v.AIProvenance}} {
			if err := json.Unmarshal([]byte(field.raw), field.dst); err != nil {
				return err
			}
		}
	}
	if len(v.Conclusion.WorkedItems) == 0 {
		v.Conclusion.WorkedItems = nil
	}
	if len(v.Conclusion.DidntItems) == 0 {
		v.Conclusion.DidntItems = nil
	}
	syncReviewItems(&v.Conclusion.WorkedItems, &v.Conclusion.WhatWorked)
	syncReviewItems(&v.Conclusion.DidntItems, &v.Conclusion.WhatDidnt)
	if v.Conclusion.ReflectionPrompts == nil {
		v.Conclusion.ReflectionPrompts = c.List[c.ReflectionPrompt]{}
	}
	if v.AIProvenance == nil {
		v.AIProvenance = map[string]c.AIProvenanceEntry{}
	}
	v.DailyReviewInput.AIProvenance = v.AIProvenance
	return nil
}

func prepareReviewMeta(ctx context.Context, tx *sql.Tx, id, day string, in *c.DailyReviewInput) (int, error) {
	revision := 1
	err := tx.QueryRowContext(ctx, `SELECT revision FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, id, day).Scan(&revision)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if in.ExpectedRevision != nil {
		if *in.ExpectedRevision < 1 {
			return 0, invalid("expected_revision must be positive")
		}
		if *in.ExpectedRevision != revision {
			return 0, errReviewConflict
		}
	}
	syncReviewItems(&in.Conclusion.WorkedItems, &in.Conclusion.WhatWorked)
	syncReviewItems(&in.Conclusion.DidntItems, &in.Conclusion.WhatDidnt)
	if len(in.Conclusion.WorkedItems) > 500 || len(in.Conclusion.DidntItems) > 500 || len(in.Conclusion.ReflectionPrompts) > 500 {
		return 0, invalid("Review supports at most 500 items or prompts")
	}
	refs := []*string{}
	for _, item := range in.Conclusion.WorkedItems {
		refs = append(refs, item.TradeID)
	}
	for _, item := range in.Conclusion.DidntItems {
		refs = append(refs, item.TradeID)
	}
	for _, item := range in.Conclusion.ReflectionPrompts {
		refs = append(refs, item.TradeID)
	}
	for _, ref := range refs {
		if ref == nil || *ref == "" {
			continue
		}
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM trades WHERE id=? AND workbook_id=? AND trading_day=?)`, *ref, id, day).Scan(&exists); err != nil {
			return 0, err
		}
		if !exists {
			return 0, invalid("Referenced trade must belong to this workbook and day")
		}
	}
	if in.AIProvenance == nil {
		// Older clients cannot echo provenance, so omission preserves it.
		var raw string
		err := tx.QueryRowContext(ctx, `SELECT ai_provenance_json FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, id, day).Scan(&raw)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
		if err == nil {
			if err := json.Unmarshal([]byte(raw), &in.AIProvenance); err != nil {
				return 0, err
			}
		}
		if in.AIProvenance == nil {
			in.AIProvenance = map[string]c.AIProvenanceEntry{}
		}
	}
	return revision + 1, nil
}

func writeReviewMeta(ctx context.Context, tx *sql.Tx, id, day string, revision int, in c.DailyReviewInput) error {
	encoded := make([]string, 4)
	for i, v := range []any{in.Conclusion.WorkedItems, in.Conclusion.DidntItems, in.Conclusion.ReflectionPrompts, in.AIProvenance} {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		encoded[i] = string(b)
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO daily_review_meta(workbook_id,trading_day,revision,worked_items_json,didnt_items_json,reflection_prompts_json,ai_provenance_json)
 VALUES(?,?,?,?,?,?,?) ON CONFLICT(workbook_id,trading_day) DO UPDATE SET revision=daily_review_meta.revision+1,worked_items_json=excluded.worked_items_json,didnt_items_json=excluded.didnt_items_json,reflection_prompts_json=excluded.reflection_prompts_json,ai_provenance_json=excluded.ai_provenance_json,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`, id, day, revision, encoded[0], encoded[1], encoded[2], encoded[3])
	return err
}

// DayEvidenceHash is independent of input order and presentation annotations.
// Include authored and ledger fields so even a legacy writer changing evidence
// without a revision bump invalidates the saved diagnosis.
func DayEvidenceHash(workbookID, day string, trades []c.TradeDetail, rules c.RedLines) string {
	evidence := slices.Clone(trades)
	for i := range evidence {
		evidence[i].IsKeyTrade = false
		evidence[i].KeyTradeReasons = c.List[string]{}
		evidence[i].Executions = slices.Clone(evidence[i].Executions)
		sortExecutions(evidence[i].Executions)
		evidence[i].Attachments = slices.Clone(evidence[i].Attachments)
		slices.SortFunc(evidence[i].Attachments, func(a, b c.TradeAttachment) int { return cmp.Compare(a.AttachmentID, b.AttachmentID) })
	}
	slices.SortFunc(evidence, func(a, b c.TradeDetail) int { return cmp.Compare(a.ID, b.ID) })
	raw, err := json.Marshal(struct {
		WorkbookID, Day string
		Trades          []c.TradeDetail
		Rules           c.RedLines
	}{workbookID, day, evidence, rules})
	if err != nil {
		panic("journal evidence contains an unencodable value: " + err.Error())
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func readLatestAIRun(ctx context.Context, q Queryer, id, day, currentHash string) (*c.AIRunSummary, error) {
	rows, err := q.QueryContext(ctx, `SELECT id,scope,model,prompt_version,evidence_hash,zen_redacted,created_at,output_json FROM ai_runs WHERE workbook_id=? AND trading_day=? AND scope='DAY_DIAGNOSIS'`, id, day)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// Parse timestamps to handle equivalent zones and fractional-second formats.
	var latest *c.AIRunSummary
	var latestOutput string
	for rows.Next() {
		var run c.AIRunSummary
		var at, raw string
		if err := rows.Scan(&run.ID, &run.Scope, &run.Model, &run.PromptVersion, &run.EvidenceHash, &run.ZenRedacted, &at, &raw); err != nil {
			return nil, err
		}
		run.CreatedAt, err = time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return nil, err
		}
		run.Stale = run.EvidenceHash != currentHash
		if latest == nil || run.CreatedAt.After(latest.CreatedAt) || (run.CreatedAt.Equal(latest.CreatedAt) && run.ID > latest.ID) {
			copy := run
			latest = &copy
			latestOutput = raw
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if latest != nil {
		if err := json.Unmarshal([]byte(latestOutput), &latest.Output); err != nil {
			return nil, err
		}
	}
	return latest, nil
}
