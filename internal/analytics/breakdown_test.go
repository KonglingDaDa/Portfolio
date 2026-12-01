package analytics_test

import (
	"net/http"
	"net/url"
	"slices"
	"testing"

	c "portfolio/internal/contracts"
)

// Use the real HTTP JSON boundaries for both History routes and the analytics
// endpoint so URL encoding, unit arithmetic and empty buckets stay testable.
func TestHistoryDrillFiltersAcrossRoutes(t *testing.T) {
	s, d := openAnalytics(t)
	for _, row := range []struct {
		id, opened                                        string
		closed                                            any
		weekday                                           int
		direction, style, grade, adherence, cycle, setups string
		r, mae, mfe                                       any
	}{
		{"a", "2026-06-01T13:29:00Z", "2026-06-01T13:34:00Z", 1, "LONG", "SWING", "NONE", "UNRATED", "\u00a0\t", `["\t", " "]`, "0.333333333333333333333334", "1", "1"},
		{"b", "2026-06-01T13:30:00Z", "2026-06-01T13:34:59.999999999Z", 1, "SHORT", "SCALP", "F", "ON_PLAN", " Trend ", `[" Pullback ", "Pullback", "Wedge"]`, "0.333333333333333333333333", "0.5", "1"},
		{"c", "2026-06-01T15:00:00Z", "2026-06-01T15:15:00Z", 1, "LONG", "SWING", "A", "PARTIAL", "Range", `["Wedge"]`, "0.25", "0.499999999999999999999999", "0.5"},
		{"d", "2026-06-01T17:30:00Z", "2026-06-01T18:00:00Z", 1, "LONG", "SWING", "NONE", "OFF_PLAN", "", `[]`, nil, nil, nil},
		{"e", "2026-06-07T23:30:00Z", nil, 0, "LONG", "SWING", "NONE", "UNRATED", "UNSET", `["UNSET"]`, nil, nil, nil},
		{"f", "2026-06-01T18:00:00Z", "2026-06-01T19:00:00Z", 1, "SHORT", "SWING", "B", "OFF_PLAN", "Range", `[]`, nil, nil, nil},
	} {
		if _, err := d.Exec(`INSERT INTO trades (id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,trade_style,grade,plan_adherence,market_cycle,setup_tags_json,multiplier_snapshot,net_pnl,realized_r,mae_r,mfe_r)
		VALUES (?,'wb_default_live','MES',substr(?,1,10),?,?,?,?,?,?,?,?,?,'5','10',?,?,?)`, row.id, row.opened, row.opened, row.closed, row.weekday, row.direction, row.style, row.grade, row.adherence, row.cycle, row.setups, row.r, row.mae, row.mfe); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		query string
		want  []string
		total int
	}{
		{"trade_id=e", []string{"e"}, 1},
		{"market_cycle=__UNSET__", []string{"a", "d"}, 2},
		{"market_cycle=UNSET", []string{"e"}, 1},
		{"market_cycle=Trend", []string{"b"}, 1},
		{"setup_tag=__UNSET__", []string{"a", "d", "f"}, 3},
		{"setup_tag=Pullback", []string{"b"}, 1},
		{"symbol=mes&direction=SHORT&trade_style=SCALP&plan_adherence=ON_PLAN", []string{"b"}, 1},
		{"weekday=0", []string{"e"}, 1},
		{"session=OPEN", []string{"b"}, 1},
		{"session=MIDDAY", []string{"c"}, 1},
		{"session=CLOSE&limit=1&offset=1", []string{"f"}, 2},
		{"session=CLOSE&limit=1&offset=1&sort=NET_PNL_DESC", []string{"d"}, 2},
		{"session=ETH&limit=1&offset=1", []string{"e"}, 2},
		{"hold_duration=" + url.QueryEscape("<5m"), []string{"b"}, 1},
		{"hold_duration=" + url.QueryEscape("5–15m"), []string{"a"}, 1},
		{"hold_duration=" + url.QueryEscape("15–30m"), []string{"c"}, 1},
		{"hold_duration=" + url.QueryEscape("30–60m"), []string{"d"}, 1},
		{"hold_duration=" + url.QueryEscape("60m+"), []string{"f"}, 1},
		{"tilt=ON_PLAN", []string{"c"}, 1},
		{"tilt=OFF_PLAN", []string{"b", "d", "f"}, 3},
		{"excursion=MAE_DEEP", []string{"a"}, 1},
		{"excursion=GAVE_BACK", []string{"b"}, 1},
		{"excursion=CLEAN", []string{"c"}, 1},
		{"missing_r=1", []string{"d", "f"}, 2},
		{"missing_r=true&tilt=OFF_PLAN&session=CLOSE&hold_duration=" + url.QueryEscape("60m+"), []string{"f"}, 1},
	} {
		t.Run(tc.query, func(t *testing.T) {
			query := tc.query
			if q, _ := url.ParseQuery(query); !q.Has("sort") {
				query += "&sort=OPENED_ASC"
			}
			for _, path := range []string{"/intraday/trades", "/journal/workbooks/" + book + "/trades"} {
				got := api[c.HistoryResult](t, s, http.MethodGet, path+"?"+query, nil, 200)
				var ids []string
				for _, tr := range got.Trades {
					ids = append(ids, tr.ID)
				}
				if got.Total != tc.total || !slices.Equal(ids, tc.want) {
					t.Errorf("%s: total %d / ids %v, want %d / %v", path, got.Total, ids, tc.total, tc.want)
				}
			}
		})
	}
	for _, q := range []string{"weekday=7", "session=NY", "hold_duration=NY", "tilt=UNRATED", "excursion=unsupported", "missing_r=maybe"} {
		for _, path := range []string{"/intraday/trades", "/journal/workbooks/" + book + "/trades"} {
			api[c.ErrorResponse](t, s, http.MethodGet, path+"?"+q, nil, 400)
		}
	}
	// All nine analytics dimensions produce keys accepted by history. The
	// open position is excluded by the date cutoff; for closed USD
	// trades the returned history total must match each bucket exactly.
	for dimension, key := range map[string]string{
		"SYMBOL": "symbol", "SESSION": "session", "WEEKDAY": "weekday", "MARKET_CYCLE": "market_cycle", "SETUP": "setup_tag",
		"HOLD_DURATION": "hold_duration", "DIRECTION": "direction", "ADHERENCE": "plan_adherence", "TRADE_STYLE": "trade_style",
	} {
		b := get[c.DimensionBreakdown](t, s, "/breakdown?dimension="+dimension)
		if string(b.Dimension) != dimension || len(b.Buckets) == 0 {
			t.Fatalf("missing %s breakdown: %+v", dimension, b)
		}
		for _, bucket := range b.Buckets {
			label := bucket.Key
			if label == "UNSET" {
				label = "__UNSET__"
			}
			filters := url.Values{key: {label}, "date_to": {"2026-06-06"}}
			got := api[c.HistoryResult](t, s, http.MethodGet, "/intraday/trades?"+filters.Encode(), nil, 200)
			if got.Total != bucket.TradeCount {
				t.Errorf("%s %q history count %d != bucket count %d", dimension, label, got.Total, bucket.TradeCount)
			}
		}
	}
}

