package marketdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
	"portfolio/internal/db"
)

type providerFunc func(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, error)

func (f providerFunc) Fetch(ctx context.Context, s string, i c.KlineInterval, a, b time.Time) ([]c.KlineBar, error) {
	return f(ctx, s, i, a, b)
}
func ptr[T any](v T) *T { return &v }
func testEngine(t *testing.T, options ...Option) *Engine {
	t.Helper()
	dir := t.TempDir()
	ledger, err := db.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := ledger.Close(); err != nil {
			t.Error(err)
		}
	})
	options = append([]Option{WithProvider(providerFunc(func(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, error) {
		return nil, errors.New("offline test provider")
	}))}, options...)
	e, err := New(ledger, dir, options...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := e.Close(); err != nil {
			t.Error(err)
		}
	})
	return e
}
func bar(ts int64, o, h, l, cl string) c.KlineBar {
	return c.KlineBar{OpenTime: ts, Open: dec(decimal.RequireFromString(o)), High: dec(decimal.RequireFromString(h)), Low: dec(decimal.RequireFromString(l)), Close: dec(decimal.RequireFromString(cl))}
}
func mustImport(t *testing.T, e *Engine, s string, i c.KlineInterval, raw string) c.KlineImportCSVResult {
	t.Helper()
	out, err := e.ImportCSV(context.Background(), c.KlineImportCSVRequest{Symbol: s, Interval: i, CSV: raw})
	if err != nil {
		t.Fatal(err)
	}
	return out
}
func TestCSVFormatsTimezonesAndAtomicValidation(t *testing.T) {
	cases := []struct {
		name, raw string
		want      int64
	}{
		{"TradingView", "time,open,high,low,close,Volume\n1780322400,100.10,103.20,99.30,102.40,10\n", 1780322400},
		{"MT5", "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\n2026.06.01\t10:00:00\t100.10\t103.20\t99.30\t102.40\t12\t10\n", 1780322400},
		{"NinjaTrader", "date;time;open;high;low;close;volume\n2026-06-01;10:00:00;100.10;103.20;99.30;102.40;10\n", 1780322400},
		{"datetime", "datetime,OPEN,HIGH,LOW,CLOSE,volume\n2026-06-01T10:00:00-04:00,100.10,103.20,99.30,102.40,10\n", 1780322400},
		{"milliseconds", "timestamp,open,high,low,close\n1780322400123,100.10,103.20,99.30,102.40\n", 1780322400},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e := testEngine(t)
			out := mustImport(t, e, " mesz6 ", "1m", tc.raw)
			if out.Symbol != "MES" || out.Inserted != 1 || out.FirstTime.Unix() != tc.want {
				t.Fatalf("%+v", out)
			}
			q, err := e.Query(context.Background(), c.KlineQuery{Symbol: "MES", Interval: "1m"})
			if err != nil || len(q.Bars) != 1 || q.Bars[0].Close.String() != "102.4" {
				t.Fatalf("%+v %v", q, err)
			}
		})
	}
	e := testEngine(t)
	for _, bad := range []string{"NaN,103,99,102,10", "100,99,98,102,10", "100,103,101,102,10", "100,103,99,102,-1", "1e999999,103,99,102,10"} {
		raw := "time,open,high,low,close,volume\n1780322400,100,103,99,102,10\n1780322460," + bad + "\n"
		if _, err := e.ImportCSV(context.Background(), c.KlineImportCSVRequest{Symbol: "MES", Interval: "1m", CSV: raw}); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	status, err := e.Status(context.Background())
	if err != nil || status.TotalBars != 0 {
		t.Fatalf("invalid import partially persisted %+v %v", status, err)
	}
	loc, _ := time.LoadLocation("America/New_York")
	for _, raw := range []string{"2026-06-01 10:00:00", "2026-06-01 10:00", "2026/06/01 10:00:00", "06/01/2026 10:00"} {
		got, err := parseTime(raw, loc)
		if err != nil || got.Unix() != 1780322400 {
			t.Fatalf("%s: %s %v", raw, got, err)
		}
	}
	got, err := parseTime("2026-06-01", loc)
	if err != nil || got.Format(time.RFC3339) != "2026-06-01T04:00:00Z" {
		t.Fatalf("date: %s %v", got, err)
	}
}
func TestCSVProtectionAndConcurrentWriters(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	ts := int64(1780322400)
	mustImport(t, e, "MES", "1m", "time,open,high,low,close\n1780322400,100,110,90,105\n")
	public := []c.KlineBar{bar(ts, "100", "120", "80", "110"), bar(ts+60, "100", "120", "80", "110")}
	counts, err := e.store(ctx, "MES", "1m", public, c.KlineSourcePublic, true)
	if err != nil || counts.keptCSV != 1 || counts.inserted != 1 {
		t.Fatalf("%+v %v", counts, err)
	}
	raw := "time,open,high,low,close\n1780322400,100,115,85,112\n1780322460,100,118,88,114\n"
	// Default (omitted OverwriteCSV) protects existing CSV rows while still upgrading PUBLIC rows!
	out, err := e.ImportCSV(ctx, c.KlineImportCSVRequest{Symbol: "MES", Interval: "1m", CSV: raw})
	if err != nil || out.Skipped != 1 || out.Updated != 1 {
		t.Fatalf("default CSV protection %+v %v", out, err)
	}
	out, err = e.ImportCSV(ctx, c.KlineImportCSVRequest{Symbol: "MES", Interval: "1m", CSV: raw, OverwriteCSV: ptr(true)})
	if err != nil || out.Updated != 2 {
		t.Fatalf("explicit CSV overwrite %+v %v", out, err)
	}
	var wg sync.WaitGroup
	for n := 0; n < 8; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := e.store(ctx, "MES", "1m", public, c.KlineSourcePublic, true); err != nil {
				t.Error(err)
			}
			if _, err := e.Query(ctx, c.KlineQuery{Symbol: "MES", Interval: "1m"}); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	q, err := e.Query(ctx, c.KlineQuery{Symbol: "MES", Interval: "1m"})
	if err != nil || q.Bars[0].Close.String() != "112" || q.Bars[0].Source != c.KlineSourceCSV {
		t.Fatalf("%+v %v", q, err)
	}
}
func TestYahooDecimalAggregationAndLimits(t *testing.T) {
	const ts = 1780315200 // UTC 12:00, four-hour boundary
	var oversized atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if oversized.Load() {
			_, _ = w.Write([]byte(strings.Repeat(" ", (8<<20)+1)))
			return
		}
		if r.URL.Path != "/v8/finance/chart/MES=F" || r.URL.Query().Get("interval") != "60m" || r.URL.Query().Get("period1") != fmt.Sprint(ts) || r.URL.Query().Get("period2") != fmt.Sprint(ts+14400) {
			t.Errorf("unexpected Yahoo request %s", r.URL)
		}
		_, _ = fmt.Fprintf(w, `{"chart":{"error":null,"result":[{"timestamp":[%d,%d,%d,%d],"indicators":{"quote":[{"open":[100.1,101.2,102.3,103.4],"high":[102.1,103.2,104.3,105.4],"low":[99.1,100.2,101.3,102.4],"close":[101.2,102.3,103.4,104.5],"volume":[0.1,0.2,0.3,0.4]}]}}]}}`, ts, ts+3600, ts+7200, ts+10800)
	}))
	defer upstream.Close()
	e := testEngine(t, WithBaseURL(upstream.URL))
	from, to := time.Unix(ts, 0), time.Unix(ts+14400, 0)
	out, err := e.Fetch(context.Background(), c.KlineFetchRequest{Symbol: "MESZ6", Interval: "4h", FromTime: &from, ToTime: &to})
	if err != nil || out.Fetched != 1 || out.ProviderSymbol != "MES=F" {
		t.Fatalf("%+v %v", out, err)
	}
	q, err := e.Query(context.Background(), c.KlineQuery{Symbol: "MES", Interval: "4h"})
	if err != nil || len(q.Bars) != 1 {
		t.Fatalf("%+v %v", q, err)
	}
	b := q.Bars[0]
	if b.OpenTime != ts || b.Open.String() != "100.1" || b.High.String() != "105.4" || b.Low.String() != "99.1" || b.Close.String() != "104.5" || b.Volume.String() != "1" {
		t.Fatalf("aggregate %+v", b)
	}
	narrowFrom, narrowTo := from.Add(time.Hour), to.Add(-time.Hour)
	if _, err := e.Fetch(context.Background(), c.KlineFetchRequest{Symbol: "MES", Interval: "4h", FromTime: &narrowFrom, ToTime: &narrowTo}); err != nil {
		t.Fatal(err)
	}
	q, err = e.Query(context.Background(), c.KlineQuery{Symbol: "MES", Interval: "4h"})
	if err != nil || q.Bars[0].Open.String() != "100.1" || q.Bars[0].Volume.String() != "1" {
		t.Fatalf("narrow request damaged aggregate: %+v %v", q, err)
	}
	oversized.Store(true)
	if _, err := e.Fetch(context.Background(), c.KlineFetchRequest{Symbol: "MES", Interval: "4h", FromTime: &from, ToTime: &to}); err == nil || !strings.Contains(err.Error(), "8 MiB") {
		t.Fatalf("response limit %v", err)
	}
}
func TestWindowNormalizationEMAAndLifecycle(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	if _, err := e.ledger.Exec(`INSERT INTO instruments(symbol,name,asset_class,root_symbol,multiplier,tick_size,default_fee_per_unit) VALUES('ABC','Custom','FUTURES','ABC','1','1','0')`); err != nil {
		t.Fatal(err)
	}
	for raw, want := range map[string]string{"MESZ6": "MES", "MNQH5": "MNQ", "GCG26": "GC", "AAPL": "AAPL", "ABCH26": "ABC", "AAPLH5": "AAPLH5"} {
		got, _, err := e.normalize(ctx, raw)
		if err != nil || got != want {
			t.Fatalf("%s => %s %v", raw, got, err)
		}
	}
	from, to, err := sessionWindow("2026-03-08", true, "1m")
	if err != nil || from.Format(time.RFC3339) != "2026-03-07T23:00:00Z" || to.Format(time.RFC3339) != "2026-03-08T21:00:00Z" {
		t.Fatalf("DST window %s %s %v", from, to, err)
	}
	bars := []c.KlineBar{}
	ts := int64(1780322400)
	for n := 0; n < 65; n++ {
		v := "10"
		if n >= 60 {
			v = "20"
		}
		bars = append(bars, bar(ts+int64(n)*60, v, v, v, v))
	}
	if _, err := e.store(ctx, "MES", "1m", bars, c.KlineSourceCSV, true); err != nil {
		t.Fatal(err)
	}
	from, to = time.Unix(ts+3600, 0), time.Unix(ts+3900, 0)
	q, err := e.Query(ctx, c.KlineQuery{Symbol: "MES", Interval: "1m", FromTime: &from, ToTime: &to})
	if err != nil || len(q.EMA20) != 5 || q.EMA20[0].Value.String() != "10.952381" {
		t.Fatalf("EMA %+v %v", q, err)
	}
	offline, err := e.Query(ctx, c.KlineQuery{Symbol: "AAPL", Interval: "1m", AutoFetch: ptr(true)})
	if err != nil || offline.FetchNotice == "" || len(offline.Bars) != 0 {
		t.Fatalf("offline %+v %v", offline, err)
	}
	uri := sqlitePathURI(`C:\Users\Desk Name\klines.db`, true)
	if uri.String() != "file:///C:/Users/Desk%20Name/klines.db" {
		t.Fatal(uri.String())
	}
	dir := t.TempDir()
	cache, err := New(nil, dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(dir, "klines.db"), filepath.Join(dir, "closed.db")); err != nil {
		t.Fatal(err)
	}
	memory, err := New(nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := memory.Close(); err != nil {
		t.Fatal(err)
	}
}
func addTrade(t *testing.T, e *Engine, id, dir string, closed any) {
	t.Helper()
	_, err := e.ledger.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,total_qty,avg_entry_price,avg_exit_price,initial_stop_price,multiplier_snapshot,net_pnl) VALUES(?,'wb_default_live','MES','2026-06-01','2026-06-01T14:00:10Z',?,1,?,'10','105','115','95','5','0')`, id, closed, dir)
	if err != nil {
		t.Fatal(err)
	}
}
func TestExcursionsFirstEntryExecutionsAndIdempotency(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	addTrade(t, e, "long", "LONG", "2026-06-01T14:01:00Z")
	addTrade(t, e, "short", "SHORT", "2026-06-01T14:01:00Z")
	addTrade(t, e, "instant", "LONG", "2026-06-01T14:00:10Z")
	addTrade(t, e, "open", "LONG", nil)
	addTrade(t, e, "no-risk", "LONG", "2026-06-01T14:01:00Z")
	_, err := e.ledger.Exec(`UPDATE trades SET initial_stop_price='105' WHERE id='short'; UPDATE trades SET initial_stop_price=NULL WHERE id='no-risk'; INSERT INTO trade_executions(id,trade_id,executed_at,action,qty,price,sort_order) VALUES ('l1','long','2026-06-01T14:00:10Z','BUY','2','100',0),('l2','long','2026-06-01T14:00:20Z','BUY','8','110',1),('l3','long','2026-06-01T14:01:00Z','SELL','10','130',2),('s1','short','2026-06-01T14:00:10Z','SELL','2','100',0),('s2','short','2026-06-01T14:01:00Z','BUY','2','70',1)`)
	if err != nil {
		t.Fatal(err)
	}
	mustImport(t, e, "MES", "1m", "time,open,high,low,close\n2026-06-01T14:00:00Z,100,120,90,110\n2026-06-01T14:01:00Z,110,125,85,112\n")
	in := c.ExcursionBackfillRequest{WorkbookID: ptr("wb_default_live"), TradingDay: ptr("2026-06-01")}
	out, err := e.Backfill(ctx, in)
	if err != nil || out.Updated != 3 || out.Skipped != 2 {
		t.Fatalf("%+v %v", out, err)
	}
	// Closed exactly at 14:01:00Z must NOT include the post-exit 14:01:00..14:02:00 bar even when hold < 1m.
	for _, item := range out.Items {
		switch item.TradeID {
		case "long":
			if item.MAEPrice.String() != "90" || item.MFEPrice.String() != "130" || item.MAER.String() != "2" || item.MFER.String() != "6" || item.BarCount != 1 {
				t.Fatalf("long %+v", item)
			}
		case "short":
			if item.MAEPrice.String() != "120" || item.MFEPrice.String() != "70" || item.MAER.String() != "4" || item.MFER.String() != "6" || item.BarCount != 1 {
				t.Fatalf("short %+v", item)
			}
		case "no-risk":
			if item.MAER != nil || item.MFER != nil || !item.Updated {
				t.Fatal(item)
			}
		default:
			if item.SkipReason != "缺少有效持仓时间窗" {
				t.Fatal(item)
			}
		}
	}
	again, err := e.Backfill(ctx, in)
	if err != nil || again.Updated != 0 || again.Skipped != 5 {
		t.Fatalf("%+v %v", again, err)
	}
	var revision int
	if err := e.ledger.QueryRow("SELECT revision FROM trade_review_meta WHERE trade_id='long'").Scan(&revision); err != nil || revision != 2 {
		t.Fatalf("revision %d %v", revision, err)
	}
	// Subsecond close at 14:01:00.500Z genuinely overlaps the 14:01:00..14:02:00 bar.
	if _, err := e.ledger.Exec("UPDATE trades SET opened_at='2026-06-01T14:00:00Z', closed_at='2026-06-01T14:01:00.500Z' WHERE id='long'"); err != nil {
		t.Fatal(err)
	}
	in.TradeID = ptr("long")
	in.OverwriteExisting = ptr(true)
	overwritten, err := e.Backfill(ctx, in)
	if err != nil || overwritten.Items[0].BarCount != 2 || overwritten.Items[0].MAEPrice.String() != "85" || overwritten.Items[0].MAER.String() != "3" {
		t.Fatalf("subsecond boundary %+v %v", overwritten, err)
	}
}
func TestBackfillConcurrentAndPublicFallback(t *testing.T) {
	var one, five atomic.Int32
	p := providerFunc(func(_ context.Context, s string, i c.KlineInterval, a, b time.Time) ([]c.KlineBar, error) {
		if s != "MES=F" {
			t.Errorf("symbol %s", s)
		}
		if i == "1m" {
			one.Add(1)
			return nil, errors.New("expired retention")
		}
		five.Add(1)
		return []c.KlineBar{bar(1780322400, "100", "120", "90", "110")}, nil
	})
	e := testEngine(t, WithProvider(p))
	addTrade(t, e, "a", "LONG", "2026-06-01T14:02:00Z")
	addTrade(t, e, "b", "SHORT", "2026-06-01T14:02:00Z")
	in := c.ExcursionBackfillRequest{WorkbookID: ptr("wb_default_live"), TradingDay: ptr("2026-06-01"), AutoFetchPublic: ptr(true)}
	out, err := e.Backfill(context.Background(), in)
	if err != nil || out.Updated != 2 || one.Load() != 1 || five.Load() != 1 {
		t.Fatalf("%+v %v calls %d/%d", out, err, one.Load(), five.Load())
	}
	if _, err := e.ledger.Exec("UPDATE trades SET mae_price=NULL,mfe_price=NULL"); err != nil {
		t.Fatal(err)
	}
	var total atomic.Int32
	var wg sync.WaitGroup
	for n := 0; n < 6; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result, err := e.Backfill(context.Background(), in)
			if err != nil {
				t.Error(err)
				return
			}
			total.Add(int32(result.Updated))
		}()
	}
	wg.Wait()
	if total.Load() != 2 {
		t.Fatalf("concurrent updates %d", total.Load())
	}
}
func TestBackfillCoverageCompletenessAnd4hFallback(t *testing.T) {
	e := testEngine(t)
	ctx := context.Background()
	if _, err := e.ledger.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,total_qty,avg_entry_price,avg_exit_price,initial_stop_price,multiplier_snapshot,net_pnl) VALUES
		('hour-trade','wb_default_live','MES','2026-06-01','2026-06-01T14:00:00Z','2026-06-01T15:00:00Z',1,'LONG','1','100','110','95','5','50'),
		('fourh-trade','wb_default_live','NQ','2026-06-01','2026-06-01T12:00:00Z','2026-06-01T16:00:00Z',1,'LONG','1','200','210','190','20','200')`); err != nil {
		t.Fatal(err)
	}
	// A single stray 1m bar in a 1-hour hold window must be rejected rather than permanently writing partial MAE/MFE.
	mustImport(t, e, "MES", "1m", "time,open,high,low,close\n2026-06-01T14:00:00Z,100,105,99,102\n")
	partial, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("hour-trade")})
	if err != nil || partial.Updated != 0 || partial.Skipped != 1 || !strings.Contains(partial.Items[0].SkipReason, "覆盖不完整") {
		t.Fatalf("expected incomplete coverage skip, got %+v %v", partial, err)
	}
	// Once complete 5m bars exist, Backfill skips the incomplete 1m bar and uses the complete 5m series.
	var fiveCSV strings.Builder
	fiveCSV.WriteString("time,open,high,low,close\n")
	base := time.Date(2026, 6, 1, 14, 0, 0, 0, time.UTC)
	for i := 0; i < 12; i++ {
		low := "98"
		high := "112"
		if i == 7 {
			low = "92"
		}
		if i == 10 {
			high = "125"
		}
		fmt.Fprintf(&fiveCSV, "%s,100,%s,%s,105\n", base.Add(time.Duration(i)*5*time.Minute).Format(time.RFC3339), high, low)
	}
	mustImport(t, e, "MES", "5m", fiveCSV.String())
	complete, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("hour-trade")})
	if err != nil || complete.Updated != 1 || *complete.Items[0].IntervalUsed != "5m" || complete.Items[0].BarCount != 12 || complete.Items[0].MAEPrice.String() != "92" || complete.Items[0].MFEPrice.String() != "125" {
		t.Fatalf("expected complete 5m fallback, got %+v %v", complete, err)
	}
	// 4h cached bars also participate in default Backfill choices.
	mustImport(t, e, "NQ", "4h", "time,open,high,low,close\n2026-06-01T12:00:00Z,200,230,195,215\n")
	fourhOut, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("fourh-trade")})
	if err != nil || fourhOut.Updated != 1 || *fourhOut.Items[0].IntervalUsed != "4h" || fourhOut.Items[0].MFEPrice.String() != "230" {
		t.Fatalf("expected 4h backfill, got %+v %v", fourhOut, err)
	}

	// R2 P1-1: 12-minute hold missing a single active minute (14:06) must NOT pass 1m completeness or beat complete 5m!
	if _, err := e.ledger.Exec(`INSERT INTO trades(id,workbook_id,symbol,trading_day,opened_at,closed_at,weekday,direction,total_qty,avg_entry_price,avg_exit_price,initial_stop_price,multiplier_snapshot,net_pnl) VALUES
		('gap-12m','wb_default_live','GC','2026-06-01','2026-06-01T14:00:00Z','2026-06-01T14:12:00Z',1,'LONG','1','2000','2005','1995','100','500'),
		('halfhour-eq','wb_default_live','AAPL','2026-06-01','2026-06-01T13:35:00Z','2026-06-01T14:00:00Z',1,'LONG','10','190','192','188','1','20')`); err != nil {
		t.Fatal(err)
	}
	var gappy1m strings.Builder
	gappy1m.WriteString("time,open,high,low,close\n")
	for m := 0; m < 12; m++ {
		if m == 6 {
			continue // Missing active 14:06 minute!
		}
		fmt.Fprintf(&gappy1m, "2026-06-01T14:%02d:00Z,2000,2004,1998,2002\n", m)
	}
	mustImport(t, e, "GC", "1m", gappy1m.String())
	gappySkip, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("gap-12m")})
	if err != nil || gappySkip.Updated != 0 || !strings.Contains(gappySkip.Items[0].SkipReason, "覆盖不完整") {
		t.Fatalf("expected 11/12 gappy 1m to skip, got %+v %v", gappySkip, err)
	}
	mustImport(t, e, "GC", "5m", "time,open,high,low,close\n2026-06-01T14:00:00Z,2000,2006,1997,2003\n2026-06-01T14:05:00Z,2003,2012,1994,2008\n2026-06-01T14:10:00Z,2008,2010,2001,2005\n")
	gappyFallback, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("gap-12m")})
	if err != nil || gappyFallback.Updated != 1 || *gappyFallback.Items[0].IntervalUsed != "5m" || gappyFallback.Items[0].MAEPrice.String() != "1994" || gappyFallback.Items[0].MFEPrice.String() != "2012" {
		t.Fatalf("expected gappy 1m to fall back to complete 5m, got %+v %v", gappyFallback, err)
	}

	// R2 P1-2: aggregate4h must reject incomplete Yahoo hourly constituents (e.g. single 13:00 bar in 12:00..16:00 UTC).
	if agg := aggregate4h([]c.KlineBar{bar(time.Date(2026, 6, 1, 13, 0, 0, 0, time.UTC).Unix(), "100", "110", "95", "105")}, "MES=F"); len(agg) != 0 {
		t.Fatalf("expected incomplete 4h bucket to be dropped, got %+v", agg)
	}

	// R2 P2-3: non-UTC-aligned CSV 1h bar (13:30..14:30 UTC = 09:30..10:30 ET) validly covers 13:35..14:00 UTC trade.
	mustImport(t, e, "AAPL", "1h", "time,open,high,low,close\n2026-06-01T13:30:00Z,190,196,187.5,193\n")
	halfHourOut, err := e.Backfill(ctx, c.ExcursionBackfillRequest{TradeID: ptr("halfhour-eq")})
	if err != nil || halfHourOut.Updated != 1 || *halfHourOut.Items[0].IntervalUsed != "1h" || halfHourOut.Items[0].MAEPrice.String() != "187.5" || halfHourOut.Items[0].MFEPrice.String() != "196" {
		t.Fatalf("expected non-UTC-aligned 1h bar to cover trade, got %+v %v", halfHourOut, err)
	}
}

