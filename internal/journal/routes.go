// Package journal serves workbook history and daily trading reviews.
package journal

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
	"portfolio/internal/intraday"
	"portfolio/internal/intraday/tradequery"
)

type service struct {
	db            *sql.DB
	macroProvider func(string) []c.MacroEvent
	onReviewSaved func(context.Context, *sql.DB, string, string)
}

func RegisterRoutes(mux *http.ServeMux, database *sql.DB, stateDir string) {
	RegisterRoutesWithOptions(mux, database, stateDir)
}

func RegisterRoutesWithOptions(mux *http.ServeMux, database *sql.DB, _ string, opts ...Option) {
	const prefix = c.APIPrefix + "/journal/workbooks"
	s := service{db: database}
	for _, opt := range opts {
		opt(&s)
	}
	mux.HandleFunc("GET "+prefix, s.listWorkbooks)
	mux.HandleFunc("POST "+prefix, s.saveWorkbook)
	mux.HandleFunc("PUT "+prefix+"/{id}", s.saveWorkbook)
	mux.HandleFunc("GET "+prefix+"/{id}/trades", s.history)
	mux.HandleFunc("GET "+prefix+"/{id}/days/{day}", s.daily)
	mux.HandleFunc("PUT "+prefix+"/{id}/days/{day}", s.daily)
}

var errLastWorkbook = errors.New("At least one workbook must remain active")

type invalid string

func (e invalid) Error() string { return string(e) }

func fail(w http.ResponseWriter, r *http.Request, err error) {
	var v invalid
	switch {
	case errors.As(err, &v):
		c.WriteError(w, 400, c.CodeInvalidRequest, v.Error())
	case errors.Is(err, sql.ErrNoRows):
		c.WriteError(w, 404, c.CodeNotFound, "Workbook not found")
	case errors.Is(err, errLastWorkbook), errors.Is(err, errReviewConflict):
		c.WriteError(w, 409, c.CodeConflict, err.Error())
	default:
		c.InternalError(w, r, err)
	}
}

