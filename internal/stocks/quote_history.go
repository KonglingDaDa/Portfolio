package stocks

import (
	"context"
	"database/sql"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type closeSplit struct {
	day   string
	ratio decimal.Decimal
}

// A split recorded in several active accounts is one corporate action, not
// several. Do not use an archived account's historical corrections.
func ledgerSplits(ctx context.Context, q queryer, symbol, through string) ([]closeSplit, error) {
	rows, err := q.QueryContext(ctx, `SELECT a.occurred_at,a.split_ratio FROM stock_activities a JOIN stock_accounts s ON a.account_id=s.id WHERE a.activity_type='SPLIT' AND a.symbol=? AND NOT s.is_archived AND substr(a.occurred_at,1,10)<=? ORDER BY a.occurred_at`, symbol, through)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []closeSplit
	seen := map[string]bool{}
	for rows.Next() {
		var ts string
		var ratio c.Decimal
		if err := rows.Scan(&ts, &ratio); err != nil {
			return nil, err
		}
		date, err := time.Parse(time.RFC3339Nano, ts)
		if err != nil || !ratio.IsPositive() {
			return nil, fmt.Errorf("invalid stored split for %s", symbol)
		}
		day := dayOf(date)
		key := day + "/" + ratio.String()
		if !seen[key] {
			out = append(out, closeSplit{day, ratio.Decimal})
			seen[key] = true
		}
	}
	return out, rows.Err()
}

func splitFactor(splits []closeSplit, day string) decimal.Decimal {
	out := one
	for _, s := range splits {
		if day < s.day {
			out = out.Mul(s.ratio)
		}
	}
	return out
}

func (s service) listQuotes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f, err := dateFilter("", q.Get("date_from"), q.Get("date_to"))
	if err != nil {
		fail(w, r, err)
		return
	}
	adjust := q.Get("adjust")
	if adjust != "" && adjust != "splits" {
		fail(w, r, invalid("adjust must be splits"))
		return
	}
	var symbols []string
	if raw := q.Get("symbols"); raw != "" {
		symbols, err = quoteSymbols(strings.Split(raw, ","))
		if err != nil {
			fail(w, r, err)
			return
		}
	}
	items, err := s.getQuotePoints(r.Context(), f, symbols, adjust == "splits")
	if err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, items)
}

