package exporter

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	c "portfolio/internal/contracts"
	"portfolio/internal/journal"
	"portfolio/internal/memory"
)

func loadTradeMetadata(ctx context.Context, q journal.Queryer, workbook string, trades []c.TradeDetail) error {
	byID := map[string]*c.TradeDetail{}
	for i := range trades {
		byID[trades[i].ID] = &trades[i]
	}
	rows, err := q.QueryContext(ctx, `SELECT m.trade_id,m.lesson_summary_md FROM trade_review_meta m JOIN trades t ON t.id=m.trade_id WHERE t.workbook_id=?`, workbook)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, lesson string
		if err = rows.Scan(&id, &lesson); err != nil {
			return err
		}
		if t := byID[id]; t != nil {
			t.LessonSummaryMD = lesson
		}
	}
	return rows.Err()
}
func loadDayMetadata(ctx context.Context, q journal.Queryer, v *c.DailyReview) error {
	var worked, didnt, prompts, provenance string
	err := q.QueryRowContext(ctx, `SELECT worked_items_json,didnt_items_json,reflection_prompts_json,ai_provenance_json FROM daily_review_meta WHERE workbook_id=? AND trading_day=?`, v.WorkbookID, v.TradingDay).Scan(&worked, &didnt, &prompts, &provenance)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, field := range []struct {
		raw  string
		dest any
	}{{worked, &v.Conclusion.WorkedItems}, {didnt, &v.Conclusion.DidntItems}, {prompts, &v.Conclusion.ReflectionPrompts}, {provenance, &v.AIProvenance}} {
		if err = json.Unmarshal([]byte(field.raw), field.dest); err != nil {
			return err
		}
	}
	return nil
}
func writeTradeLink(b *strings.Builder, id *string) {
	if id != nil && *id != "" {
		fmt.Fprintf(b, "\n- 关联交易 ID: `%s`\n", *id)
	}
}
func writeReviewItems(b *strings.Builder, items []c.ReviewItem, legacy []string) {
	if len(items) == 0 {
		for _, s := range legacy {
			fmt.Fprintf(b, "- %s\n", s)
		}
		return
	}
	for _, item := range items {
		writeReviewHeading(b, "####", item.Title)
		fmt.Fprintf(b, "%s\n", item.Detail)
		writeTradeLink(b, item.TradeID)
	}
}

func writeReviewHeading(b *strings.Builder, level, title string) {
	if strings.HasPrefix(title, "\n\n"+draftMarker) {
		b.WriteString("\n\n" + draftMarker)
		title = strings.TrimPrefix(title, "\n\n"+draftMarker)
	}
	fmt.Fprintf(b, "\n%s %s\n\n", level, title)
}

const draftMarker = "> [AI 草稿·未确认]\n\n"

// Place the marker on a paragraph line, including when a field is rendered as
// a heading or list item. Clone collection storage to avoid mutating callers.
func markUnconfirmed(v c.DailyReview) c.DailyReview {
	mark := func(text, path string) string {
		if text != "" && memory.Unconfirmed(v.AIProvenance, path) {
			return "\n\n" + draftMarker + text
		}
		return text
	}
	v.Overview.ExecutiveSummary = mark(v.Overview.ExecutiveSummary, "overview.executive_summary")
	v.Overview.GradeComment = mark(v.Overview.GradeComment, "overview.grade_comment")
	v.Overview.EdgeNote = mark(v.Overview.EdgeNote, "overview.edge_note")
	v.Overview.DangerNote = mark(v.Overview.DangerNote, "overview.danger_note")
	v.Overview.MarketPhases = append(c.List[c.MarketPhase](nil), v.Overview.MarketPhases...)
	for i := range v.Overview.MarketPhases {
		p := &v.Overview.MarketPhases[i]
		root := fmt.Sprintf("overview.market_phases.%d", i)
		p.Title = mark(p.Title, root+".title")
		p.Narrative = mark(p.Narrative, root+".narrative")
	}
	v.Reference.RefSourceTitle = mark(v.Reference.RefSourceTitle, "reference.ref_source_title")
	v.Reference.RefEnglishText = mark(v.Reference.RefEnglishText, "reference.ref_english_text")
	v.Reference.RefChineseTranslation = mark(v.Reference.RefChineseTranslation, "reference.ref_chinese_translation")
	v.Execution.Notes = append(c.List[c.ExecutionNote](nil), v.Execution.Notes...)
	for i := range v.Execution.Notes {
		n := &v.Execution.Notes[i]
		n.Comment = mark(n.Comment, fmt.Sprintf("execution.notes.%d.comment", i))
	}
	v.Conclusion.WorkedItems = append(c.List[c.ReviewItem](nil), v.Conclusion.WorkedItems...)
	v.Conclusion.DidntItems = append(c.List[c.ReviewItem](nil), v.Conclusion.DidntItems...)
	for _, collection := range []struct {
		key   string
		items []c.ReviewItem
	}{{"worked_items", v.Conclusion.WorkedItems}, {"didnt_items", v.Conclusion.DidntItems}} {
		for i := range collection.items {
			item := &collection.items[i]
			root := fmt.Sprintf("conclusion.%s.%d", collection.key, i)
			item.Title = mark(item.Title, root+".title")
			item.Detail = mark(item.Detail, root+".detail")
		}
	}
	v.Conclusion.WhatWorked = append(c.List[string](nil), v.Conclusion.WhatWorked...)
	v.Conclusion.WhatDidnt = append(c.List[string](nil), v.Conclusion.WhatDidnt...)
	for i := range v.Conclusion.WhatWorked {
		v.Conclusion.WhatWorked[i] = mark(v.Conclusion.WhatWorked[i], fmt.Sprintf("conclusion.what_worked.%d", i))
	}
	for i := range v.Conclusion.WhatDidnt {
		v.Conclusion.WhatDidnt[i] = mark(v.Conclusion.WhatDidnt[i], fmt.Sprintf("conclusion.what_didnt.%d", i))
	}
	v.Conclusion.Lessons = append(c.List[c.Lesson](nil), v.Conclusion.Lessons...)
	for i := range v.Conclusion.Lessons {
		l := &v.Conclusion.Lessons[i]
		root := fmt.Sprintf("conclusion.lessons.%d", i)
		l.Title = mark(l.Title, root+".title")
		l.Action = mark(l.Action, root+".action")
	}
	v.Conclusion.ReflectionPrompts = append(c.List[c.ReflectionPrompt](nil), v.Conclusion.ReflectionPrompts...)
	for i := range v.Conclusion.ReflectionPrompts {
		p := &v.Conclusion.ReflectionPrompts[i]
		root := fmt.Sprintf("conclusion.reflection_prompts.%d", i)
		p.Question = mark(p.Question, root+".question")
		p.Evidence = mark(p.Evidence, root+".evidence")
	}
	v.Scratchpad.Markdown = mark(v.Scratchpad.Markdown, "scratchpad.markdown")
	return v
}
