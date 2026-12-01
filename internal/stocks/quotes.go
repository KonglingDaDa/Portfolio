package stocks

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

const quoteCols = "symbol,quote_date,close_price,currency,source,updated_at"

func scanQuote(row scanner) (v c.StockQuote, err error) {
	var stamp string
	if err = row.Scan(&v.Symbol, &v.QuoteDate, &v.ClosePrice, &v.Currency, &v.Source, &stamp); err != nil {
		return v, err
	}
	v.UpdatedAt, err = time.Parse(time.RFC3339Nano, stamp)
	return v, err
}
func latestQuote(ctx context.Context, q queryer, symbol string) (*c.StockQuote, error) {
	v, err := scanQuote(q.QueryRowContext(ctx, "SELECT "+quoteCols+" FROM stock_quotes WHERE symbol=? ORDER BY quote_date DESC LIMIT 1", symbol))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}
func putQuote(ctx context.Context, tx *sql.Tx, v c.StockQuote) (bool, error) {
	res, err := tx.ExecContext(ctx, `INSERT INTO stock_quotes(symbol,quote_date,close_price,currency,source,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(symbol,quote_date) DO UPDATE SET close_price=excluded.close_price,currency=excluded.currency,source=excluded.source,updated_at=excluded.updated_at WHERE stock_quotes.source!='MANUAL' OR excluded.source='MANUAL'`, v.Symbol, v.QuoteDate, v.ClosePrice, v.Currency, v.Source, stamp(v.UpdatedAt))
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}
func (s service) saveQuote(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.StockQuoteInput](w, r, 16<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	symbol, err := ticker(r.PathValue("symbol"))
	if err != nil {
		fail(w, r, err)
		return
	}
	now := s.now().UTC()
	date, err := parseDay(in.QuoteDate)
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	if in.Currency == "" {
		in.Currency = "USD"
	}
	if err != nil || date.Format(time.DateOnly) > dayOf(now) || !in.ClosePrice.IsPositive() || in.Currency != "USD" {
		fail(w, r, invalid("Quote requires a valid nonfuture date, positive close price, and USD"))
		return
	}
	ctx := r.Context()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer tx.Rollback()
	if err := ensureInstrument(ctx, tx, symbol); err != nil {
		fail(w, r, err)
		return
	}
	v := c.StockQuote{StockQuoteInput: *in, Symbol: symbol, Source: c.QuoteSourceManual, UpdatedAt: now}
	if _, err := putQuote(ctx, tx, v); err != nil {
		fail(w, r, err)
		return
	}
	if err := tx.Commit(); err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, v)
}

type quoteProvider interface {
	history(context.Context, string, string) (quoteWindow, error)
}
type publicProvider struct {
	client       *http.Client
	yahoo, stooq string
	now          func() time.Time
}

func publicQuotes() publicProvider {
	return publicProvider{client: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}, yahoo: "https://query1.finance.yahoo.com/v8/finance/chart/", stooq: "https://stooq.com/q/d/l/", now: time.Now}
}

type quoteWindow struct {
	bars   []c.StockQuote
	splits []closeSplit // Yahoo only; Stooq relies on the ledger.
}

func (p publicProvider) history(ctx context.Context, symbol, from string) (quoteWindow, error) {
	a, cancel := context.WithTimeout(ctx, 4*time.Second)
	window, first := p.yahooClose(a, symbol, from)
	cancel()
	if first == nil {
		return window, nil
	}
	if ctx.Err() != nil {
		return quoteWindow{}, ctx.Err()
	}
	window, second := p.stooqClose(ctx, symbol, from)
	if second == nil {
		return window, nil
	}
	return quoteWindow{}, errors.Join(fmt.Errorf("Yahoo: %w", first), fmt.Errorf("Stooq: %w", second))
}
func (p publicProvider) get(ctx context.Context, endpoint string, parse func(io.Reader) error) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Portfolio local close-price refresh)")
	resp, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	bounded := &io.LimitedReader{R: resp.Body, N: 1 << 20}
	if err := parse(bounded); err != nil {
		return err
	}
	if bounded.N == 0 {
		return errors.New("response exceeded 1 MiB")
	}
	return nil
}

type yahooSplitEvent struct {
	Date        int64       `json:"date"`
	Numerator   json.Number `json:"numerator"`
	Denominator json.Number `json:"denominator"`
}

type yahooCloseResponse struct {
	Chart struct {
		Result []struct {
			Meta struct {
				Currency string `json:"currency"`
				Offset   int    `json:"gmtoffset"`
				Current  struct {
					Regular struct {
						End int64 `json:"end"`
					} `json:"regular"`
				} `json:"currentTradingPeriod"`
			} `json:"meta"`
			Events struct {
				Splits map[string]yahooSplitEvent `json:"splits"`
			} `json:"events"`
			Timestamps []int64 `json:"timestamp"`
			Indicators struct {
				Quote []struct {
					Close []*json.Number `json:"close"`
				} `json:"quote"`
			} `json:"indicators"`
		} `json:"result"`
	} `json:"chart"`
}

