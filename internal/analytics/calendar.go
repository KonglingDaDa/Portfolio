package analytics

import (
	"context"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type dayKey struct{ book, day string }

type calendarTotal struct {
	net, r decimal.Decimal
	n, nR  int
}

func (s *calendarTotal) addTrade(t trade) {
	s.net = s.net.Add(t.net)
	s.n++
	if t.r != nil {
		s.r = s.r.Add(*t.r)
		s.nR++
	}
}
func (s *calendarTotal) addDay(d calendarTotal) {
	s.net = s.net.Add(d.net)
	s.r = s.r.Add(d.r)
	s.n += d.n
	s.nR += d.nR
}
func (s calendarTotal) realized() *c.Decimal {
	if s.nR == 0 {
		return nil
	}
	return optional(s.r)
}

func loadGrades(ctx context.Context, q rowsQuery, f filter) (map[dayKey]c.Grade, error) {
	where, args := f.scope("r")
	rows, err := q.QueryContext(ctx, `SELECT r.workbook_id, r.trading_day, r.daily_grade FROM daily_reviews r
		JOIN workbooks w ON w.id = r.workbook_id WHERE `+where+` AND r.daily_grade != 'NONE'`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grades := make(map[dayKey]c.Grade)
	for rows.Next() {
		var k dayKey
		var g c.Grade
		if err := rows.Scan(&k.book, &k.day, &g); err != nil {
			return nil, err
		}
		grades[k] = g
	}
	return grades, rows.Err()
}

func worseGrade(a, b c.Grade) c.Grade {
	rank := func(g c.Grade) int {
		switch g {
		case c.GradeA:
			return 1
		case c.GradeB:
			return 2
		case c.GradeC:
			return 3
		case c.GradeF:
			return 4
		default:
			return 0
		}
	}
	if rank(a) >= rank(b) {
		return a
	}
	return b
}

func calendar(month time.Time, trades []trade, reviews map[dayKey]c.Grade) c.CalendarMonth {
	out := c.CalendarMonth{Month: month.Format("2006-01")}
	totals := make(map[string]calendarTotal)
	bookGrades := make(map[dayKey]c.Grade, len(reviews))
	for k, g := range reviews {
		bookGrades[k] = g
	}
	for _, t := range trades {
		total := totals[t.day]
		total.addTrade(t)
		totals[t.day] = total
		key := dayKey{t.book, t.day}
		// A review overrides inferred grades in its workbook, but cannot hide a
		// violation in a different workbook when combining workbooks.
		if _, reviewed := reviews[key]; !reviewed {
			bookGrades[key] = worseGrade(bookGrades[key], t.grade)
		}
	}
	grades := make(map[string]c.Grade)
	for k, g := range bookGrades {
		grades[k.day] = worseGrade(grades[k.day], g)
	}
	var week c.CalendarWeek
	var weekTotal, disciplined, violated calendarTotal
	flush := func() {
		week.NetPnL, week.RealizedR, week.TradeCount = number(weekTotal.net), weekTotal.realized(), weekTotal.n
		out.Weeks = append(out.Weeks, week)
		week, weekTotal = c.CalendarWeek{}, calendarTotal{}
	}
	for d := month; d.Month() == month.Month(); d = d.AddDate(0, 0, 1) {
		if len(week.Days) == 0 {
			week.WeekStart = d.AddDate(0, 0, -(int(d.Weekday())+6)%7).Format(dateLayout)
		}
		key := d.Format(dateLayout)
		total := totals[key]
		grade := grades[key]
		if grade == "" {
			grade = c.GradeNone
		}
		week.Days = append(week.Days, c.CalendarDay{TradingDay: key, Grade: grade, NetPnL: number(total.net), RealizedR: total.realized(), TradeCount: total.n})
		switch grade {
		case c.GradeA, c.GradeB, c.GradeC:
			out.DisciplinedDays++
			disciplined.addDay(total)
		case c.GradeF:
			out.ViolatedDays++
			violated.addDay(total)
		}
		weekTotal.addDay(total)
		if d.Weekday() == time.Sunday {
			flush()
		}
	}
	if len(week.Days) > 0 {
		flush()
	}
	out.DisciplinedNetPnL, out.DisciplinedR = number(disciplined.net), disciplined.realized()
	out.ViolatedNetPnL, out.ViolatedR = number(violated.net), violated.realized()
	return out
}