func TestBreakdownUnsetLabelDoesNotMixWithLiteralNames(t *testing.T) {
	s, _ := openAnalytics(t)
	for _, v := range []string{"", "UNSET", "__UNSET__", `\UNSET`} {
		in := quick(book, "MES", "LONG", "2026-06-01T09:30:00-04:00", "10", "1", "NONE", "SWING")
		in["market_cycle"], in["setup_tags"] = v, []string{v}
		post(t, s, in)
	}
	for dim, key := range map[string]string{"SETUP": "setup_tag", "MARKET_CYCLE": "market_cycle"} {
		out := get[c.DimensionBreakdown](t, s, "/breakdown?dimension="+dim)
		if len(out.Buckets) != 4 {
			t.Fatalf("literal labels collided with the empty bucket for %s: %+v", dim, out)
		}
		var keys []string
		for _, bucket := range out.Buckets {
			keys = append(keys, bucket.Key)
			label := bucket.Key
			if label == "UNSET" {
				label = "__UNSET__"
			}
			got := api[c.HistoryResult](t, s, "GET", "/intraday/trades?"+key+"="+url.QueryEscape(label), nil, 200)
			if bucket.TradeCount != 1 || got.Total != 1 {
				t.Errorf("%s bucket %q: breakdown=%d, history=%d", dim, bucket.Key, bucket.TradeCount, got.Total)
			}
		}
		if !slices.Equal(keys, []string{"UNSET", `\UNSET`, `\\UNSET`, `\__UNSET__`}) {
			t.Errorf("%s keys: %q", dim, keys)
		}
	}
}