func (p publicProvider) yahooClose(ctx context.Context, symbol, from string) (quoteWindow, error) {
	now := p.now().UTC()
	if from == "" {
		from = dayOf(now.AddDate(0, 0, -10))
	}
	start, err := parseDay(from)
	if err != nil {
		return quoteWindow{}, err
	}
	q := url.Values{"interval": {"1d"}, "events": {"split"}, "period1": {fmt.Sprint(start.Unix())}, "period2": {fmt.Sprint(now.Unix())}}
	endpoint := p.yahoo + url.PathEscape(strings.ReplaceAll(symbol, ".", "-")) + "?" + q.Encode()
	var body yahooCloseResponse
	if err := p.get(ctx, endpoint, func(r io.Reader) error { return json.NewDecoder(r).Decode(&body) }); err != nil {
		return quoteWindow{}, err
	}
	if len(body.Chart.Result) != 1 {
		return quoteWindow{}, errors.New("no chart data")
	}
	result := body.Chart.Result[0]
	if result.Meta.Currency != "USD" || len(result.Indicators.Quote) != 1 {
		return quoteWindow{}, errors.New("no USD closing prices")
	}
	offset := time.Duration(result.Meta.Offset) * time.Second
	today := dayOf(now.Add(offset))
	prices := result.Indicators.Quote[0].Close
	events, err := parseYahooSplits(result.Events.Splits, offset, today)
	if err != nil {
		return quoteWindow{}, err
	}
	out := quoteWindow{splits: events}
	for i, ts := range result.Timestamps {
		if i >= len(prices) || prices[i] == nil || ts <= 0 {
			continue
		}
		day := dayOf(time.Unix(ts, 0).Add(offset))
		// The latest daily bar can still be developing while the regular market is open.
		if day < from || day > today || (day == today && (result.Meta.Current.Regular.End == 0 || now.Unix() < result.Meta.Current.Regular.End)) {
			continue
		}
		price, err := publicPrice(prices[i].String())
		if err != nil {
			continue
		}
		out.bars = append(out.bars, c.StockQuote{StockQuoteInput: c.StockQuoteInput{QuoteDate: day, Currency: "USD", ClosePrice: price}, Symbol: symbol, Source: c.QuoteSourceYahoo, UpdatedAt: now})
	}
	if len(out.bars) == 0 {
		return quoteWindow{}, errors.New("no completed USD close")
	}
	return out, nil
}
func parseYahooSplits(events map[string]yahooSplitEvent, offset time.Duration, today string) ([]closeSplit, error) {
	var splits []closeSplit
	for _, event := range events {
		if event.Date <= 0 {
			return nil, errors.New("invalid Yahoo split date")
		}
		day := dayOf(time.Unix(event.Date, 0).Add(offset))
		if day > today {
			continue
		}
		num, ne := publicPrice(event.Numerator.String())
		den, de := publicPrice(event.Denominator.String())
		if ne != nil || de != nil {
			return nil, errors.New("invalid Yahoo split ratio")
		}
		ratio := div(num.Decimal, den.Decimal)
		if !ratio.IsPositive() {
			return nil, errors.New("invalid Yahoo split ratio")
		}
		splits = append(splits, closeSplit{day: day, ratio: ratio})
	}
	return splits, nil
}

func (p publicProvider) stooqClose(ctx context.Context, symbol, from string) (quoteWindow, error) {
	now := p.now().UTC()
	if from == "" {
		from = dayOf(now.AddDate(0, 0, -30))
	}
	q := url.Values{"s": {strings.ToLower(strings.ReplaceAll(symbol, "-", ".")) + ".us"}, "i": {"d"}, "d1": {strings.ReplaceAll(from, "-", "")}, "d2": {now.Format("20060102")}}
	var out quoteWindow
	err := p.get(ctx, p.stooq+"?"+q.Encode(), func(r io.Reader) error {
		reader := csv.NewReader(r)
		header, err := reader.Read()
		if err != nil {
			return err
		}
		dateIx, closeIx := -1, -1
		for i, h := range header {
			switch strings.ToLower(strings.TrimSpace(h)) {
			case "date":
				dateIx = i
			case "close":
				closeIx = i
			}
		}
		if dateIx < 0 || closeIx < 0 {
			return errors.New("no close column in CSV")
		}
		for {
			row, err := reader.Read()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return err
			}
			d := row[dateIx]
			date, err := parseDay(d)
			if err != nil || d < from || d > dayOf(now) {
				continue
			}
			// A row dated today is not treated as a close before the latest US 4pm close.
			if d == dayOf(now) && now.Before(date.Add(21*time.Hour)) {
				continue
			}
			price, err := publicPrice(row[closeIx])
			if err != nil {
				continue
			}
			out.bars = append(out.bars, c.StockQuote{StockQuoteInput: c.StockQuoteInput{QuoteDate: d, Currency: "USD", ClosePrice: price}, Symbol: symbol, Source: c.QuoteSourceStooq, UpdatedAt: now})
		}
		if len(out.bars) == 0 {
			return errors.New("no completed USD close")
		}
		return nil
	})
	return out, err
}
func publicPrice(raw string) (c.Decimal, error) {
	if len(raw) > 128 {
		return c.Decimal{}, errors.New("invalid close price")
	}
	d, err := decimal.NewFromString(raw)
	if err != nil || !d.IsPositive() || d.Exponent() < -30 || d.Exponent() > 18 {
		return c.Decimal{}, errors.New("invalid close price")
	}
	return dec(d), nil
}

