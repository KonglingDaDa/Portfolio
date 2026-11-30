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
func putQuote(ctx context.Context, tx *sql.Tx, v c.StockQuote) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO stock_quotes(symbol,quote_date,close_price,currency,source,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(symbol,quote_date) DO UPDATE SET close_price=excluded.close_price,currency=excluded.currency,source=excluded.source,updated_at=excluded.updated_at WHERE stock_quotes.source!='MANUAL' OR excluded.source='MANUAL'`, v.Symbol, v.QuoteDate, v.ClosePrice, v.Currency, v.Source, stamp(v.UpdatedAt))
	return err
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
	if err := putQuote(ctx, tx, v); err != nil {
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
	latest(context.Context, string) (*c.StockQuote, error)
}
type publicProvider struct {
	client       *http.Client
	yahoo, stooq string
	now          func() time.Time
}

func publicQuotes() publicProvider {
	return publicProvider{client: &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}, yahoo: "https://query1.finance.yahoo.com/v8/finance/chart/", stooq: "https://stooq.com/q/d/l/", now: time.Now}
}
func (p publicProvider) latest(ctx context.Context, symbol string) (*c.StockQuote, error) {
	a, cancel := context.WithTimeout(ctx, 4*time.Second)
	quote, first := p.yahooClose(a, symbol)
	cancel()
	if first == nil {
		return quote, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	quote, second := p.stooqClose(ctx, symbol)
	if second == nil {
		return quote, nil
	}
	return nil, errors.Join(fmt.Errorf("Yahoo: %w", first), fmt.Errorf("Stooq: %w", second))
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
			Timestamps []int64 `json:"timestamp"`
			Indicators struct {
				Quote []struct {
					Close []*json.Number `json:"close"`
				} `json:"quote"`
			} `json:"indicators"`
		} `json:"result"`
	} `json:"chart"`
}

func (p publicProvider) yahooClose(ctx context.Context, symbol string) (*c.StockQuote, error) {
	endpoint := p.yahoo + url.PathEscape(strings.ReplaceAll(symbol, ".", "-")) + "?range=10d&interval=1d"
	var body yahooCloseResponse
	if err := p.get(ctx, endpoint, func(r io.Reader) error { return json.NewDecoder(r).Decode(&body) }); err != nil {
		return nil, err
	}
	if len(body.Chart.Result) != 1 {
		return nil, errors.New("no chart data")
	}
	result := body.Chart.Result[0]
	if result.Meta.Currency != "USD" || len(result.Indicators.Quote) != 1 {
		return nil, errors.New("no USD closing prices")
	}
	now := p.now().UTC()
	offset := time.Duration(result.Meta.Offset) * time.Second
	today := dayOf(now.Add(offset))
	prices := result.Indicators.Quote[0].Close
	var out *c.StockQuote
	for i, ts := range result.Timestamps {
		if i >= len(prices) || prices[i] == nil || ts <= 0 {
			continue
		}
		day := dayOf(time.Unix(ts, 0).Add(offset))
		// The latest daily bar can still be developing while the regular market is open.
		if day > today || (day == today && (result.Meta.Current.Regular.End == 0 || now.Unix() < result.Meta.Current.Regular.End)) {
			continue
		}
		price, err := publicPrice(prices[i].String())
		if err != nil {
			continue
		}
		if out == nil || day > out.QuoteDate {
			out = &c.StockQuote{StockQuoteInput: c.StockQuoteInput{QuoteDate: day, Currency: "USD", ClosePrice: price}, Symbol: symbol, Source: c.QuoteSourceYahoo, UpdatedAt: now}
		}
	}
	if out == nil {
		return nil, errors.New("no completed USD close")
	}
	return out, nil
}
func (p publicProvider) stooqClose(ctx context.Context, symbol string) (*c.StockQuote, error) {
	now := p.now().UTC()
	q := url.Values{"s": {strings.ToLower(strings.ReplaceAll(symbol, "-", ".")) + ".us"}, "i": {"d"}, "d1": {now.AddDate(0, 0, -30).Format("20060102")}, "d2": {now.Format("20060102")}}
	var out *c.StockQuote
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
			if err != nil || d > dayOf(now) {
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
			if out == nil || d > out.QuoteDate {
				out = &c.StockQuote{StockQuoteInput: c.StockQuoteInput{QuoteDate: d, Currency: "USD", ClosePrice: price}, Symbol: symbol, Source: c.QuoteSourceStooq, UpdatedAt: now}
			}
		}
		if out == nil {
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
	data := s.fetchQuotes(r.Context(), symbols)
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
	if len(out) > 32 {
		return nil, invalid("Select at most 32 symbols per refresh")
	}
	return out, nil
}

type fetchedQuote struct {
	symbol string
	q      *c.StockQuote
	err    error
}

func (s service) fetchQuotes(ctx context.Context, symbols []string) []fetchedQuote {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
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
				quote, err := s.provider.latest(ctx, sym)
				out[j] = fetchedQuote{sym, quote, err}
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
	if data.err != nil || data.q == nil {
		cached, err := latestQuote(ctx, tx, data.symbol)
		if err != nil {
			return out, err
		}
		out.Quote = cached
		out.UsedCache = cached != nil
		code := c.CodeUpstream
		message := "No USD close from Yahoo or Stooq"
		if data.err != nil {
			message += ": " + data.err.Error()
		}
		if errors.Is(data.err, context.DeadlineExceeded) {
			code = c.CodeTimeout
		}
		out.Error = &c.APIError{Code: code, Message: message}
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
	if err := putQuote(ctx, tx, *data.q); err != nil {
		return out, err
	}
	cached, err := latestQuote(ctx, tx, data.symbol)
	if err != nil {
		return out, err
	}
	out.Quote = cached
	out.UsedCache = cached != nil && (cached.QuoteDate != data.q.QuoteDate || cached.Source != data.q.Source)
	return out, nil
}
