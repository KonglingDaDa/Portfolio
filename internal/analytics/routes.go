package analytics

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	c "portfolio/internal/contracts"
)

type engine struct{ db *sql.DB }

func RegisterRoutes(mux *http.ServeMux, db *sql.DB, _ string) {
	const prefix = c.APIPrefix + "/analytics"
	s := engine{db: db}
	mux.HandleFunc("GET "+prefix+"/overview", s.onTrades(func(trades []trade, f filter) any { return overview(trades, f.unit) }))
	mux.HandleFunc("GET "+prefix+"/last-r", s.lastR)
	mux.HandleFunc("GET "+prefix+"/calendar", s.calendar)
	mux.HandleFunc("GET "+prefix+"/cross-matrix", s.matrix)
	mux.HandleFunc("GET "+prefix+"/breakdown", s.breakdown)
	mux.HandleFunc("GET "+prefix+"/mae-mfe", s.onTrades(func(trades []trade, _ filter) any { return excursions(trades) }))
	mux.HandleFunc("GET "+prefix+"/tilt", s.onTrades(func(trades []trade, f filter) any { return tilt(trades, f.unit) }))
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	var invalid badRequest
	if errors.As(err, &invalid) {
		c.WriteError(w, http.StatusBadRequest, c.CodeInvalidRequest, invalid.Error())
		return
	}
	c.InternalError(w, r, err)
}

func (s engine) onTrades(build func([]trade, filter) any) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, err := parseFilter(r.URL.Query())
		if err != nil {
			fail(w, r, err)
			return
		}
		trades, err := loadTrades(r.Context(), s.db, f)
		if err != nil {
			fail(w, r, err)
			return
		}
		c.WriteJSON(w, http.StatusOK, build(trades, f))
	}
}

func (s engine) lastR(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if raw := r.URL.Query().Get("limit"); raw != "" {
		var err error
		limit, err = strconv.Atoi(raw)
		if err != nil || limit < 0 {
			fail(w, r, badRequest("Expected a nonnegative limit"))
			return
		}
	}
	s.onTrades(func(trades []trade, _ filter) any { return lastR(trades, limit) })(w, r)
}

func (s engine) matrix(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	x, y := dimensionParam(q.Get("x")), dimensionParam(q.Get("y"))
	if !validDimension(x) || !validDimension(y) {
		fail(w, r, badRequest("Invalid analytics dimension"))
		return
	}
	s.onTrades(func(trades []trade, f filter) any { return matrix(trades, f.unit, x, y) })(w, r)
}

func (s engine) calendar(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	month, err := time.Parse("2006-01", q.Get("month"))
	if err != nil {
		fail(w, r, badRequest("Expected month YYYY-MM"))
		return
	}
	f, err := parseFilter(q)
	if err != nil {
		fail(w, r, err)
		return
	}
	first, last := month.Format(dateLayout), month.AddDate(0, 1, -1).Format(dateLayout)
	if f.from == "" || f.from < first {
		f.from = first
	}
	if f.to == "" || f.to > last {
		f.to = last
	}
	if f.from > f.to {
		c.WriteJSON(w, http.StatusOK, calendar(month, nil, nil))
		return
	}
	out, err := s.readCalendar(r, month, f)
	if err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, out)
}

func (s engine) readCalendar(r *http.Request, month time.Time, f filter) (_ c.CalendarMonth, err error) {
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return c.CalendarMonth{}, err
	}
	defer func() {
		if e := tx.Rollback(); e != nil && !errors.Is(e, sql.ErrTxDone) {
			err = errors.Join(err, e)
		}
	}()
	trades, err := loadTrades(ctx, tx, f)
	if err != nil {
		return c.CalendarMonth{}, err
	}
	grades, err := loadGrades(ctx, tx, f)
	if err != nil {
		return c.CalendarMonth{}, err
	}
	if err := tx.Commit(); err != nil {
		return c.CalendarMonth{}, err
	}
	if f.symbol != "" || f.direction != "" {
		// Daily reviews have no symbol or direction. Only retain reviews for
		// workbook/days with trades in the selected slice.
		matching := make(map[dayKey]c.Grade)
		for _, t := range trades {
			key := dayKey{t.book, t.day}
			if grade, ok := grades[key]; ok {
				matching[key] = grade
			}
		}
		grades = matching
	}
	return calendar(month, trades, grades), nil
}
