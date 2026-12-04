package marketdata

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	c "portfolio/internal/contracts"
)

func TestYahooMergesTailSamplesAndKeepsHourlySessionStart(t *testing.T) {
	const hourlyOpen int64 = 1780320600 // Monday 13:30 UTC, 09:30 ET
	for _, tc := range []struct {
		interval                          c.KlineInterval
		open, step, meta, wantObservation int64
	}{
		{"1m", hourlyOpen, 60, 0, hourlyOpen + 95},
		{"5m", hourlyOpen, 300, hourlyOpen + 401, hourlyOpen + 401},
		{"15m", hourlyOpen, 900, 0, hourlyOpen + 935},
		{"1h", hourlyOpen, 3600, 0, hourlyOpen + 3635},
	} {
		t.Run(string(tc.interval), func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				// Timestamp order is deliberately mixed and either sample may lack volume.
				fmt.Fprintf(w, `{"chart":{"result":[{"meta":{"regularMarketTime":%d,"exchangeDataDelayedBy":10},"timestamp":[%d,%d,%d,%d],"indicators":{"quote":[{"open":[100.3,100.1,101,102],"high":[105,103,104,105],"low":[98,99,100,101],"close":[101,100.3,102,104],"volume":[0.2,0.1,null,0.4]}]}}]}}`, tc.meta, tc.open+35, tc.open, tc.open+tc.step, tc.open+tc.step+35)
			}))
			defer srv.Close()
			from := time.Unix(tc.open, 0)
			to := time.Unix(tc.open+2*tc.step, 0)
			bars, observation, err := newYahoo(srv.URL).FetchWithMeta(context.Background(), "AAPL", tc.interval, from, to)
			if err != nil || len(bars) != 2 || observation != tc.wantObservation {
				t.Fatalf("bars=%+v, observation=%d, err=%v", bars, observation, err)
			}
			b := bars[0]
			if b.OpenTime != tc.open || b.Open.String() != "100.1" || b.High.String() != "105" || b.Low.String() != "98" || b.Close.String() != "101" || b.Volume.String() != "0.3" {
				t.Fatalf("first bucket %+v", b)
			}
			if b := bars[1]; b.OpenTime != tc.open+tc.step || b.Volume == nil || b.Volume.String() != "0.4" || b.Close.String() != "104" {
				t.Fatalf("second bucket %+v", b)
			}
		})
	}
}

