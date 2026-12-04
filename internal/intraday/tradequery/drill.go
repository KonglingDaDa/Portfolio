package tradequery

import (
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const (
	// UnsetLabel is the analytics bucket for missing setup or market cycle.
	UnsetLabel = "UNSET"
	// UnsetFilter is the History query sentinel for that empty bucket.
	UnsetFilter = "__UNSET__"
)

// LabelKey keeps a literal label distinguishable from an empty bucket and its
// History sentinel. Prefix reserved labels with a backslash, escaping the
// prefix itself, so analytics keys can be sent directly to History.
func LabelKey(label string) string {
	if reservedLabel(label) {
		return "\\" + label
	}
	return label
}

func reservedLabel(label string) bool {
	return label == UnsetLabel || label == UnsetFilter || strings.HasPrefix(label, "\\")
}

func DecodeLabelKey(key string) string {
	if rest, ok := strings.CutPrefix(key, "\\"); ok && reservedLabel(rest) {
		return rest
	}
	return key
}

// TrimSpaceChars mirrors strings.TrimSpace for SQL trim(X, Y). SQLite's
// one-argument trim only strips ASCII spaces, not tabs or Unicode spaces.
const TrimSpaceChars = "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"

var eastern = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

var sessionLabels = []string{"OPEN", "MIDDAY", "CLOSE", "ETH"}
var holdLabels = []string{"<5m", "5–15m", "15–30m", "30–60m", "60m+"}

func SessionLabels() []string { return slices.Clone(sessionLabels) }
func HoldLabels() []string    { return slices.Clone(holdLabels) }

func Session(at time.Time) string {
	local := at.In(eastern)
	minute := local.Hour()*60 + local.Minute()
	switch {
	case minute < 9*60+30 || minute >= 16*60:
		return sessionLabels[3]
	case minute < 11*60:
		return sessionLabels[0]
	case minute < 13*60+30:
		return sessionLabels[1]
	default:
		return sessionLabels[2]
	}
}

func HoldBucket(d time.Duration) string {
	switch {
	case d < 5*time.Minute:
		return holdLabels[0]
	case d < 15*time.Minute:
		return holdLabels[1]
	case d < 30*time.Minute:
		return holdLabels[2]
	case d < 60*time.Minute:
		return holdLabels[3]
	default:
		return holdLabels[4]
	}
}

func Tilt(grade c.Grade, adherence c.PlanAdherence) string {
	switch {
	case grade == c.GradeF || adherence == c.PlanAdherenceOffPlan:
		return "OFF_PLAN"
	case grade == c.GradeA || grade == c.GradeB || grade == c.GradeC || adherence == c.PlanAdherenceOnPlan:
		return "ON_PLAN"
	default:
		return "UNRATED"
	}
}

// DrillFilter carries the additional History and workbook-trade filters.
// SQL-backed history pushes the direct fields down and uses MatchExact for the
// time-zone and decimal predicates; workbook history uses Matches for both.
type DrillFilter struct {
	CloseOutcome                                                           string
	TradeID, SetupTag, MarketCycle, Session, HoldDuration, Tilt, Excursion string
	Weekday                                                                *int
	MissingR                                                               bool
}

func ParseDrillFilter(q url.Values) (DrillFilter, error) {
	f := DrillFilter{
		CloseOutcome: q.Get("close_outcome"), TradeID: q.Get("trade_id"), SetupTag: q.Get("setup_tag"), MarketCycle: q.Get("market_cycle"),
		Session: q.Get("session"), HoldDuration: q.Get("hold_duration"), Tilt: q.Get("tilt"), Excursion: q.Get("excursion"),
	}
	for _, x := range []struct {
		key, value string
		allowed    []string
	}{
		{"session", f.Session, sessionLabels}, {"hold_duration", f.HoldDuration, holdLabels},
		{"tilt", f.Tilt, []string{"ON_PLAN", "OFF_PLAN"}}, {"excursion", f.Excursion, []string{"MAE_DEEP", "GAVE_BACK", "CLEAN"}},
	} {
		if x.value != "" && !slices.Contains(x.allowed, x.value) {
			return f, fmt.Errorf("invalid %s", x.key)
		}
	}
	if raw := q.Get("weekday"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 || n > 6 {
			return f, fmt.Errorf("expected weekday 0 through 6")
		}
		f.Weekday = &n
	}
	if raw := q.Get("missing_r"); raw != "" {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			return f, fmt.Errorf("expected a boolean missing_r")
		}
		f.MissingR = v
	}
	if f.CloseOutcome != UnsetFilter && !c.ValidCloseOutcome(c.CloseOutcome(f.CloseOutcome)) {
		return f, fmt.Errorf("Invalid close_outcome")
	}
	return f, nil
}

func (f DrillFilter) NeedsExact() bool {
	return f.Session != "" || f.HoldDuration != "" || f.Excursion != ""
}

func (f DrillFilter) MatchExact(t c.Trade) bool {
	return (f.CloseOutcome == "" || (t.ClosedAt != nil && matchesLabel(f.CloseOutcome, string(t.CloseOutcome)))) &&
		(f.Session == "" || f.Session == Session(t.OpenedAt)) &&
		(f.HoldDuration == "" || (t.ClosedAt != nil && f.HoldDuration == HoldBucket(t.ClosedAt.Sub(t.OpenedAt)))) &&
		(f.Excursion == "" || (t.ClosedAt != nil && matchExcursion(t, f.Excursion)))
}

func (f DrillFilter) Matches(t c.Trade) bool {
	if f.TradeID != "" && f.TradeID != t.ID || f.Weekday != nil && *f.Weekday != t.Weekday ||
		f.MissingR && (t.ClosedAt == nil || t.RealizedR != nil) ||
		f.Tilt != "" && (t.ClosedAt == nil || f.Tilt != Tilt(t.Grade, t.PlanAdherence)) {
		return false
	}
	if f.MarketCycle != "" && !matchesLabel(f.MarketCycle, strings.TrimSpace(t.MarketCycle)) {
		return false
	}
	if f.SetupTag != "" && !matchesSetup(f.SetupTag, t.SetupTags) {
		return false
	}
	return f.MatchExact(t)
}

func matchesLabel(filter, label string) bool {
	if filter == UnsetFilter {
		return label == ""
	}
	return DecodeLabelKey(filter) == label
}

func matchesSetup(filter string, tags []string) bool {
	if filter == UnsetFilter {
		return !slices.ContainsFunc(tags, func(tag string) bool { return strings.TrimSpace(tag) != "" })
	}
	label := DecodeLabelKey(filter)
	return slices.ContainsFunc(tags, func(tag string) bool { return strings.TrimSpace(tag) == label })
}

var (
	oneR  = decimal.NewFromInt(1)
	halfR = decimal.New(5, -1)
	three = decimal.NewFromInt(3)
)

func matchExcursion(t c.Trade, excursion string) bool {
	switch excursion {
	case "MAE_DEEP":
		return t.MAER != nil && t.MAER.Cmp(oneR) >= 0
	case "GAVE_BACK":
		return t.MFER != nil && t.RealizedR != nil && t.MFER.Cmp(oneR) >= 0 && t.RealizedR.Mul(three).Cmp(t.MFER.Decimal) < 0
	case "CLEAN":
		return t.MAER != nil && t.RealizedR != nil && t.MAER.Cmp(halfR) < 0 && t.RealizedR.IsPositive()
	default:
		return false
	}
}
