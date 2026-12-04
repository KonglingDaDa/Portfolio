// Package exporter produces self-contained journal ZIP archives.
package exporter

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/journal"
)

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	mux.HandleFunc("POST "+c.APIPrefix+"/export", func(w http.ResponseWriter, r *http.Request) { serveExport(w, r, database, stateDir) })
}

const tableName = "Journal"

var errUnknownSelection = errors.New("Workbook or selected trades not found")

func serveExport(w http.ResponseWriter, r *http.Request, db *sql.DB, stateDir string) {
	var in *c.ExportRequest
	if err := c.DecodeJSON(w, r, &in, 128<<10); err != nil || in == nil {
		c.WriteError(w, 400, c.CodeInvalidRequest, "Expected export request JSON")
		return
	}
	ids, err := validate(*in)
	if err != nil {
		c.WriteError(w, 400, c.CodeInvalidRequest, err.Error())
		return
	}
	// Stage on a private temporary file. A missing or corrupt attachment yields
	// a JSON error instead of truncating an already announced ZIP download.
	f, err := os.CreateTemp("", "portfolio-journal-*.zip")
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	defer func() {
		if err := f.Close(); err != nil {
			slog.Warn("close staged export", "error", err)
		}
		if err := os.Remove(f.Name()); err != nil {
			slog.Warn("remove staged export", "error", err)
		}
	}()
	if err := build(r.Context(), f, db, stateDir, *in, ids); err != nil {
		if errors.Is(err, errUnknownSelection) {
			c.WriteError(w, 404, c.CodeNotFound, err.Error())
		} else {
			c.InternalError(w, r, err)
		}
		return
	}
	size, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		c.InternalError(w, r, err)
		return
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		c.InternalError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="journal-`+strings.ToLower(string(in.Format))+`.zip"`)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "no-store")
	if _, err := io.Copy(w, f); err != nil {
		slog.WarnContext(r.Context(), "stream journal ZIP", "error", err)
	}
}

func validate(in c.ExportRequest) ([]string, error) {
	switch in.Format {
	case c.ExportFormatMarkdown, c.ExportFormatNotion:
	default:
		return nil, errors.New("Format must be MARKDOWN or NOTION")
	}
	if strings.TrimSpace(in.WorkbookID) == "" {
		return nil, errors.New("workbook_id is required")
	}
	noIDs := in.TradeID == nil && len(in.TradeIDs) == 0
	switch in.Scope {
	case c.ExportScopeWorkbook:
		if in.TradingDay == nil && noIDs {
			return nil, nil
		}
	case c.ExportScopeDay:
		if in.TradingDay != nil && noIDs && safeDay(*in.TradingDay) {
			return nil, nil
		}
	case c.ExportScopeTrade:
		if in.TradingDay == nil && in.TradeID != nil && strings.TrimSpace(*in.TradeID) != "" && len(in.TradeIDs) == 0 {
			return []string{*in.TradeID}, nil
		}
	case c.ExportScopeTrades:
		if in.TradingDay == nil && in.TradeID == nil && len(in.TradeIDs) > 0 && len(in.TradeIDs) <= 500 {
			seen := map[string]bool{}
			for _, id := range in.TradeIDs {
				if strings.TrimSpace(id) == "" || seen[id] {
					return nil, errors.New("trade_ids must be nonempty and unique")
				}
				seen[id] = true
			}
			return in.TradeIDs, nil
		}
	}
	return nil, errors.New("Scope does not match required trading_day, trade_id, or trade_ids")
}

func build(ctx context.Context, dst io.Writer, db *sql.DB, stateDir string, in c.ExportRequest, ids []string) error {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := journal.GetWorkbook(ctx, tx, in.WorkbookID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errUnknownSelection
		}
		return err
	}
	day := ""
	if in.TradingDay != nil {
		day = *in.TradingDay
	}
	trades, err := journal.ReadTrades(ctx, tx, in.WorkbookID, day, ids, true)
	if err != nil {
		return err
	}
	if len(ids) != 0 && len(trades) != len(ids) {
		return errUnknownSelection
	}
	if err := loadTradeMetadata(ctx, tx, in.WorkbookID, trades); err != nil {
		return err
	}
	var days []string
	switch in.Scope {
	case c.ExportScopeWorkbook:
		days, err = journal.ReviewDays(ctx, tx, in.WorkbookID)
		if err != nil {
			return err
		}
	case c.ExportScopeDay:
		days = []string{day}
	}
	byDay := make(map[string][]c.TradeDetail)
	for _, t := range trades {
		byDay[t.TradingDay] = append(byDay[t.TradingDay], t)
	}
	archive := zip.NewWriter(dst)
	exp := packageWriter{zip: archive, q: tx, stateDir: stateDir, attachments: map[string]string{}, images: map[string]bool{}}
	if in.Format == c.ExportFormatNotion {
		exp.dir = tableName
	}
	for i, t := range trades {
		if !safeDay(t.TradingDay) {
			return fmt.Errorf("invalid stored trading day for %s", t.ID)
		}
		if err := exp.page(ctx, tradePage(t, i+1)); err != nil {
			return err
		}
	}
	for _, d := range days {
		if !safeDay(d) {
			return errors.New("invalid stored trading day")
		}
		v, err := journal.ReadDay(ctx, tx, in.WorkbookID, d, byDay[d])
		if err != nil {
			return err
		}
		if err := loadDayMetadata(ctx, tx, &v); err != nil {
			return err
		}
		if err := exp.page(ctx, dayPage(v)); err != nil {
			return err
		}
	}
	if in.Format == c.ExportFormatNotion {
		if err := exp.properties(); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return archive.Close()
}

type page struct {
	title, date, time, symbol, direction, style, net, R, grade, closeOutcome string
	weekday                                                                  int
	setup, mistakes                                                          []string
	body                                                                     string
}

const columns = "Title,Date,Weekday,Time,Symbol,Direction,Style,Net P&L,Realized R,Grade,Setup Tags,Mistake Tags,Close Outcome"

func (p page) csvRow() []string {
	return []string{p.title, p.date, time.Weekday(p.weekday).String(), p.time, p.symbol, p.direction, p.style, p.net, p.R, p.grade, strings.Join(p.setup, ", "), strings.Join(p.mistakes, ", "), p.closeOutcome}
}
func (p page) frontmatter() string {
	var b strings.Builder
	b.WriteString("---\n")
	yaml := func(key string, v any) { encoded, _ := json.Marshal(v); fmt.Fprintf(&b, "%s: %s\n", key, encoded) }
	yaml("title", p.title)
	yaml("date", p.date)
	yaml("weekday", time.Weekday(p.weekday).String())
	yaml("time", p.time)
	yaml("symbol", p.symbol)
	yaml("direction", p.direction)
	yaml("trade_style", p.style)
	yaml("net_pnl", p.net)
	if p.R != "" {
		yaml("realized_r", p.R)
	} else {
		yaml("realized_r", nil)
	}
	yaml("grade", p.grade)
	yaml("close_outcome", p.closeOutcome)
	yaml("setup_tags", c.List[string](p.setup))
	yaml("mistake_tags", c.List[string](p.mistakes))
	b.WriteString("---\n\n")
	return b.String()
}

func tradePage(t c.TradeDetail, ordinal int) page {
	p := page{title: fmt.Sprintf("Trade %s %04d", t.TradingDay, ordinal), date: t.TradingDay, weekday: t.Weekday, time: t.OpenedAt.Format(time.RFC3339Nano), symbol: t.Symbol, direction: string(t.Direction), style: string(t.TradeStyle), net: t.NetPnL.String(), grade: string(t.Grade), closeOutcome: string(t.CloseOutcome), setup: t.SetupTags, mistakes: t.MistakeTags}
	if t.RealizedR != nil {
		p.R = t.RealizedR.String()
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# %s · %s %s\n\n- Trade ID: `%s`\n- Execution grade: %s / %s\n", p.title, t.Symbol, t.Direction, t.ID, t.Grade, t.PlanAdherence)
	fmt.Fprintf(&b, "- Close outcome: %s\n", t.CloseOutcome)
	for _, detail := range []struct {
		label string
		value *c.Decimal
	}{
		{"Quantity", t.TotalQty}, {"Average entry", t.AvgEntryPrice}, {"Average exit", t.AvgExitPrice}, {"Initial stop", t.InitialStopPrice}, {"Target", t.TargetPrice}, {"Gross P&L", t.GrossPnL}, {"Initial risk (1R)", t.InitialRisk1R}, {"Planned R", t.PlannedR}, {"MAE price", t.MAEPrice}, {"MFE price", t.MFEPrice}, {"MAE R", t.MAER}, {"MFE R", t.MFER},
	} {
		if detail.value != nil {
			fmt.Fprintf(&b, "- %s: %s\n", detail.label, detail.value)
		}
	}
	fmt.Fprintf(&b, "- Total fees: %s\n- Multiplier: %s\n", t.TotalFees, t.MultiplierSnapshot)
	if t.ClosedAt != nil {
		fmt.Fprintf(&b, "- Closed at: %s\n", t.ClosedAt.Format(time.RFC3339Nano))
	}
	if t.MarketCycle != "" {
		fmt.Fprintf(&b, "- Market cycle: %s\n", t.MarketCycle)
	}
	if t.AlwaysIn != "" {
		fmt.Fprintf(&b, "- Always in: %s\n", t.AlwaysIn)
	}
	writeTradeImages(&b, t)
	if len(t.Executions) > 0 {
		b.WriteString("\n## Executions\n\n")
		for _, e := range t.Executions {
			fmt.Fprintf(&b, "- %s — %s %s @ %s (fee %s) %s\n", e.ExecutedAt.Format(time.RFC3339Nano), e.Action, e.Qty, e.Price, e.Fee, e.LegNote)
		}
	}
	b.WriteString("\n## 交易心得 · Notes\n\n")
	notes, checklist, hasChecklist := strings.Cut(t.NotesMD, "<!-- entry-checklist -->")
	b.WriteString(notes)
	b.WriteString("\n\n## 经验总结\n\n")
	b.WriteString(t.LessonSummaryMD)
	if hasChecklist {
		b.WriteString("\n\n### Entry checklist\n\n<!-- entry-checklist -->")
		b.WriteString(checklist)
	}
	p.body = b.String()
	return p
}

func writeTradeImages(b *strings.Builder, t c.TradeDetail) {
	for _, a := range t.Attachments {
		caption := strings.TrimSpace(strings.NewReplacer("\r", " ", "\n", " ").Replace(a.Caption))
		fmt.Fprintf(b, "\n### [%s]", a.Category)
		if caption != "" {
			fmt.Fprintf(b, " %s", caption)
		}
		fmt.Fprintf(b, "\n\n![%s](%s)\n", a.Category, a.URL)
	}
}

func safeDay(s string) bool {
	d, err := time.Parse(time.DateOnly, s)
	return err == nil && d.Year() > 0 && d.Format(time.DateOnly) == s
}

func dayPage(v c.DailyReview) page {
	v = markUnconfirmed(v)
	date, _ := time.Parse(time.DateOnly, v.TradingDay)
	performance := v.Performance
	p := page{title: "Daily Review " + v.TradingDay, date: v.TradingDay, weekday: int(date.Weekday()), net: performance.NetPnL.String(), grade: string(v.Overview.DailyGrade)}
	if performance.RealizedR != nil {
		p.R = performance.RealizedR.String()
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# %s\n\n## 01 Overview\n\n%s\n\n%s\n\n- Edge: %s\n- Danger: %s\n- Trades: %d / Net P&L: %s\n", p.title, v.Overview.ExecutiveSummary, v.Overview.GradeComment, v.Overview.EdgeNote, v.Overview.DangerNote, performance.TradeCount, p.net)
	for _, phase := range v.Overview.MarketPhases {
		writeReviewHeading(&b, "###", phase.Title)
		fmt.Fprintf(&b, "%s\n", phase.Narrative)
		if phase.StartTime != nil {
			fmt.Fprintf(&b, "\n- Start: %s\n", *phase.StartTime)
		}
		if phase.EndTime != nil {
			fmt.Fprintf(&b, "- End: %s\n", *phase.EndTime)
		}
		if phase.FirstBar != nil {
			fmt.Fprintf(&b, "- First bar: %d\n", *phase.FirstBar)
		}
		if phase.LastBar != nil {
			fmt.Fprintf(&b, "- Last bar: %d\n", *phase.LastBar)
		}
		if phase.Bias != nil {
			fmt.Fprintf(&b, "- Bias: %s\n", *phase.Bias)
		}
		if phase.MeasuredMoveTarget != nil {
			fmt.Fprintf(&b, "- Measured move target: %s\n", phase.MeasuredMoveTarget)
		}
	}
	b.WriteString("\n## 02 Trades and reference\n\n")
	for _, t := range v.Trades {
		fmt.Fprintf(&b, "- %s · %s · %s %s · %s · close_outcome: %s\n", t.OpenedAt.Format(time.RFC3339Nano), t.ID, t.Symbol, t.Direction, t.NetPnL, t.CloseOutcome)
		writeTradeImages(&b, t)
	}
	for _, item := range []struct {
		label string
		id    *string
	}{{"My chart", v.Reference.MyChartAttachmentID}, {"Reference chart", v.Reference.RefChartAttachmentID}} {
		if item.id != nil {
			fmt.Fprintf(&b, "\n![%s](%s/attachments/%s)\n", item.label, c.APIPrefix, *item.id)
		}
	}
	fmt.Fprintf(&b, "\n%s\n\n%s\n\n### English\n\n%s\n\n### 中文\n\n%s\n\n## 03 Execution\n\n", v.Reference.RefSourceTitle, v.Reference.RefSourceURL, v.Reference.RefEnglishText, v.Reference.RefChineseTranslation)
	for _, n := range v.Execution.Notes {
		fmt.Fprintf(&b, "- %s: %s\n", n.Category, n.Comment)
	}
	b.WriteString("\n## 04 Discipline\n\n")
	for _, rule := range v.Discipline.RedLines {
		fmt.Fprintf(&b, "- %s: %s / %s (%s)\n", rule.Key, rule.Actual, rule.Threshold, rule.Status)
	}
	for _, tag := range v.Discipline.MistakeRecurrences {
		fmt.Fprintf(&b, "- %s: %d of %d trading days\n", tag.Tag, tag.DaysWithMistake, len(tag.Days))
	}
	b.WriteString("\n## 05 Conclusions\n\n### What worked\n\n")
	writeReviewItems(&b, v.Conclusion.WorkedItems, v.Conclusion.WhatWorked)
	b.WriteString("\n### What didn't\n\n")
	writeReviewItems(&b, v.Conclusion.DidntItems, v.Conclusion.WhatDidnt)
	b.WriteString("\n### Lessons\n\n")
	for _, lesson := range v.Conclusion.Lessons {
		writeReviewHeading(&b, "####", lesson.Title)
		fmt.Fprintf(&b, "%s\n", lesson.Action)
		writeTradeLink(&b, lesson.TradeID)
	}
	b.WriteString("\n### 今天值得想一想的事\n\n")
	for _, prompt := range v.Conclusion.ReflectionPrompts {
		writeReviewHeading(&b, "####", prompt.Question)
		fmt.Fprintf(&b, "%s\n", prompt.Evidence)
		writeTradeLink(&b, prompt.TradeID)
	}
	for _, card := range v.PatternCards {
		fmt.Fprintf(&b, "\n### %s\n\n%s\n\n%s %s (print %s / PDF %s)\n", card.Title, card.Summary, card.BookName, card.ChapterRef, card.PrintPage, card.PDFPage)
		if card.AttachmentID != nil {
			fmt.Fprintf(&b, "\n![Pattern chart](%s/attachments/%s)\n", c.APIPrefix, *card.AttachmentID)
		}
	}
	fmt.Fprintf(&b, "\n## 06 Scratchpad\n\n%s\n", v.Scratchpad.Markdown)
	p.body = b.String()
	return p
}

type packageWriter struct {
	zip           *zip.Writer
	q             journal.Queryer
	stateDir, dir string
	records       [][]string
	attachments   map[string]string
	images        map[string]bool
}

// Only rewrite this application's local attachment routes, never external URLs.
var attachmentURL = regexp.MustCompile(`(^|[\s(<'"])/api/v1/attachments/([A-Za-z0-9_-]+)(?:[?#][^\s<>()"']*)?($|[\s>)'"])`)

func (p *packageWriter) page(ctx context.Context, src page) error {
	var writeErr error
	body := attachmentURL.ReplaceAllStringFunc(src.body, func(match string) string {
		if writeErr != nil {
			return match
		}
		parts := attachmentURL.FindStringSubmatch(match)
		var image string
		image, writeErr = p.image(ctx, parts[2])
		return parts[1] + image + parts[3]
	})
	if writeErr != nil {
		return writeErr
	}
	w, err := p.zip.Create(path.Join(p.dir, src.title+".md"))
	if err != nil {
		return err
	}
	if _, err := io.WriteString(w, src.frontmatter()+body+"\n"); err != nil {
		return err
	}
	if p.dir != "" {
		p.records = append(p.records, src.csvRow())
	}
	return nil
}
func (p *packageWriter) properties() error {
	w, err := p.zip.Create(tableName + ".csv")
	if err != nil {
		return err
	}
	cw := csv.NewWriter(w)
	if err := cw.Write(strings.Split(columns, ",")); err != nil {
		return err
	}
	return cw.WriteAll(p.records)
}