func TestBackfillRollbackAndSelectionLimits(t *testing.T) {
	e := testEngine(t)
	addTrade(t, e, "a", "LONG", "2026-06-01T14:02:00Z")
	addTrade(t, e, "b", "LONG", "2026-06-01T14:02:00Z")
	mustImport(t, e, "MES", "1m", "time,open,high,low,close\n1780322400,100,120,90,110\n1780322460,105,122,92,112\n")
	if _, err := e.ledger.Exec("UPDATE trades SET avg_entry_price='broken' WHERE id='b'"); err != nil {
		t.Fatal(err)
	}
	in := c.ExcursionBackfillRequest{WorkbookID: ptr("wb_default_live"), DateFrom: ptr("2026-06-01"), DateTo: ptr("2026-06-01")}
	if _, err := e.Backfill(context.Background(), in); err == nil {
		t.Fatal("accepted corrupt ledger")
	}
	var value sql.NullString
	if err := e.ledger.QueryRow("SELECT mae_price FROM trades WHERE id='a'").Scan(&value); err != nil || value.Valid {
		t.Fatalf("partial commit: %v %v", value, err)
	}
	if _, err := e.Backfill(context.Background(), c.ExcursionBackfillRequest{}); err == nil {
		t.Fatal("unscoped mutation accepted")
	}
}