func (s service) refreshQuotes(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.QuoteRefreshRequest](w, r, 16<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	symbols, err := s.refreshSymbols(r.Context(), in.Symbols)
	if err != nil {
		fail(w, r, err)
		return
	}
	data := s.fetchQuotes(r.Context(), symbols, "")
	out, err := s.updateCache(r.Context(), data)
	if err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, c.QuoteRefresh{Results: out})
}
func (s service) refreshSymbols(ctx context.Context, input []string) ([]string, error) {
	if len(input) == 0 {
		rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT a.symbol FROM stock_activities a JOIN stock_accounts s ON a.account_id=s.id WHERE a.symbol IS NOT NULL AND NOT s.is_archived ORDER BY a.symbol LIMIT 33`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		input = []string{"SPY", "QQQ"}
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				return nil, err
			}
			input = append(input, v)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	out, err := quoteSymbols(input)
	if err == nil && len(out) > 32 {
		err = invalid("Select at most 32 symbols per refresh or backfill")
	}
	return out, err
}

func quoteSymbols(input []string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, v := range input {
		symbol, err := ticker(v)
		if err != nil {
			return nil, err
		}
		if !seen[symbol] {
			out = append(out, symbol)
			seen[symbol] = true
		}
	}
	return out, nil
}

type fetchedQuote struct {
	symbol string
	window quoteWindow
	err    error
}

func (s service) fetchQuotes(ctx context.Context, symbols []string, from string) []fetchedQuote {
	ctx, cancel := context.WithTimeout(ctx, 32*time.Second)
	defer cancel()
	out := make([]fetchedQuote, len(symbols))
	jobs := make(chan int, len(symbols))
	var wg sync.WaitGroup
	for i := range symbols {
		jobs <- i
	}
	close(jobs)
	for i := 0; i < min(8, len(symbols)); i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				sym := symbols[j]
				job, cancel := context.WithTimeout(ctx, 8*time.Second)
				window, err := s.provider.history(job, sym, from)
				cancel()
				slices.SortFunc(window.bars, func(a, b c.StockQuote) int { return strings.Compare(a.QuoteDate, b.QuoteDate) })
				out[j] = fetchedQuote{sym, window, err}
			}
		}()
	}
	wg.Wait()
	return out
}
func (s service) updateCache(ctx context.Context, items []fetchedQuote) (c.List[c.QuoteRefreshItem], error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	out := make(c.List[c.QuoteRefreshItem], 0, len(items))
	for _, data := range items {
		quote, err := s.cacheItem(ctx, tx, data)
		if err != nil {
			return nil, err
		}
		out = append(out, quote)
	}
	return out, tx.Commit()
}
func (s service) cacheItem(ctx context.Context, tx *sql.Tx, data fetchedQuote) (c.QuoteRefreshItem, error) {
	out := c.QuoteRefreshItem{Symbol: data.symbol}
	if data.err != nil || len(data.window.bars) == 0 {
		cached, err := latestQuote(ctx, tx, data.symbol)
		if err != nil {
			return out, err
		}
		out.Quote = cached
		out.UsedCache = cached != nil
		out.Error = quoteFetchError(data.err)
		return out, nil
	}
	if err := ensureInstrument(ctx, tx, data.symbol); err != nil {
		var bad invalid
		if errors.As(err, &bad) {
			out.Error = &c.APIError{Code: c.CodeInvalidRequest, Message: bad.Error()}
			return out, nil
		}
		return out, err
	}
	if _, err := persistWindow(ctx, tx, data, dayOf(s.now())); err != nil {
		return out, err
	}
	latest := data.window.bars[len(data.window.bars)-1]
	cached, err := latestQuote(ctx, tx, data.symbol)
	if err != nil {
		return out, err
	}
	out.Quote = cached
	out.UsedCache = cached != nil && (cached.QuoteDate != latest.QuoteDate || cached.Source != latest.Source)
	return out, nil
}