func TestBreakdownStatsExcursionsAndStreaks(t *testing.T) {
	s, d := openAnalytics(t)
	for i, sample := range []struct {
		net         string
		r, mae, mfe any
	}{
		{"10", "1", "0.25", "2"}, {"20", "2", nil, "1"}, {"0", "0", nil, ".5"},
		{"-5", "-1", "1.25", "1"}, {"-10", "-2", nil, nil}, {"-5", nil, nil, nil},
	} {
		at := "2026-06-01T14:00:0" + string(rune('0'+i)) + "Z"
		if _, err := d.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,multiplier_snapshot,net_pnl,realized_r,mae_r,mfe_r,setup_tags_json)
		VALUES (?,'wb_default_live','MES','2026-06-01',?,?,1,'LONG','5',?,?,?,?,'["Momentum", " Momentum "]')`, at, at, at, sample.net, sample.r, sample.mae, sample.mfe); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		unit, net, winRate, win, loss, payoff, pf, exp string
		n, losses, maxLoss                             int
	}{
		{"$", "10", "40", "15", "-6.666666666666666666666667", "2.25", "1.5", "1.666666666666666666666667", 6, 3, 3},
		{"R", "0", "50", "1.5", "-1.5", "1", "1", "0", 5, 2, 2},
	} {
		got := get[c.DimensionBreakdown](t, s, "/breakdown?dimension=SETUP&unit="+tc.unit+"&symbol=mes&date_from=2026-06-01&date_to=2026-06-01")
		if string(got.Unit) != tc.unit || len(got.Buckets) != 1 {
			t.Fatalf("%s: %+v", tc.unit, got)
		}
		b := got.Buckets[0]
		if b.Key != "Momentum" || b.TradeCount != tc.n || b.Wins != 2 || b.Losses != tc.losses || b.BreakEven != 1 || b.NetPnL.String() != tc.net {
			t.Fatalf("%s bucket: %+v", tc.unit, b)
		}
		verifyDecimal(t, "win rate percentage", b.WinRate, tc.winRate)
		verifyDecimal(t, "average win", b.AvgWin, tc.win)
		verifyDecimal(t, "signed average loss", b.AvgLoss, tc.loss)
		verifyDecimal(t, "payoff", b.PayoffRatio, tc.payoff)
		verifyDecimal(t, "profit factor", b.ProfitFactor, tc.pf)
		verifyDecimal(t, "expectancy", b.Expectancy, tc.exp)
		if got.Streaks.MaxWinStreak != 2 || got.Streaks.MaxLossStreak != tc.maxLoss || got.Streaks.CurrentStreak != -tc.maxLoss {
			t.Fatalf("%s streaks: %+v", tc.unit, got.Streaks)
		}
		verifyDecimal(t, "average MAE", got.Streaks.AvgMAER, "0.75")
		verifyDecimal(t, "average MFE", got.Streaks.AvgMFER, "1.125")
		verifyDecimal(t, "average capture", got.Streaks.AvgCaptureRatio, "0.5")
	}
	out := get[c.DimensionBreakdown](t, s, "/breakdown?dimension=SYMBOL&workbook_id=missing")
	if out.Buckets == nil || len(out.Buckets) != 0 || out.Streaks != (c.StreakSummary{}) {
		t.Fatalf("empty breakdown: %+v", out)
	}
	api[c.ErrorResponse](t, s, http.MethodGet, "/analytics/breakdown?dimension=invalid", nil, 400)
}
