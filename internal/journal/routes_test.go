package journal

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

const base = c.APIPrefix + "/journal/workbooks"
const seed = "wb_default_live"

func setup(t *testing.T) (*sql.DB, *http.ServeMux) {
	t.Helper()
	db, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	mux := http.NewServeMux()
	RegisterRoutes(mux, db, "")
	return db, mux
}
func request[T any](t *testing.T, mux http.Handler, method, path, body string, code int) T {
	t.Helper()
	r := httptest.NewRequest(method, base+path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != code {
		t.Fatalf("%s %s: %d, expected %d: %s", method, path, w.Code, code, w.Body.String())
	}
	var out T
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}
func exec(t *testing.T, db *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(context.Background(), q, args...); err != nil {
		t.Fatal(err)
	}
}
func addTrade(t *testing.T, db *sql.DB, id, wb, day, clock, pnl, r, qty, grade, mistakes string) {
	t.Helper()
	var observed any
	if r != "" {
		observed = r
	}
	exec(t, db, `INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,weekday,direction,total_qty,multiplier_snapshot,net_pnl,realized_r,grade,mistake_tags_json) VALUES (?,?,'MES',?,?,2,'LONG',?,'5',?,?,?,?)`, id, wb, day, day+"T"+clock+"Z", qty, pnl, observed, grade, mistakes)
}
func TestWorkbookCRUDAndHistory(t *testing.T) {
	db, mux := setup(t)
	archive := `{"name":"old","kind":"LIVE","include_in_stats":true,"sort_order":1,"is_archived":true}`
	request[c.ErrorResponse](t, mux, "PUT", "/"+seed, archive, 409)
	other := request[c.Workbook](t, mux, "POST", "", `{"name":"Drill","kind":"DRILL","sort_order":-10}`, 201)
	updated := request[c.Workbook](t, mux, "PUT", "/"+other.ID, `{"name":"Simulated","kind":"SIM","include_in_stats":true,"sort_order":-20}`, 200)
	if updated.Name != "Simulated" || updated.Kind != c.WorkbookKindSim || !updated.IncludeInStats || updated.SortOrder != -20 {
		t.Fatalf("workbook update: %+v", updated)
	}
	request[c.Workbook](t, mux, "PUT", "/"+seed, archive, 200)
	list := request[[]c.Workbook](t, mux, "GET", "", "", 200)
	if len(list) != 2 || list[0].ID != other.ID || !list[1].IsArchived {
		t.Fatalf("workbooks: %+v", list)
	}
	addTrade(t, db, "t1", other.ID, "2026-11-25", "12:00:00", "9", ".9", "1", "A", `["Missed entry"]`)
	addTrade(t, db, "t2", other.ID, "2026-11-25", "12:00:01", "100", "", "1", "A", `["Missed entry"]`)
	addTrade(t, db, "t3", other.ID, "2026-11-26", "12:00:00", "-10", "-1", "1", "F", `[]`)
	addTrade(t, db, "foreign", seed, "2026-11-25", "12:00:00", "1000", "", "1", "A", `["Missed entry"]`)
	history := request[c.HistoryResult](t, mux, "GET", "/"+other.ID+"/trades?date_from=2026-11-25&date_to=2026-11-25&grade=A&mistake_tag=missed+entry&sort=NET_PNL_DESC&limit=1", "", 200)
	if history.Total != 2 || len(history.Trades) != 1 || history.Trades[0].ID != "t2" || history.Summary == nil || history.Summary.NetPnL.String() != "109" || history.Summary.RealizedR.String() != "0.9" || len(history.Summary.PnLSequence) != 2 || history.Summary.PnLSequence[0].String() != "9" {
		t.Fatalf("filtered history: %+v", history)
	}
	request[c.ErrorResponse](t, mux, "GET", "/missing/trades", "", 404)
	request[c.ErrorResponse](t, mux, "GET", "/"+other.ID+"/trades?offset=-1", "", 400)
}
func TestJournalPnLSortExactBeforePagination(t *testing.T) {
	db, mux := setup(t)
	for _, row := range []struct{ id, day, at, pnl string }{
		{"small", "2026-11-27", "10:00:00", "9007199254740992"},
		{"a", "2026-11-25", "12:00:00", "9007199254740993"},
		{"b", "2026-11-25", "12:00:00", "9007199254740993"},
		{"c", "2026-11-25", "12:00:00.001", "9007199254740993"},
		{"d", "2026-11-26", "08:00:00", "9007199254740993"},
		{"fraction", "2026-11-23", "10:00:00", "9007199254740993.000000000001"},
	} {
		addTrade(t, db, row.id, seed, row.day, row.at, row.pnl, "", "1", "NONE", `[]`)
	}
	for _, tc := range []struct {
		sort string
		want []string
	}{
		{"NET_PNL_ASC", []string{"d", "c", "b", "a", "fraction"}},
		{"NET_PNL_DESC", []string{"d", "c", "b", "a", "small"}},
	} {
		path := "/" + seed + "/trades?offset=1&limit=5&sort=" + tc.sort
		out := request[c.HistoryResult](t, mux, "GET", path, "", 200)
		var ids []string
		for _, trade := range out.Trades {
			ids = append(ids, trade.ID)
		}
		if out.Total != 6 || !slices.Equal(ids, tc.want) {
			t.Errorf("%s: total=%d, got %v, want %v", tc.sort, out.Total, ids, tc.want)
		}
	}
}

func TestDailyReviewDisciplineAndRecurrence(t *testing.T) {
	db, mux := setup(t)
	const day = "2026-11-25"
	path := "/" + seed + "/days/" + day
	blank := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if blank.HasReview || blank.UpdatedAt != nil || len(blank.Discipline.RedLines) != 6 || blank.Performance.WinRate != nil {
		t.Fatalf("blank day: %+v", blank)
	}
	for i := 1; i <= 11; i++ {
		tags := `[]`
		if i%2 == 0 {
			tags = `["late","late"]`
		}
		if i == 1 {
			tags = `["outside-window"]`
		}
		addTrade(t, db, fmt.Sprintf("prior%d", i), seed, fmt.Sprintf("2026-11-%02d", i), "12:00:00", "0", "", "1", "NONE", tags)
	}
	addTrade(t, db, "winner", seed, day, "10:00:01", "600", "2", "1", "A", `[]`)
	for i := 1; i <= 5; i++ {
		grade := "F"
		if i == 1 {
			grade = "B"
		}
		addTrade(t, db, fmt.Sprintf("loss%d", i), seed, day, fmt.Sprintf("11:00:0%d", i), "-400", "-1", "1", grade, `["late","tilt"]`)
	}
	exec(t, db, `INSERT INTO trade_executions(id,trade_id,executed_at,action,qty,price) VALUES ('l1','loss2',?,'BUY','11','7000'),('l2','loss2',?,'SELL','11','6950')`, day+"T11:00:02Z", day+"T11:01:02Z")
	exec(t, db, `INSERT INTO pattern_cards(id,title) VALUES ('pc1','Measured move')`)
	in := `{"overview":{"daily_grade":"C","market_phases":[{"title":"Open","narrative":"Gap"}]},"reference":{"ref_english_text":"Breakout","ref_chinese_translation":"突破"},"execution":{"notes":[{"category":"risk","comment":"Review size","trade_id":"loss2"}]},"conclusion":{"what_worked":["Wait"],"what_didnt":["Chase"],"lessons":[{"title":"Size","action":"Reduce"}],"linked_pattern_i_ds":["pc1"]},"scratchpad":{"markdown":"# Idea"}}`
	saved := request[c.DailyReview](t, mux, "PUT", path, in, 200)
	if !saved.HasReview || saved.UpdatedAt == nil || saved.Overview.MarketPhases[0].Narrative != "Gap" || saved.Reference.RefChineseTranslation != "突破" || len(saved.PatternCards) != 1 || saved.PatternCards[0].Title != "Measured move" || saved.Scratchpad.Markdown != "# Idea" || len(saved.Trades[2].Executions) != 2 || saved.ExecutionGrades.F != 4 {
		t.Fatalf("daily review: %+v", saved)
	}
	if p := saved.Performance; p.NetPnL.String() != "-1400" || p.TradeCount != 6 || p.RealizedR.String() != "-3" || p.BestTradeID == nil || *p.BestTradeID != "winner" || p.PnLSequence[0].String() != "600" {
		t.Fatalf("performance: %+v", p)
	}
	expected := []string{"1400", "400", "11", "333.3333333333333333", "5", "6"}
	for i, r := range saved.Discipline.RedLines {
		if r.Status != c.DisciplineStatusBreached || r.RatioPct == nil || r.Actual.String() != expected[i] || len(r.TradeIDs) == 0 {
			t.Errorf("line %s: %+v", r.Key, r)
		}
	}
	if saved.Discipline.SuggestedGrade != c.GradeF || saved.Discipline.ComplianceRate == nil || saved.Discipline.ComplianceRate.String() != "16.6666666666666667" {
		t.Errorf("discipline: %+v", saved.Discipline)
	}
	term := saved.Discipline.MistakeRecurrences
	if len(term) != 2 || term[0].Tag != "late" || len(term[0].Days) != 10 || term[0].Days[0].TradingDay != "2026-11-03" || term[0].Days[0].TradeCount != 0 || term[0].Days[9].TradeCount != 5 || term[0].DaysWithMistake != 5 {
		t.Fatalf("recurrence: %+v", term)
	}
	exec(t, db, `UPDATE app_settings SET value_json='{"enabled":false,"threshold":"25"}' WHERE key=?`, singleLoss)
	again := request[c.DailyReview](t, mux, "GET", path, "", 200)
	if again.Discipline.RedLines[1].Status != c.DisciplineStatusDisabled || again.Discipline.RedLines[1].Actual.String() != "400" || !again.UpdatedAt.Equal(*saved.UpdatedAt) {
		t.Fatalf("rules were not recomputed: %+v", again.Discipline)
	}
	request[c.ErrorResponse](t, mux, "PUT", path, strings.Replace(in, "loss2", "prior1", 1), 400)
	request[c.ErrorResponse](t, mux, "GET", "/"+seed+"/days/2026-02-31", "", 400)
}
