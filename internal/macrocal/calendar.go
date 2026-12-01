package macrocal

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"
)

// Category classifies a U.S. equity or futures macroeconomic calendar event.
type Category string

const (
	CategoryFOMC         Category = "FOMC"
	CategoryCPI          Category = "CPI"
	CategoryPCE          Category = "PCE"
	CategoryNFP          Category = "NFP"
	CategoryQuadWitching Category = "QUAD_WITCHING"
	CategoryRollWeek     Category = "ROLL_WEEK"
)

// ImpactLevel ranks expected intraday volatility and spread expansion risk.
type ImpactLevel string

const (
	ImpactCritical ImpactLevel = "CRITICAL"
	ImpactHigh     ImpactLevel = "HIGH"
	ImpactMedium   ImpactLevel = "MEDIUM"
)

// Event describes a single macroeconomic or derivatives-structure event in U.S. Eastern Time.
type Event struct {
	ID               string      `json:"id"`
	TradingDay       string      `json:"trading_day"`
	TimeET           string      `json:"time_et"`
	Category         Category    `json:"category"`
	TitleCN          string      `json:"title_cn"`
	TitleEN          string      `json:"title_en"`
	Impact           ImpactLevel `json:"impact"`
	VolatilityHintCN string      `json:"volatility_hint_cn"`
	TradingWindowET  string      `json:"trading_window_et"`
	Source           string      `json:"source"`
}

var easternLoc = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.FixedZone("EST", -5*3600)
	}
	return loc
}()

var (
	indexOnce   sync.Once
	staticIndex map[string][]Event
)

func ensureStaticIndex() {
	indexOnce.Do(func() {
		staticIndex = make(map[string][]Event, 220)
		add := func(ev Event) {
			staticIndex[ev.TradingDay] = append(staticIndex[ev.TradingDay], ev)
		}

		for _, f := range fomcSchedule2024To2027 {
			if f.strategy {
				add(Event{
					ID:               "macro_" + f.day + "_fomc",
					TradingDay:       f.day,
					TimeET:           "14:00 ET",
					Category:         CategoryFOMC,
					TitleCN:          "美联储 FOMC 货币政策框架专题会议",
					TitleEN:          "FOMC Monetary Policy Strategy Meeting",
					Impact:           ImpactHigh,
					VolatilityHintCN: hintFOMCStrategy,
					TradingWindowET:  "13:55–14:45 ET",
					Source:           "Federal Reserve",
				})
				continue
			}
			titleCN := "美联储 FOMC 利率决议与主席新闻发布会"
			titleEN := "FOMC Rate Decision & Press Conference"
			if f.hasSEP {
				titleCN = "美联储 FOMC 利率决议与新闻发布会（含经济预测与点阵图 SEP）"
				titleEN = "FOMC Rate Decision, SEP Dot Plot & Press Conference"
			}
			add(Event{
				ID:               "macro_" + f.day + "_fomc",
				TradingDay:       f.day,
				TimeET:           "14:00 ET",
				Category:         CategoryFOMC,
				TitleCN:          titleCN,
				TitleEN:          titleEN,
				Impact:           ImpactCritical,
				VolatilityHintCN: hintFOMCDecision,
				TradingWindowET:  "13:50–15:15 ET",
				Source:           "Federal Reserve",
			})
		}

		for _, day := range cpiSchedule2024To2027 {
			add(Event{
				ID:               "macro_" + day + "_cpi",
				TradingDay:       day,
				TimeET:           "08:30 ET",
				Category:         CategoryCPI,
				TitleCN:          "美国 CPI 消费者物价指数公布",
				TitleEN:          "U.S. Consumer Price Index (CPI)",
				Impact:           ImpactCritical,
				VolatilityHintCN: hintCPI,
				TradingWindowET:  "08:25–10:00 ET",
				Source:           "U.S. Bureau of Labor Statistics",
			})
		}

		for _, day := range pceSchedule2024To2027 {
			add(Event{
				ID:               "macro_" + day + "_pce",
				TradingDay:       day,
				TimeET:           "08:30 ET",
				Category:         CategoryPCE,
				TitleCN:          "美国核心 PCE 个人消费支出物价指数公布",
				TitleEN:          "U.S. Personal Income & Outlays (Core PCE)",
				Impact:           ImpactHigh,
				VolatilityHintCN: hintPCE,
				TradingWindowET:  "08:25–09:45 ET",
				Source:           "U.S. Bureau of Economic Analysis",
			})
		}

		for _, day := range nfpSchedule2024To2027 {
			add(Event{
				ID:               "macro_" + day + "_nfp",
				TradingDay:       day,
				TimeET:           "08:30 ET",
				Category:         CategoryNFP,
				TitleCN:          "美国非农就业报告（NFP）与失业率公布",
				TitleEN:          "U.S. Employment Situation (Nonfarm Payrolls)",
				Impact:           ImpactCritical,
				VolatilityHintCN: hintNFP,
				TradingWindowET:  "08:25–10:00 ET",
				Source:           "U.S. Bureau of Labor Statistics",
			})
		}
	})
}