func (s service) getQuotePoints(ctx context.Context, f filter, symbols []string, adjust bool) (c.List[c.StockQuotePoint], error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	stmt := "SELECT " + quoteCols + " FROM stock_quotes WHERE quote_date BETWEEN ? AND ?"
	args := []any{f.from, f.to}
	today := dayOf(s.now())
	if f.to == "" {
		args[1] = today
	}
	if len(symbols) > 0 {
		stmt += " AND symbol IN (" + strings.Repeat("?,", len(symbols)-1) + "?)"
		for _, sym := range symbols {
			args = append(args, sym)
		}
	}
	rows, err := tx.QueryContext(ctx, stmt+" ORDER BY quote_date,symbol", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out c.List[c.StockQuotePoint]
	for rows.Next() {
		q, err := scanQuote(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c.StockQuotePoint{StockQuote: q, AdjustedClose: q.ClosePrice})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if adjust {
		events := map[string][]closeSplit{}
		for i, point := range out {
			splits, ok := events[point.Symbol]
			if !ok {
				splits, err = ledgerSplits(ctx, tx, point.Symbol, today)
				if err != nil {
					return nil, err
				}
				events[point.Symbol] = splits
			}
			if factor := splitFactor(splits, point.QuoteDate); !factor.Equal(one) {
				out[i].AdjustedClose = dec(div(point.ClosePrice.Decimal, factor))
			}
		}
	}
	return out, tx.Commit()
}

func (s service) backfillQuotes(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.QuoteBackfillRequest](w, r, 16<<10)
	if err != nil {
		fail(w, r, err)
		return
	}
	now := s.now().UTC()
	start, err := parseDay(in.DateFrom)
	if err != nil || in.DateFrom > dayOf(now) || in.DateFrom < dayOf(now.AddDate(0, 0, -799)) {
		fail(w, r, invalid("date_from must be within the last 800 calendar days"))
		return
	}
	if len(in.Symbols) == 0 {
		fail(w, r, invalid("Select at least one symbol"))
		return
	}
	ctx := r.Context()
	symbols, err := s.refreshSymbols(ctx, in.Symbols)
	if err != nil {
		fail(w, r, err)
		return
	}
	data := s.fetchQuotes(ctx, symbols, dayOf(start))
	out, err := s.cacheBackfill(ctx, data, dayOf(now))
	if err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}

func (s service) cacheBackfill(ctx context.Context, data []fetchedQuote, today string) (c.List[c.QuoteBackfillItem], error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	out := make(c.List[c.QuoteBackfillItem], 0, len(data))
	for _, item := range data {
		v := c.QuoteBackfillItem{Symbol: item.symbol}
		var err error
		if item.err != nil || len(item.window.bars) == 0 {
			v.Error = quoteFetchError(item.err)
		} else if err = ensureInstrument(ctx, tx, item.symbol); err == nil {
			v, err = persistWindow(ctx, tx, item, today)
		}
		var bad invalid
		if errors.As(err, &bad) {
			v.Error = &c.APIError{Code: c.CodeInvalidRequest, Message: bad.Error()}
		} else if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, tx.Commit()
}

func persistWindow(ctx context.Context, tx *sql.Tx, data fetchedQuote, today string) (c.QuoteBackfillItem, error) {
	out := c.QuoteBackfillItem{Symbol: data.symbol}
	bars, splits := data.window.bars, data.window.splits
	first, last := bars[0].QuoteDate, bars[len(bars)-1].QuoteDate
	if bars[0].Source == c.QuoteSourceStooq {
		var err error
		splits, err = ledgerSplits(ctx, tx, data.symbol, today)
		if err != nil {
			return out, err
		}
	}
	for _, s := range splits {
		if first < s.day {
			out.SplitsApplied++
		}
	}
	for _, bar := range bars {
		bar.ClosePrice = dec(bar.ClosePrice.Mul(splitFactor(splits, bar.QuoteDate)))
		written, err := putQuote(ctx, tx, bar)
		if err != nil {
			return out, err
		}
		if written {
			out.Inserted++
		} else {
			out.KeptManual++
		}
	}
	out.FirstDate, out.LastDate = &first, &last
	return out, nil
}

func quoteFetchError(err error) *c.APIError {
	code, message := c.CodeUpstream, "No USD close from Yahoo or Stooq"
	if err != nil {
		message += ": " + err.Error()
	}
	if errors.Is(err, context.DeadlineExceeded) {
		code = c.CodeTimeout
	}
	return &c.APIError{Code: code, Message: message}
}

func addQuoteImportIssue(out *c.QuoteImportResult, line int, field string, err error) {
	out.Issues = append(out.Issues, c.CSVImportIssue{Row: line, Field: field, Code: string(c.CodeInvalidRequest), Message: err.Error()})
}

const maxQuoteCSV = 4 << 20

func (s service) importQuotes(w http.ResponseWriter, r *http.Request) {
	in, err := decode[c.QuoteImportInput](w, r, 6*maxQuoteCSV+8192) // JSON string escaping can expand CSV bytes.
	if err != nil {
		fail(w, r, err)
		return
	}
	if len(in.CSV) > maxQuoteCSV {
		fail(w, r, invalid("Quote CSV exceeds 4 MiB"))
		return
	}
	now := s.now().UTC()
	rows, result, err := parseQuoteCSV(in.CSV, now)
	if err == nil {
		err = s.storeImportedQuotes(r.Context(), rows, &result)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	c.WriteJSON(w, 200, result)
}

type importedQuote struct {
	quote c.StockQuote
	line  int
}

func parseQuoteCSV(input string, now time.Time) ([]importedQuote, c.QuoteImportResult, error) {
	var out c.QuoteImportResult
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(input, "\ufeff")))
	reader.FieldsPerRecord = -1
	header, err := reader.Read()
	if err != nil {
		return nil, out, invalid("Expected a quote CSV header: date,symbol,close[,currency]")
	}
	for i := range header {
		header[i] = strings.ToLower(strings.TrimSpace(header[i]))
	}
	if h := strings.Join(header, ","); h != "date,symbol,close" && h != "date,symbol,close,currency" {
		return nil, out, invalid("Quote CSV header must be date,symbol,close[,currency]")
	}
	var quotes []importedQuote
	for {
		row, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		out.Rows++
		if out.Rows > 50000 {
			return nil, out, invalid("Quote CSV exceeds 50,000 rows")
		}
		if err != nil {
			// A broken quoted field can absorb subsequent records, so reject malformed syntax.
			return nil, out, invalid(fmt.Sprintf("Invalid quote CSV record %d: %v", out.Rows+1, err))
		}
		line, _ := reader.FieldPos(0)
		quote, field, err := parseQuoteRow(row, len(header), now)
		if err != nil {
			addQuoteImportIssue(&out, line, field, err)
			continue
		}
		quotes = append(quotes, importedQuote{quote, line})
	}
	return quotes, out, nil
}

func parseQuoteRow(row []string, columns int, now time.Time) (c.StockQuote, string, error) {
	if len(row) != columns {
		return c.StockQuote{}, "", invalid("Wrong number of CSV columns")
	}
	date := strings.TrimSpace(row[0])
	if _, err := parseDay(date); err != nil || date > dayOf(now) {
		return c.StockQuote{}, "date", invalid("Quote date must be YYYY-MM-DD and not in the future")
	}
	sym, err := ticker(row[1])
	if err != nil {
		return c.StockQuote{}, "symbol", err
	}
	price, err := publicPrice(strings.TrimSpace(row[2]))
	if err != nil {
		return c.StockQuote{}, "close", err
	}
	if columns == 4 && !strings.EqualFold(strings.TrimSpace(row[3]), "USD") {
		return c.StockQuote{}, "currency", invalid("Quote currency must be USD")
	}
	return c.StockQuote{StockQuoteInput: c.StockQuoteInput{QuoteDate: date, Currency: "USD", ClosePrice: price}, Symbol: sym, Source: c.QuoteSourceImport, UpdatedAt: now}, "", nil
}

func (s service) storeImportedQuotes(ctx context.Context, rows []importedQuote, out *c.QuoteImportResult) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	instruments := map[string]error{}
	for _, row := range rows {
		instrumentErr, ok := instruments[row.quote.Symbol]
		if !ok {
			instrumentErr = ensureInstrument(ctx, tx, row.quote.Symbol)
			instruments[row.quote.Symbol] = instrumentErr
		}
		if instrumentErr != nil {
			var bad invalid
			if !errors.As(instrumentErr, &bad) {
				return instrumentErr
			}
			addQuoteImportIssue(out, row.line, "symbol", bad)
			continue
		}
		written, err := putQuote(ctx, tx, row.quote)
		if err != nil {
			return err
		}
		if written {
			out.Upserted++
		} else {
			out.KeptManual++
		}
	}
	return tx.Commit()
}