func TestStartupRepairsPublicBucketsAndPreservesCSV(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	e, err := New(nil, dir)
	if err != nil {
		t.Fatal(err)
	}
	open := bar(1800, "100", "104", "99", "103")
	open.Volume = ptr(bar(0, "1.01", "1.01", "1.01", "1.01").Open)
	second := bar(1835, "103", "106", "97", "104")
	second.Volume = ptr(bar(0, "0.12", "0.12", "0.12", "0.12").Open)
	csv := bar(2100, "101", "103", "100", "102")
	if _, err := e.store(ctx, "MES", "5m", []c.KlineBar{csv}, c.KlineSourceCSV, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store(ctx, "MES", "5m", []c.KlineBar{open, second, bar(1850, "104", "105", "100", "101"), bar(2123, "98", "130", "80", "120"), bar(2410, "111", "115", "109", "112")}, c.KlineSourcePublic, true); err != nil {
		t.Fatal(err)
	}
	if _, err := e.store(ctx, "AAPL", "1h", []c.KlineBar{bar(1800, "1", "2", "1", "2")}, c.KlineSourcePublic, true); err != nil {
		t.Fatal(err)
	}
	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		e, err = New(nil, dir)
		if err != nil {
			t.Fatal(err)
		}

		series, err := e.LatestBars(ctx, "MES", "5m", 10)
		if err != nil || len(series.Bars) != 3 {
			t.Fatalf("series=%+v, err=%v", series, err)
		}
		b := series.Bars[0]
		if b.OpenTime != 1800 || b.Open.String() != "100" || b.High.String() != "106" || b.Low.String() != "97" || b.Close.String() != "101" || b.Volume.String() != "1.13" {
			t.Fatalf("public bucket %+v", b)
		}
		if b := series.Bars[1]; b.OpenTime != 2100 || b.Source != c.KlineSourceCSV || !b.Close.Equal(csv.Close.Decimal) {
			t.Fatalf("CSV bucket %+v", b)
		}
		if b := series.Bars[2]; b.OpenTime != 2400 || b.Close.String() != "112" || b.Volume != nil {
			t.Fatalf("standalone public bucket %+v", b)
		}
		hourly, err := e.LatestBars(ctx, "AAPL", "1h", 10)
		if err != nil || len(hourly.Bars) != 1 || hourly.Bars[0].OpenTime != 1800 {
			t.Fatalf("session-relative hourly bucket %+v %v", hourly, err)
		}
		if err := e.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFeedObservationProjectionAndLatestBarsCutoff(t *testing.T) {
	ctx := context.Background()
	e := testEngine(t)
	const fetched = int64(10000)
	bars := []c.KlineBar{bar(1200, "1", "2", "1", "2"), bar(1500, "2", "3", "1", "3"), bar(1800, "3", "4", "1", "4"), bar(2100, "4", "5", "1", "5")}
	// Saturday 2026-05-30 16:00 UTC (closed weekend) vs Thursday 2026-05-28 15:00 UTC+ (active Globex/RTH)
	const activeBase = int64(1779980400)
	const weekendFetched = int64(1780156800)
	for idx, tc := range []struct {
		fetchedAt    int64
		lag          int64
		closedMarket bool
	}{
		{activeBase, 0, false}, {activeBase + 5000, 59, false}, {activeBase + 10000, 60, false}, {activeBase + 15000, 119, false},
		{activeBase + 20000, 120, false}, {activeBase + 25000, 602, false}, {activeBase + 30000, 3600, false}, {weekendFetched, 3600, true},
	} {
		_ = idx
		asOf := tc.fetchedAt - tc.lag
		o := &feedObservation{asOf: asOf, fetchedAt: tc.fetchedAt}
		if _, err := e.storeBars(ctx, "MES", "5m", bars, c.KlineSourcePublic, true, o); err != nil {
			t.Fatal(err)
		}
		for _, now := range []int64{tc.fetchedAt, tc.fetchedAt + 421} {
			covered, lag, delayed, err := e.FeedObservation(ctx, "mesz6", "5m", now)
			// Covered cutoff must stay anchored at asOf and NEVER advance when no new fetch succeeded.
			if err != nil || covered != asOf {
				t.Fatalf("stored lag=%d now=%d: covered=%d want=%d err=%v", tc.lag, now, covered, asOf, err)
			}
			if tc.closedMarket {
				if lag != 0 || delayed {
					t.Fatalf("closed market lag=%d: got lag=%d delayed=%t", tc.lag, lag, delayed)
				}
				continue
			}
			unfetched := now - tc.fetchedAt
			wantLag := now - asOf
			if tc.lag < 60 && unfetched < 600 {
				wantLag = 0
			}
			if lag != wantLag || delayed != (wantLag >= 120) {
				t.Fatalf("stored lag=%d now=%d: lag=%d wantLag=%d delayed=%t", tc.lag, now, lag, wantLag, delayed)
			}
		}
	}
	// R2 P1-1: A historical sub-range store ending before the cached tail (2100) must NOT overwrite feed_as_of.
	tailAsOf := weekendFetched + 35
	if _, err := e.storeBars(ctx, "MES", "5m", []c.KlineBar{bar(2100, "4", "5", "1", "5")}, c.KlineSourcePublic, true, &feedObservation{asOf: tailAsOf, fetchedAt: weekendFetched + 100}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.storeBars(ctx, "MES", "5m", []c.KlineBar{bar(900, "1", "2", "1", "2")}, c.KlineSourcePublic, true, &feedObservation{asOf: tailAsOf + 900, fetchedAt: weekendFetched + 200}); err != nil {
		t.Fatal(err)
	}
	covered, _, _, err := e.FeedObservation(ctx, "MES", "5m", tailAsOf+1200)
	if err != nil || covered != tailAsOf {
		t.Fatalf("historical sub-range advanced tail coverage: covered=%d want=%d err=%v", covered, tailAsOf, err)
	}
	series, err := e.LatestBarsBefore(ctx, "MES", "5m", 1800, 2)
	if err != nil || len(series.Bars) != 2 || series.Bars[0].OpenTime != 1500 || series.Bars[1].OpenTime != 1800 {
		t.Fatalf("bounded series=%+v err=%v", series, err)
	}
}