// EventsForDay returns all macro and quarterly derivatives structure events on tradingDay (YYYY-MM-DD),
// sorted chronologically in U.S. Eastern Time. Invalid date inputs return nil.
func EventsForDay(tradingDay string) []Event {
	d, ok := parseTradingDay(tradingDay)
	if !ok {
		return nil
	}
	ensureStaticIndex()

	normalized := d.Format(time.DateOnly)
	var out []Event
	if fixed := staticIndex[normalized]; len(fixed) > 0 {
		out = append(out, fixed...)
	}

	// Algorithmic fallback for NFP outside the curated 2024–2027 schedule window.
	if y := d.Year(); y < 2024 || y > 2027 {
		if nfpDay := algorithmicNFPDay(y, d.Month()); nfpDay == normalized {
			out = append(out, Event{
				ID:               "macro_" + normalized + "_nfp",
				TradingDay:       normalized,
				TimeET:           "08:30 ET",
				Category:         CategoryNFP,
				TitleCN:          "美国非农就业报告（NFP）常规发布窗口",
				TitleEN:          "U.S. Employment Situation (Estimated Rule)",
				Impact:           ImpactCritical,
				VolatilityHintCN: hintNFP,
				TradingWindowET:  "08:25–10:00 ET",
				Source:           "BLS First-Friday Rule",
			})
		}
	}

	if qEvents := quarterlyDerivativesEvents(d); len(qEvents) > 0 {
		out = append(out, qEvents...)
	}

	sortEvents(out)
	return out
}

// EventsInRange returns all macro events within the inclusive [from, to] date range (YYYY-MM-DD),
// ordered by trading day and Eastern Time. Invalid dates or inverted ranges return nil.
func EventsInRange(from, to string) []Event {
	start, okStart := parseTradingDay(from)
	end, okEnd := parseTradingDay(to)
	if !okStart || !okEnd || end.Before(start) {
		return nil
	}
	// Guard against unbounded multi-century loops while comfortably handling multi-year queries.
	if end.Sub(start) > 3660*24*time.Hour {
		return nil
	}
	var out []Event
	for cur := start; !cur.After(end); cur = cur.AddDate(0, 0, 1) {
		if daily := EventsForDay(cur.Format(time.DateOnly)); len(daily) > 0 {
			out = append(out, daily...)
		}
	}
	return out
}

// IsHighImpactDay reports whether tradingDay has at least one CRITICAL or HIGH impact event.
func IsHighImpactDay(tradingDay string) bool {
	for _, ev := range EventsForDay(tradingDay) {
		if ev.Impact == ImpactCritical || ev.Impact == ImpactHigh {
			return true
		}
	}
	return false
}

// RTHCloseUTC returns 16:00:00 America/New_York on tradingDay converted to UTC.
func RTHCloseUTC(tradingDay string) (time.Time, error) {
	d, ok := parseTradingDay(tradingDay)
	if !ok {
		return time.Time{}, fmt.Errorf("macrocal: invalid trading_day %q: expected YYYY-MM-DD", tradingDay)
	}
	return time.Date(d.Year(), d.Month(), d.Day(), 16, 0, 0, 0, easternLoc).UTC(), nil
}

