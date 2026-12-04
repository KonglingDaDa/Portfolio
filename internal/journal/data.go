package journal

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/intraday"
	"portfolio/internal/intraday/tradequery"
)

// Queryer lets journal reads and export share a single SQLite snapshot.
type Queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func GetWorkbook(ctx context.Context, q Queryer, id string) (c.Workbook, error) {
	return scanWorkbook(q.QueryRowContext(ctx, "SELECT "+workbookColumns+" FROM workbooks WHERE id=?", id))
}

const workbookColumns = "id,name,kind,include_in_stats,sort_order,is_archived,created_at"

type scanner interface{ Scan(...any) error }

func scanWorkbook(row scanner) (v c.Workbook, err error) {
	var created string
	if err = row.Scan(&v.ID, &v.Name, &v.Kind, &v.IncludeInStats, &v.SortOrder, &v.IsArchived, &created); err == nil {
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
	}
	return v, err
}

const journalTradeScope = `trades.workbook_id = :workbook AND (:day = '' OR trades.trading_day = :day)
	AND (:ids = '' OR trades.id IN (SELECT value FROM json_each(NULLIF(:ids, ''))))`

// ReadTrades selects workbook-scoped trades. IDs, when supplied, are an allowlist.
// Results are in chronological entry order; SQLite text timestamp order is not
// sufficient for ties between whole and fractional seconds.
func ReadTrades(ctx context.Context, q Queryer, workbook, day string, ids []string, details bool) (c.List[c.TradeDetail], error) {
	const query = `SELECT id,workbook_id,symbol,raw_symbol,trading_day,opened_at,closed_at,weekday,direction,trade_style,total_qty,avg_entry_price,avg_exit_price,initial_stop_price,target_price,multiplier_snapshot,gross_pnl,total_fees,net_pnl,initial_risk_1r,planned_r,realized_r,is_manual_r,mae_price,mfe_price,mae_r,mfe_r,market_cycle,always_in,setup_tags_json,mistake_tags_json,plan_adherence,grade,notes_md,screenshot_attachment_id,import_batch_id,` + tradequery.AttachmentCount + `, ` + intraday.ReviewMetaColumns + ` FROM trades ` + intraday.ReviewMetaJoin + ` WHERE ` + journalTradeScope
	var allowlist string
	if len(ids) > 0 {
		encoded, err := json.Marshal(ids)
		if err != nil {
			return nil, err
		}
		allowlist = string(encoded)
	}
	args := []any{sql.Named("workbook", workbook), sql.Named("day", day), sql.Named("ids", allowlist)}
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list c.List[c.TradeDetail]
	for rows.Next() {
		v, err := scanTrade(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, c.TradeDetail{Trade: v})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if details && len(list) != 0 {
		byID := make(map[string]*c.TradeDetail, len(list))
		for i := range list {
			byID[list[i].ID] = &list[i]
		}
		if err := readExecutions(ctx, q, args, byID); err != nil {
			return nil, err
		}
		if err := tradequery.ReadAttachments(ctx, q, byID); err != nil {
			return nil, err
		}
	}
	sortTrades(list, "OPENED_ASC")
	return list, nil
}

func scanTrade(row scanner) (v c.Trade, err error) {
	v.KeyTradeReasons = c.List[string]{}
	var opened, setup, mistakes string
	var closed *string
	if err = row.Scan(&v.ID, &v.WorkbookID, &v.Symbol, &v.RawSymbol, &v.TradingDay, &opened, &closed, &v.Weekday, &v.Direction, &v.TradeStyle, &v.TotalQty, &v.AvgEntryPrice, &v.AvgExitPrice, &v.InitialStopPrice, &v.TargetPrice, &v.MultiplierSnapshot, &v.GrossPnL, &v.TotalFees, &v.NetPnL, &v.InitialRisk1R, &v.PlannedR, &v.RealizedR, &v.IsManualR, &v.MAEPrice, &v.MFEPrice, &v.MAER, &v.MFER, &v.MarketCycle, &v.AlwaysIn, &setup, &mistakes, &v.PlanAdherence, &v.Grade, &v.NotesMD, &v.ScreenshotAttachmentID, &v.ImportBatchID, &v.AttachmentCount, &v.Revision, &v.LessonSummaryMD, &v.SignalBarQuality, &v.EntryOrderType, &v.OpenType, &v.RefAligned, &v.CloseOutcome); err != nil {
		return v, err
	}
	if v.OpenedAt, err = time.Parse(time.RFC3339Nano, opened); err != nil {
		return v, err
	}
	if closed != nil {
		t, err := time.Parse(time.RFC3339Nano, *closed)
		if err != nil {
			return v, err
		}
		v.ClosedAt = &t
	}
	if err = json.Unmarshal([]byte(setup), &v.SetupTags); err != nil {
		return v, err
	}
	err = json.Unmarshal([]byte(mistakes), &v.MistakeTags)
	return v, err
}

func readExecutions(ctx context.Context, q Queryer, args []any, byID map[string]*c.TradeDetail) error {
	const query = `SELECT e.id,e.trade_id,e.executed_at,e.action,e.qty,e.price,e.fee,e.leg_note,e.sort_order FROM trade_executions e JOIN trades ON trades.id=e.trade_id WHERE ` + journalTradeScope
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var v c.TradeExecution
		var stamp string
		if err := rows.Scan(&v.ID, &v.TradeID, &stamp, &v.Action, &v.Qty, &v.Price, &v.Fee, &v.LegNote, &v.SortOrder); err != nil {
			return err
		}
		v.ExecutedAt, err = time.Parse(time.RFC3339Nano, stamp)
		if err != nil {
			return err
		}
		if t := byID[v.TradeID]; t != nil {
			t.Executions = append(t.Executions, v)
		} else {
			return fmt.Errorf("execution references absent trade %q", v.TradeID)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, t := range byID {
		sortExecutions(t.Executions)
	}
	return nil
}

const reviewColumns = `daily_grade,grade_comment,executive_summary,edge_note,danger_note,market_phases_json,my_chart_attachment_id,ref_chart_attachment_id,ref_source_title,ref_source_url,ref_english_text,ref_chinese_translation,execution_notes_json,what_worked_json,what_didnt_json,lessons_json,linked_pattern_ids_json,scratchpad_md,updated_at`

// ReadReview reads authored sections only. An absent review is a valid blank day.
func ReadReview(ctx context.Context, q Queryer, workbook, day string) (c.DailyReview, error) {
	v := c.DailyReview{WorkbookID: workbook, TradingDay: day, Revision: 1, AIProvenance: map[string]c.AIProvenanceEntry{}}
	v.Overview.DailyGrade = c.GradeNone
	var phases, notes, worked, didnt, lessons, links, updated string
	err := q.QueryRowContext(ctx, "SELECT "+reviewColumns+" FROM daily_reviews WHERE workbook_id=? AND trading_day=?", workbook, day).Scan(
		&v.Overview.DailyGrade, &v.Overview.GradeComment, &v.Overview.ExecutiveSummary, &v.Overview.EdgeNote, &v.Overview.DangerNote, &phases, &v.Reference.MyChartAttachmentID, &v.Reference.RefChartAttachmentID, &v.Reference.RefSourceTitle, &v.Reference.RefSourceURL, &v.Reference.RefEnglishText, &v.Reference.RefChineseTranslation, &notes, &worked, &didnt, &lessons, &links, &v.Scratchpad.Markdown, &updated,
	)
	if err == sql.ErrNoRows {
		return v, readReviewMeta(ctx, q, &v)
	}
	if err != nil {
		return v, err
	}
	for _, x := range []struct {
		raw  string
		dest any
	}{{phases, &v.Overview.MarketPhases}, {notes, &v.Execution.Notes}, {worked, &v.Conclusion.WhatWorked}, {didnt, &v.Conclusion.WhatDidnt}, {lessons, &v.Conclusion.Lessons}, {links, &v.Conclusion.LinkedPatternIDs}} {
		if err := json.Unmarshal([]byte(x.raw), x.dest); err != nil {
			return v, err
		}
	}
	t, err := time.Parse(time.RFC3339Nano, updated)
	if err != nil {
		return v, err
	}
	v.UpdatedAt, v.HasReview = &t, true
	return v, readReviewMeta(ctx, q, &v)
}

func ReadPatterns(ctx context.Context, q Queryer, ids []string) (c.List[c.PatternCard], error) {
	var out c.List[c.PatternCard]
	// A removed card may still be referenced by historical review JSON.
	for _, id := range ids {
		var v c.PatternCard
		var created string
		err := q.QueryRowContext(ctx, `SELECT id,title,category,summary,book_name,chapter_ref,print_page,pdf_page,is_book_explicit,attachment_id,created_at FROM pattern_cards WHERE id=?`, id).Scan(&v.ID, &v.Title, &v.Category, &v.Summary, &v.BookName, &v.ChapterRef, &v.PrintPage, &v.PDFPage, &v.IsBookExplicit, &v.AttachmentID, &created)
		if err == sql.ErrNoRows {
			continue
		}
		if err != nil {
			return nil, err
		}
		v.CreatedAt, err = time.Parse(time.RFC3339Nano, created)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

func ReviewDays(ctx context.Context, q Queryer, workbook string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT trading_day FROM daily_reviews WHERE workbook_id=? UNION SELECT trading_day FROM trades WHERE workbook_id=? ORDER BY trading_day`, workbook, workbook)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var days []string
	for rows.Next() {
		var day string
		if err := rows.Scan(&day); err != nil {
			return nil, err
		}
		days = append(days, day)
	}
	return days, rows.Err()
}