func (s service) listWorkbooks(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), "SELECT "+workbookColumns+" FROM workbooks ORDER BY is_archived,sort_order,id")
	if err != nil {
		fail(w, r, err)
		return
	}
	defer rows.Close()
	var out c.List[c.Workbook]
	for rows.Next() {
		v, err := scanWorkbook(rows)
		if err != nil {
			fail(w, r, err)
			return
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}

func (s service) saveWorkbook(w http.ResponseWriter, r *http.Request) {
	var in *c.WorkbookInput
	if err := c.DecodeJSON(w, r, &in, 16<<10); err != nil || in == nil {
		fail(w, r, invalid("Expected workbook JSON"))
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 512 {
		fail(w, r, invalid("Workbook name must contain 1–512 bytes"))
		return
	}
	switch in.Kind {
	case c.WorkbookKindLive, c.WorkbookKindSim, c.WorkbookKindDrill:
	default:
		fail(w, r, invalid("Workbook kind must be LIVE, SIM or DRILL"))
		return
	}
	creating := r.Method == http.MethodPost
	out, err := s.writeWorkbook(r.Context(), r.PathValue("id"), creating, *in)
	if err != nil {
		fail(w, r, err)
		return
	}
	status := 200
	if creating {
		status = 201
	}
	c.WriteJSON(w, status, out)
}

func (s service) writeWorkbook(ctx context.Context, id string, creating bool, in c.WorkbookInput) (c.Workbook, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return c.Workbook{}, err
	}
	defer tx.Rollback()
	if creating {
		var bytes [16]byte
		if _, err := rand.Read(bytes[:]); err != nil {
			return c.Workbook{}, err
		}
		id = "wb_" + hex.EncodeToString(bytes[:])
		_, err = tx.ExecContext(ctx, `INSERT INTO workbooks(id,name,kind,include_in_stats,sort_order,is_archived) VALUES (?,?,?,?,?,?)`, id, in.Name, in.Kind, in.IncludeInStats, in.SortOrder, in.IsArchived)
	} else {
		res, e := tx.ExecContext(ctx, `UPDATE workbooks SET name=?,kind=?,include_in_stats=?,sort_order=?,is_archived=? WHERE id=?`, in.Name, in.Kind, in.IncludeInStats, in.SortOrder, in.IsArchived, id)
		if e != nil {
			return c.Workbook{}, e
		}
		n, e := res.RowsAffected()
		if e != nil {
			return c.Workbook{}, e
		}
		if n == 0 {
			return c.Workbook{}, sql.ErrNoRows
		}
	}
	if err != nil {
		return c.Workbook{}, err
	}
	var active bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM workbooks WHERE NOT is_archived)`).Scan(&active); err != nil {
		return c.Workbook{}, err
	}
	if !active {
		return c.Workbook{}, errLastWorkbook
	}
	v, err := GetWorkbook(ctx, tx, id)
	if err != nil {
		return v, err
	}
	return v, tx.Commit()
}

func validDay(v string) bool {
	t, err := time.Parse(time.DateOnly, v)
	return err == nil && t.Format(time.DateOnly) == v && t.Year() >= 1
}

func (s service) history(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	id := r.PathValue("id")
	if wb := q.Get("workbook_id"); wb != "" && wb != id {
		fail(w, r, invalid("workbook_id must match the route"))
		return
	}
	from, to := q.Get("date_from"), q.Get("date_to")
	if (from != "" && !validDay(from)) || (to != "" && !validDay(to)) || (from != "" && to != "" && from > to) {
		fail(w, r, invalid("Expected an ascending date range in YYYY-MM-DD"))
		return
	}
	getPage := func(key string) (int, error) {
		raw := q.Get(key)
		if raw == "" {
			return 0, nil
		}
		v, e := strconv.Atoi(raw)
		if e != nil || v < 0 {
			return 0, invalid(key + " must be a nonnegative integer")
		}
		return v, nil
	}
	offset, err := getPage("offset")
	if err != nil {
		fail(w, r, err)
		return
	}
	limit, err := getPage("limit")
	if err != nil {
		fail(w, r, err)
		return
	}
	order := q.Get("sort")
	switch order {
	case "":
		order = "OPENED_DESC"
	case "OPENED_ASC", "OPENED_DESC", "NET_PNL_ASC", "NET_PNL_DESC":
	default:
		fail(w, r, invalid("Invalid sort order"))
		return
	}
	if err := validateHistory(q); err != nil {
		fail(w, r, err)
		return
	}
	drill, err := tradequery.ParseDrillFilter(q)
	if err != nil {
		fail(w, r, invalid(err.Error()))
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	if _, err := GetWorkbook(ctx, tx, id); err != nil {
		fail(w, r, err)
		return
	}
	trades, err := ReadTrades(ctx, tx, id, "", nil, true)
	if err != nil {
		fail(w, r, err)
		return
	}
	rules, err := intraday.ReadRedLines(ctx, tx)
	if err != nil {
		fail(w, r, err)
		return
	}
	intraday.AnnotateKeyTrades(trades, &rules)
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	selected := trades[:0]
	for _, t := range trades {
		if matches(t, q, drill, from, to) {
			selected = append(selected, t)
		}
	}
	summary := Performance(selected)
	sortTrades(selected, order)
	out := c.HistoryResult{Total: len(selected), Summary: &summary}
	start := min(offset, len(selected))
	end := len(selected)
	if limit > 0 && limit < end-start {
		end = start + limit
	}
	for _, t := range selected[start:end] {
		out.Trades = append(out.Trades, t.Trade)
	}
	c.WriteJSON(w, 200, out)
}

func validateHistory(q url.Values) error {
	for _, x := range []struct {
		k       string
		allowed string
	}{{"direction", "LONG SHORT"}, {"trade_style", "SWING SCALP"}, {"grade", "A B C F NONE"}, {"plan_adherence", "ON_PLAN PARTIAL OFF_PLAN UNRATED"}} {
		if v := q.Get(x.k); v != "" && !slices.Contains(strings.Fields(x.allowed), v) {
			return invalid("Invalid " + x.k)
		}
	}
	return nil
}

func matches(t c.TradeDetail, q url.Values, drill tradequery.DrillFilter, from, to string) bool {
	if (from != "" && t.TradingDay < from) || (to != "" && t.TradingDay > to) || !drill.Matches(t.Trade) {
		return false
	}
	if s := q.Get("symbol"); s != "" && !strings.EqualFold(s, t.Symbol) && !strings.EqualFold(s, t.RawSymbol) {
		return false
	}
	for _, x := range [][2]string{{"direction", string(t.Direction)}, {"trade_style", string(t.TradeStyle)}, {"grade", string(t.Grade)}, {"plan_adherence", string(t.PlanAdherence)}} {
		if v := q.Get(x[0]); v != "" && !strings.EqualFold(v, x[1]) {
			return false
		}
	}
	if v := q.Get("import_batch_id"); v != "" && (t.ImportBatchID == nil || *t.ImportBatchID != v) {
		return false
	}
	if v := q.Get("mistake_tag"); v != "" && !slices.ContainsFunc(t.MistakeTags, func(tag string) bool { return strings.EqualFold(tag, v) }) {
		return false
	}
	search := strings.ToLower(strings.TrimSpace(q.Get("q")))
	if search == "" {
		return true
	}
	haystack := strings.Join([]string{t.ID, t.Symbol, t.RawSymbol, t.NotesMD, t.TradingDay, t.MarketCycle, t.AlwaysIn, strings.Join(t.SetupTags, " "), strings.Join(t.MistakeTags, " ")}, " ")
	return strings.Contains(strings.ToLower(haystack), search)
}

func (s service) daily(w http.ResponseWriter, r *http.Request) {
	day, id := r.PathValue("day"), r.PathValue("id")
	if !validDay(day) {
		fail(w, r, invalid("Expected trading date YYYY-MM-DD"))
		return
	}
	var in *c.DailyReviewInput
	if r.Method == http.MethodPut {
		if err := c.DecodeJSON(w, r, &in, 2<<20); err != nil || in == nil {
			fail(w, r, invalid("Expected daily review JSON"))
			return
		}
		if in.Overview.DailyGrade == "" {
			in.Overview.DailyGrade = c.GradeNone
		}
		switch in.Overview.DailyGrade {
		case c.GradeA, c.GradeB, c.GradeC, c.GradeF, c.GradeNone:
		default:
			fail(w, r, invalid("Invalid daily grade"))
			return
		}
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: in == nil})
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	if _, err := GetWorkbook(ctx, tx, id); err != nil {
		fail(w, r, err)
		return
	}
	if in != nil {
		if err := saveReview(ctx, tx, id, day, *in); err != nil {
			fail(w, r, err)
			return
		}
	}
	trades, err := ReadTrades(ctx, tx, id, day, nil, true)
	if err != nil {
		fail(w, r, err)
		return
	}
	v, err := ReadDay(ctx, tx, id, day, trades)
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	if s.macroProvider != nil {
		v.MacroEvents = s.macroProvider(day)
	}
	if in != nil && s.onReviewSaved != nil {
		s.onReviewSaved(ctx, s.db, id, day)
	}
	c.WriteJSON(w, 200, v)
}

func ReadDay(ctx context.Context, q Queryer, id, day string, trades c.List[c.TradeDetail]) (c.DailyReview, error) {
	v, err := ReadReview(ctx, q, id, day)
	if err != nil {
		return v, err
	}
	v.Trades = trades
	v.Performance = Performance(trades)
	for _, t := range trades {
		switch t.Grade {
		case c.GradeA:
			v.ExecutionGrades.A++
		case c.GradeB:
			v.ExecutionGrades.B++
		case c.GradeC:
			v.ExecutionGrades.C++
		case c.GradeF:
			v.ExecutionGrades.F++
		default:
			v.ExecutionGrades.None++
		}
	}
	rules, err := readRules(ctx, q)
	if err != nil {
		return v, err
	}
	redLines := redLinesContract(rules)
	intraday.AnnotateKeyTrades(v.Trades, &redLines)
	v.LatestAIRun, err = readLatestAIRun(ctx, q, id, day, DayEvidenceHash(id, day, trades, redLines))
	if err != nil {
		return v, err
	}
	v.Discipline = discipline(trades, rules)
	v.Discipline.MistakeRecurrences, err = recurrence(ctx, q, id, day)
	if err != nil {
		return v, err
	}
	v.PatternCards, err = ReadPatterns(ctx, q, v.Conclusion.LinkedPatternIDs)
	return v, err
}

func saveReview(ctx context.Context, tx *sql.Tx, id, day string, in c.DailyReviewInput) error {
	revision, err := prepareReviewMeta(ctx, tx, id, day, &in)
	if err != nil {
		return err
	}
	if len(in.Execution.Notes) > 500 || len(in.Conclusion.Lessons) > 500 || len(in.Conclusion.LinkedPatternIDs) > 500 {
		return invalid("Review supports at most 500 notes, lessons or pattern references")
	}
	for _, ref := range []*string{in.Reference.MyChartAttachmentID, in.Reference.RefChartAttachmentID} {
		if ref == nil {
			continue
		}
		var ok bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM attachments WHERE id=?)`, *ref).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid("Reference attachment not found")
		}
	}
	tradeRef := func(trade *string) error {
		if trade == nil {
			return nil
		}
		var ok bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM trades WHERE id=? AND workbook_id=? AND trading_day=?)`, *trade, id, day).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return invalid("Referenced trade must belong to this workbook and day")
		}
		return nil
	}
	for _, x := range in.Execution.Notes {
		if err := tradeRef(x.TradeID); err != nil {
			return err
		}
	}
	for _, x := range in.Conclusion.Lessons {
		if err := tradeRef(x.TradeID); err != nil {
			return err
		}
	}
	for _, id := range in.Conclusion.LinkedPatternIDs {
		if strings.TrimSpace(id) == "" {
			return invalid("Pattern ID must not be empty")
		}
	}
	encoded := make([]string, 6)
	for i, v := range []any{in.Overview.MarketPhases, in.Execution.Notes, in.Conclusion.WhatWorked, in.Conclusion.WhatDidnt, in.Conclusion.Lessons, in.Conclusion.LinkedPatternIDs} {
		b, e := json.Marshal(v)
		if e != nil {
			return e
		}
		encoded[i] = string(b)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO daily_reviews (workbook_id,trading_day,`+reviewColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workbook_id,trading_day) DO UPDATE SET daily_grade=excluded.daily_grade, grade_comment=excluded.grade_comment, executive_summary=excluded.executive_summary, edge_note=excluded.edge_note, danger_note=excluded.danger_note, market_phases_json=excluded.market_phases_json, my_chart_attachment_id=excluded.my_chart_attachment_id, ref_chart_attachment_id=excluded.ref_chart_attachment_id, ref_source_title=excluded.ref_source_title, ref_source_url=excluded.ref_source_url, ref_english_text=excluded.ref_english_text, ref_chinese_translation=excluded.ref_chinese_translation, execution_notes_json=excluded.execution_notes_json, what_worked_json=excluded.what_worked_json, what_didnt_json=excluded.what_didnt_json, lessons_json=excluded.lessons_json, linked_pattern_ids_json=excluded.linked_pattern_ids_json, scratchpad_md=excluded.scratchpad_md, updated_at=excluded.updated_at`, id, day, in.Overview.DailyGrade, in.Overview.GradeComment, in.Overview.ExecutiveSummary, in.Overview.EdgeNote, in.Overview.DangerNote, encoded[0], in.Reference.MyChartAttachmentID, in.Reference.RefChartAttachmentID, in.Reference.RefSourceTitle, in.Reference.RefSourceURL, in.Reference.RefEnglishText, in.Reference.RefChineseTranslation, encoded[1], encoded[2], encoded[3], encoded[4], encoded[5], in.Scratchpad.Markdown, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("write daily review: %w", err)
	}
	return writeReviewMeta(ctx, tx, id, day, revision, in)
}