// TradingDayCutoffUTC returns 17:00:00 America/New_York (CME Globex session close) in UTC,
// used to time-lock historical reference searches so post-day hindsight articles cannot leak in.
func TradingDayCutoffUTC(tradingDay string) (time.Time, error) {
	d, ok := parseTradingDay(tradingDay)
	if !ok {
		return time.Time{}, fmt.Errorf("macrocal: invalid trading_day %q: expected YYYY-MM-DD", tradingDay)
	}
	return time.Date(d.Year(), d.Month(), d.Day(), 17, 0, 0, 0, easternLoc).UTC(), nil
}

func parseTradingDay(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if len(s) != len(time.DateOnly) {
		return time.Time{}, false
	}
	t, err := time.ParseInLocation(time.DateOnly, s, time.UTC)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

func quarterlyDerivativesEvents(d time.Time) []Event {
	m := d.Month()
	if m != time.March && m != time.June && m != time.September && m != time.December {
		return nil
	}
	wd := d.Weekday()
	if wd == time.Saturday || wd == time.Sunday {
		return nil
	}

	y := d.Year()
	thirdFri := nthWeekdayOfMonth(y, m, time.Friday, 3)
	expiry := thirdFri
	if isNYSEMarketHoliday(expiry) {
		expiry = expiry.AddDate(0, 0, -1)
	}
	// CME Equity Index customary roll date is the Monday prior to the third Friday.
	rollMonday := thirdFri.AddDate(0, 0, -4)
	outCode, nextCode := quarterlyContractPair(y, m)
	dayStr := d.Format(time.DateOnly)

	if sameDate(d, expiry) {
		titleCN := fmt.Sprintf("美股四巫日（Quadruple Witching）暨股指期货 %s 交割结算", outCode)
		if !sameDate(expiry, thirdFri) {
			titleCN = fmt.Sprintf("美股四巫日（因周五休市提前交割）暨股指期货 %s 最终结算", outCode)
		}
		return []Event{{
			ID:               "macro_" + dayStr + "_quad_witching",
			TradingDay:       dayStr,
			TimeET:           "09:30 / 16:00 ET",
			Category:         CategoryQuadWitching,
			TitleCN:          titleCN,
			TitleEN:          fmt.Sprintf("Quadruple Witching & %s Equity Index Expiration", outCode),
			Impact:           ImpactHigh,
			VolatilityHintCN: hintQuadWitching,
			TradingWindowET:  "09:25–10:00 & 15:00–16:00 ET",
			Source:           "CME Group / NYSE / OCC",
		}}
	}

	if !d.Before(rollMonday) && d.Before(expiry) && !isNYSEMarketHoliday(d) {
		if sameDate(d, rollMonday) {
			return []Event{{
				ID:               "macro_" + dayStr + "_roll_week",
				TradingDay:       dayStr,
				TimeET:           "09:30 ET",
				Category:         CategoryRollWeek,
				TitleCN:          fmt.Sprintf("CME 股指期货季月主力换月首日（Roll Date: %s → %s）", outCode, nextCode),
				TitleEN:          fmt.Sprintf("CME Equity Index Customary Roll Date (%s → %s)", outCode, nextCode),
				Impact:           ImpactMedium,
				VolatilityHintCN: hintRollDate,
				TradingWindowET:  "All Day ET",
				Source:           "CME Group",
			}}
		}
		return []Event{{
			ID:               "macro_" + dayStr + "_roll_week",
			TradingDay:       dayStr,
			TimeET:           "All Day ET",
			Category:         CategoryRollWeek,
			TitleCN:          fmt.Sprintf("CME 股指期货季月换月周（Roll Week: %s → %s 流动性移仓期）", outCode, nextCode),
			TitleEN:          fmt.Sprintf("CME Equity Index Roll Week (%s → %s)", outCode, nextCode),
			Impact:           ImpactMedium,
			VolatilityHintCN: hintRollWeek,
			TradingWindowET:  "All Day ET",
			Source:           "CME Group",
		}}
	}

	return nil
}

func quarterlyContractPair(year int, m time.Month) (outgoing, incoming string) {
	yy := year % 100
	switch m {
	case time.March:
		return fmt.Sprintf("H%02d", yy), fmt.Sprintf("M%02d", yy)
	case time.June:
		return fmt.Sprintf("M%02d", yy), fmt.Sprintf("U%02d", yy)
	case time.September:
		return fmt.Sprintf("U%02d", yy), fmt.Sprintf("Z%02d", yy)
	default:
		return fmt.Sprintf("Z%02d", yy), fmt.Sprintf("H%02d", (year+1)%100)
	}
}

func nthWeekdayOfMonth(year int, month time.Month, target time.Weekday, n int) time.Time {
	first := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	offset := (int(target) - int(first.Weekday()) + 7) % 7
	return first.AddDate(0, 0, offset+(n-1)*7)
}

func algorithmicNFPDay(year int, month time.Month) string {
	firstFri := nthWeekdayOfMonth(year, month, time.Friday, 1)
	// When Jan 1 falls on Friday (New Year's Day), BLS schedules NFP on the second Friday (Jan 8).
	if month == time.January && firstFri.Day() == 1 {
		return firstFri.AddDate(0, 0, 7).Format(time.DateOnly)
	}
	// When July 3 is Independence Day observed (July 4 on Saturday), BLS releases NFP on Thursday July 2.
	if month == time.July && firstFri.Day() == 3 {
		return firstFri.AddDate(0, 0, -1).Format(time.DateOnly)
	}
	return firstFri.Format(time.DateOnly)
}

func isNYSEMarketHoliday(d time.Time) bool {
	y, m, day := d.Date()
	// New Year's Day (Jan 1, or observed Jan 2 when Jan 1 is Sunday)
	if m == time.January && (day == 1 || (day == 2 && d.Weekday() == time.Monday)) {
		return true
	}
	// Juneteenth National Independence Day (observed since 2022)
	if y >= 2022 && m == time.June {
		if (day == 19 && d.Weekday() != time.Saturday && d.Weekday() != time.Sunday) ||
			(day == 18 && d.Weekday() == time.Friday) ||
			(day == 20 && d.Weekday() == time.Monday) {
			return true
		}
	}
	// Independence Day (July 4, observed July 3 Friday or July 5 Monday)
	if m == time.July {
		if (day == 4 && d.Weekday() != time.Saturday && d.Weekday() != time.Sunday) ||
			(day == 3 && d.Weekday() == time.Friday) ||
			(day == 5 && d.Weekday() == time.Monday) {
			return true
		}
	}
	// Good Friday
	if sameDate(d, goodFriday(y)) {
		return true
	}
	return false
}

// goodFriday computes Good Friday (two days before Gregorian Easter Sunday) for year.
func goodFriday(year int) time.Time {
	a := year % 19
	b := year / 100
	c := year % 100
	d := b / 4
	e := b % 4
	f := (b + 8) / 25
	g := (b - f + 1) / 3
	h := (19*a + b - d - g + 15) % 30
	i := c / 4
	k := c % 4
	l := (32 + 2*e + 2*i - h - k) % 7
	m := (a + 11*h + 22*l) / 451
	month := (h + l - 7*m + 114) / 31
	day := ((h + l - 7*m + 114) % 31) + 1
	easter := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	return easter.AddDate(0, 0, -2)
}

func sameDate(a, b time.Time) bool {
	ay, am, ad := a.Date()
	by, bm, bd := b.Date()
	return ay == by && am == bm && ad == bd
}

func sortEvents(events []Event) {
	slices.SortStableFunc(events, func(a, b Event) int {
		if cDay := cmp.Compare(a.TradingDay, b.TradingDay); cDay != 0 {
			return cDay
		}
		if cTime := cmp.Compare(timeSortKey(a.TimeET), timeSortKey(b.TimeET)); cTime != 0 {
			return cTime
		}
		if cImp := cmp.Compare(impactRank(a.Impact), impactRank(b.Impact)); cImp != 0 {
			return cImp
		}
		return cmp.Compare(string(a.Category), string(b.Category))
	})
}

func timeSortKey(timeET string) int {
	switch {
	case strings.HasPrefix(timeET, "08:30"):
		return 830
	case strings.HasPrefix(timeET, "09:30"):
		return 930
	case strings.HasPrefix(timeET, "10:00"):
		return 1000
	case strings.HasPrefix(timeET, "14:00"):
		return 1400
	case strings.HasPrefix(timeET, "All Day"):
		return 1800
	default:
		return 1200
	}
}

func impactRank(imp ImpactLevel) int {
	switch imp {
	case ImpactCritical:
		return 0
	case ImpactHigh:
		return 1
	default:
		return 2
	}
}
