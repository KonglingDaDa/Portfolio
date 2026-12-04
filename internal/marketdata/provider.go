package marketdata

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const publicHint = "公开行情可能超出免费源保留窗口；请切换 5m/15m/1h 或导入平台 CSV"
const defaultYahooURL = "https://query1.finance.yahoo.com"

// Only local fixture servers can override the production source via environment.
// Parse the authority as well as the prefix to reject userinfo/hostname tricks.
func defaultYahooBaseURL() string {
	base := os.Getenv("PORTFOLIO_YAHOO_CHART_URL")
	if !strings.HasPrefix(base, "http://127.0.0.1:") && !strings.HasPrefix(base, "http://localhost:") {
		return defaultYahooURL
	}
	u, err := url.Parse(base)
	if err != nil || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") {
		return defaultYahooURL
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil || port < 1 || port > 65535 {
		return defaultYahooURL
	}
	return base
}

type yahoo struct {
	base   string
	client *http.Client
}

func newYahoo(base string) *yahoo {
	return &yahoo{strings.TrimRight(base, "/"), &http.Client{
		Timeout:       10 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

type metaProvider interface {
	FetchWithMeta(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, int64, error)
}

func (p *yahoo) Fetch(ctx context.Context, symbol string, interval c.KlineInterval, from, to time.Time) ([]c.KlineBar, error) {
	bars, _, err := p.FetchWithMeta(ctx, symbol, interval, from, to)
	return bars, err
}

func (p *yahoo) FetchWithMeta(ctx context.Context, symbol string, interval c.KlineInterval, from, to time.Time) ([]c.KlineBar, int64, error) {
	if step := intradayBucketSeconds(interval); step != 0 {
		from = time.Unix(floorBucket(from.Unix(), step), 0).UTC()
	}
	// Fetch whole UTC buckets so narrow requests cannot replace a complete 4h
	// cache record with an aggregate missing its first or last hourly bars.
	if interval == "4h" {
		from = time.Unix(from.Unix()-from.Unix()%14400, 0).UTC()
		if remainder := to.Unix() % 14400; remainder != 0 {
			to = time.Unix(to.Unix()+14400-remainder, 0).UTC()
		}
	}
	upstream := string(interval)
	if interval == "1h" || interval == "4h" {
		upstream = "60m"
	}
	u, err := url.Parse(p.base + "/v8/finance/chart/" + url.PathEscape(symbol))
	if err != nil {
		return nil, 0, err
	}
	q := u.Query()
	q.Set("interval", upstream)
	q.Set("period1", strconv.FormatInt(from.Unix(), 10))
	q.Set("period2", strconv.FormatInt(to.Unix(), 10))
	q.Set("includePrePost", "true")
	u.RawQuery = q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("User-Agent", "Portfolio/1.0")
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("公开行情请求失败: %w；%s", err, publicHint)
	}
	defer resp.Body.Close()
	const maxResponse = 8 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil {
		return nil, 0, err
	}
	if len(body) > maxResponse {
		return nil, 0, fmt.Errorf("公开行情响应超过 8 MiB")
	}
	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("公开行情 HTTP %d；%s", resp.StatusCode, publicHint)
	}
	var data struct {
		Chart struct {
			Error  json.RawMessage `json:"error"`
			Result []struct {
				Meta struct {
					RegularMarketTime     int64 `json:"regularMarketTime"`
					ExchangeDataDelayedBy int   `json:"exchangeDataDelayedBy"`
				} `json:"meta"`
				Timestamp  []int64 `json:"timestamp"`
				Indicators struct {
					Quote []struct {
						Open   []*json.Number `json:"open"`
						High   []*json.Number `json:"high"`
						Low    []*json.Number `json:"low"`
						Close  []*json.Number `json:"close"`
						Volume []*json.Number `json:"volume"`
					} `json:"quote"`
				} `json:"indicators"`
			} `json:"result"`
		} `json:"chart"`
	}
	if err = json.Unmarshal(body, &data); err != nil {
		return nil, 0, fmt.Errorf("公开行情 JSON 无效: %w", err)
	}
	if len(data.Chart.Result) == 0 || (len(data.Chart.Error) > 0 && string(data.Chart.Error) != "null") {
		return nil, 0, fmt.Errorf("公开源未返回有效行情；%s", publicHint)
	}
	r := data.Chart.Result[0]
	if len(r.Indicators.Quote) == 0 {
		return nil, 0, fmt.Errorf("公开源未返回价格；%s", publicHint)
	}
	prices := r.Indicators.Quote[0]
	bars := []c.KlineBar{}
	var rawMaxTs int64
	for n, ts := range r.Timestamp {
		if ts < from.Unix() || ts >= to.Unix() {
			continue
		}
		rawMaxTs = max(rawMaxTs, ts)
		b := c.KlineBar{OpenTime: ts, Source: c.KlineSourcePublic}
		missing := false
		for j, series := range [][]*json.Number{prices.Open, prices.High, prices.Low, prices.Close} {
			if n >= len(series) || series[n] == nil {
				missing = true
				break
			}
			d, err := parseDecimal(series[n].String())
			if err != nil {
				return nil, 0, err
			}
			switch j {
			case 0:
				b.Open = dec(d)
			case 1:
				b.High = dec(d)
			case 2:
				b.Low = dec(d)
			case 3:
				b.Close = dec(d)
			}
		}
		if missing {
			continue
		}
		if n < len(prices.Volume) && prices.Volume[n] != nil {
			d, err := parseDecimal(prices.Volume[n].String())
			if err != nil {
				return nil, 0, err
			}
			b.Volume = decPtr(d)
		}
		if err := validateBar(b); err != nil {
			return nil, 0, err
		}
		bars = append(bars, b)
	}
	slices.SortStableFunc(bars, func(a, b c.KlineBar) int {
		if a.OpenTime < b.OpenTime {
			return -1
		}
		if a.OpenTime > b.OpenTime {
			return 1
		}
		return 0
	})
	feedAsOf := r.Meta.RegularMarketTime
	bars = mergeYahooBuckets(bars, interval)
	if feedAsOf <= 0 && len(bars) > 0 {
		lastBucket := bars[len(bars)-1].OpenTime
		step := intervals[interval]
		if interval == "4h" {
			step = intervals["1h"]
		}
		if rawMaxTs > lastBucket && rawMaxTs < lastBucket+step {
			feedAsOf = rawMaxTs
		}
	}
	if interval == "4h" {
		bars = aggregate4h(bars, symbol)
	}
	return bars, max(0, feedAsOf), nil
}

func intradayBucketSeconds(interval c.KlineInterval) int64 {
	switch interval {
	case "1m", "5m", "15m":
		return intervals[interval]
	}
	return 0
}

// mergeBar folds later samples into the opening sample of the same bucket.
func mergeBar(first *c.KlineBar, later c.KlineBar) {
	first.High = dec(decimal.Max(first.High.Decimal, later.High.Decimal))
	first.Low = dec(decimal.Min(first.Low.Decimal, later.Low.Decimal))
	first.Close = later.Close
	if first.Volume == nil {
		first.Volume = later.Volume
	} else if later.Volume != nil {
		first.Volume = decPtr(first.Volume.Add(later.Volume.Decimal))
	}
}

func mergeYahooBuckets(bars []c.KlineBar, interval c.KlineInterval) []c.KlineBar {
	step := intradayBucketSeconds(interval)
	hourly := interval == "1h" || interval == "4h"
	out := bars[:0]
	for _, b := range bars {
		if step != 0 {
			b.OpenTime = floorBucket(b.OpenTime, step)
		}
		if len(out) > 0 {
			last := &out[len(out)-1]
			if b.OpenTime == last.OpenTime || (hourly && b.OpenTime < last.OpenTime+3600) {
				mergeBar(last, b)
				continue
			}
		}
		out = append(out, b)
	}
	return out
}

func isClosedYahooHour(hourStart int64, providerSym string) bool {
	up := strings.ToUpper(providerSym)
	if strings.HasSuffix(up, "-USD") {
		return false
	}
	futures := strings.HasSuffix(up, "=F")
	// An hourly slot [hourStart, hourStart+3600) is closed only if every minute inside it is closed.
	for m := int64(0); m < 3600; m += 900 {
		if !isClosedMarketBucket(hourStart+m, futures) {
			return false
		}
	}
	return true
}

// aggregate4h emits a 4h bucket only when every active constituent 1h slot inside
// [bucket, bucket+14400) is present, preventing partial hourly data from masquerading as complete 4h bars.
func aggregate4h(bars []c.KlineBar, providerSym string) []c.KlineBar {
	type group struct {
		bucket int64
		items  []c.KlineBar
	}
	groups := []group{}
	for _, b := range bars {
		bucket := floorBucket(b.OpenTime, 14400)
		if len(groups) == 0 || groups[len(groups)-1].bucket != bucket {
			groups = append(groups, group{bucket: bucket, items: []c.KlineBar{b}})
		} else {
			groups[len(groups)-1].items = append(groups[len(groups)-1].items, b)
		}
	}
	out := make([]c.KlineBar, 0, len(groups))
	for _, g := range groups {
		present := make(map[int64]bool, len(g.items))
		for _, item := range g.items {
			present[floorBucket(item.OpenTime, 3600)] = true
		}
		complete := true
		for h := g.bucket; h < g.bucket+14400; h += 3600 {
			if !present[h] && !isClosedYahooHour(h, providerSym) {
				complete = false
				break
			}
		}
		if !complete {
			continue
		}
		agg := g.items[0]
		agg.OpenTime = g.bucket
		for _, b := range g.items[1:] {
			agg.High = dec(decimal.Max(agg.High.Decimal, b.High.Decimal))
			agg.Low = dec(decimal.Min(agg.Low.Decimal, b.Low.Decimal))
			agg.Close = b.Close
			if agg.Volume != nil && b.Volume != nil {
				agg.Volume = decPtr(agg.Volume.Add(b.Volume.Decimal))
			} else {
				agg.Volume = nil
			}
		}
		out = append(out, agg)
	}
	return out
}

func (e *Engine) Fetch(ctx context.Context, in c.KlineFetchRequest) (c.KlineFetchResult, error) {
	w, err := e.window(ctx, c.KlineQuery{Symbol: in.Symbol, Interval: in.Interval, FromTime: in.FromTime, ToTime: in.ToTime, TradeID: in.TradeID, TradingDay: in.TradingDay})
	if err != nil {
		return c.KlineFetchResult{}, err
	}
	ps := providerSymbol(w.symbol)
	if in.ProviderSymbol != nil {
		ps = strings.TrimSpace(*in.ProviderSymbol)
		if ps == "" || len(ps) > 128 || strings.ContainsAny(ps, "\x00\r\n/\\") {
			return c.KlineFetchResult{}, invalid("无效公开源代码")
		}
	}
	return e.fetchWindow(ctx, w.symbol, ps, in.Interval, w.from, w.to)
}
func (e *Engine) fetchWindow(ctx context.Context, symbol, ps string, i c.KlineInterval, from, to time.Time) (c.KlineFetchResult, error) {
	out := c.KlineFetchResult{Symbol: symbol, ProviderSymbol: ps, Interval: i}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var bars []c.KlineBar
	var feedAsOf int64
	var err error
	if provider, ok := e.provider.(metaProvider); ok {
		bars, feedAsOf, err = provider.FetchWithMeta(ctx, ps, i, from, to)
	} else {
		bars, err = e.provider.Fetch(ctx, ps, i, from, to)
	}
	fetchedAt := time.Now().Unix()
	if err != nil {
		return out, err
	}
	if len(bars) > maxCSVRows {
		return out, fmt.Errorf("公开行情根数超过上限")
	}
	filtered := make([]c.KlineBar, 0, len(bars))
	seen := map[int64]bool{}
	for _, b := range bars {
		// An aggregate 4h bar may open before the requested boundary.
		if b.OpenTime+intervals[i] <= from.Unix() || b.OpenTime >= to.Unix() || seen[b.OpenTime] {
			continue
		}
		if err := validateBar(b); err != nil {
			return out, err
		}
		seen[b.OpenTime] = true
		filtered = append(filtered, b)
	}
	slices.SortFunc(filtered, func(a, b c.KlineBar) int {
		if a.OpenTime < b.OpenTime {
			return -1
		}
		if a.OpenTime > b.OpenTime {
			return 1
		}
		return 0
	})
	out.Fetched = len(filtered)
	if len(filtered) == 0 {
		out.Notice = "未取得 K 线；" + publicHint
		return out, nil
	}
	cappedAsOf := feedAsOf
	if cappedAsOf > 0 {
		cappedAsOf = min(cappedAsOf, to.Unix())
	}
	counts, err := e.storeBars(ctx, symbol, i, filtered, c.KlineSourcePublic, true, &feedObservation{asOf: cappedAsOf, fetchedAt: fetchedAt})
	if err != nil {
		return out, err
	}
	out.Inserted = counts.inserted
	out.Updated = counts.updated
	out.KeptCSV = counts.keptCSV
	out.FirstTime = stamp(filtered[0].OpenTime)
	out.LastTime = stamp(filtered[len(filtered)-1].OpenTime)
	return out, nil
}
