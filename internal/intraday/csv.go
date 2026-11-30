package intraday

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

// Mapping keys name normalized fields and values are exact CSV headers.
var fillColumns = map[string][]string{
	"symbol":      {"Symbol", "Instrument", "Contract", "Ticker", "Product"},
	"executed_at": {"Executed At", "Execution Time", "Fill Time", "Fill Timestamp", "DateTime", "Timestamp", "Time", "Date and Time", "Trade Date Time", "Closing Time"},
	"date":        {"Trade Date", "Date", "Fill Date"},
	"action":      {"Action", "Side", "Buy/Sell", "B/S", "Market Pos."},
	"qty":         {"Qty", "Quantity", "Filled Qty", "Filled Quantity", "Fill Qty", "Size", "Contracts"},
	"price":       {"Price", "Fill Price", "Filled Price", "Avg Fill Price", "Average Fill Price", "Trade Price", "Execution Price", "Average Price", "Avg Price"},
	"fee":         {"Fee", "Fees", "Commission", "Total Fees", "Commissions"},
	"account":     {"Account", "Account Name", "Account ID", "Client Account ID"},
	"status":      {"Status", "Order Status"},
	"note":        {"Leg Note", "Note", "Notes"},
}

var brokerColumns = map[c.CSVSourceFormat]map[string][]string{
	c.CSVSourceFormatIbkr:        {"action": {"Buy/Sell"}, "price": {"TradePrice", "T. Price"}, "fee": {"IBCommission", "Comm/Fee"}, "symbol": {"Symbol"}, "executed_at": {"Date/Time", "TradeTime", "Trade Time"}},
	c.CSVSourceFormatTradingview: {"symbol": {"Symbol"}, "qty": {"Filled Qty", "Filled Quantity"}, "price": {"Fill Price", "Avg Fill Price", "Filled Price"}, "executed_at": {"Execution Time", "Fill Time", "Closing Time", "Time", "Timestamp"}},
	c.CSVSourceFormatTradovate:   {"symbol": {"Contract"}, "qty": {"Fill Qty", "Filled Qty", "Quantity"}, "price": {"Fill Price", "Avg Fill Price"}, "executed_at": {"Fill Time", "Fill Timestamp", "Timestamp"}},
	c.CSVSourceFormatNinjatrader: {"symbol": {"Instrument"}, "qty": {"Quantity"}, "action": {"Action", "Market pos."}, "price": {"Price"}, "executed_at": {"Time"}},
}

var summaryColumns = map[string][]string{
	"entry_time": {"Entry Time"}, "exit_time": {"Exit Time"}, "entry_price": {"Entry Price"}, "exit_price": {"Exit Price"},
	"buy_time": {"Bought Timestamp", "Buy Timestamp", "Buy Time"}, "sell_time": {"Sold Timestamp", "Sell Timestamp", "Sell Time"},
	"buy_price": {"Buy Price"}, "sell_price": {"Sell Price"},
}

func headerKey(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

// Detect on distinctive columns; the generic normalized format uses CUSTOM
// (the contract has no separate generic or automatic enum).
func identifyFormat(headers map[string]int) c.CSVSourceFormat {
	has := func(keys ...string) bool {
		for _, k := range keys {
			if _, ok := headers[k]; ok {
				return true
			}
		}
		return false
	}
	switch {
	case has("ibcommission", "commfee", "clientaccountid", "tprice") || (has("buysell") && has("tradedatetime", "tradetime", "datetime")):
		return c.CSVSourceFormatIbkr
	case has("instrument") && has("marketpos", "entryname", "entrytime", "executionid"):
		return c.CSVSourceFormatNinjatrader
	case has("contract", "boughttimestamp", "soldtimestamp") && has("filltime", "filltimestamp", "filledqty", "fillprice", "boughttimestamp", "soldtimestamp"):
		return c.CSVSourceFormatTradovate
	case has("placingtime", "closingtime", "avgfillprice", "filledqty") && has("symbol", "ticker"):
		return c.CSVSourceFormatTradingview
	default:
		return c.CSVSourceFormatCustom
	}
}

func buildMapping(headers map[string]int, format c.CSVSourceFormat, custom map[string]string) (map[string]int, error) {
	mapping := make(map[string]int)
	for _, aliases := range []map[string][]string{fillColumns, summaryColumns} {
		for key, names := range aliases {
			choices := append(slices.Clone(brokerColumns[format][key]), key)
			for _, name := range append(choices, names...) {
				if col, ok := headers[headerKey(name)]; ok {
					mapping[key] = col
					break
				}
			}
		}
	}
	for key, name := range custom {
		_, fill := fillColumns[key]
		_, summary := summaryColumns[key]
		if !fill && !summary {
			return nil, invalidRequest("Unknown mapping field: " + key)
		}
		col, ok := headers[headerKey(name)]
		if !ok || headerKey(name) == "" {
			return nil, invalidRequest("Missing mapped CSV header: " + name)
		}
		mapping[key] = col
	}
	return mapping, nil
}

var (
	csvNumber   = regexp.MustCompile(`^[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?$`)
	ninjaExpiry = regexp.MustCompile(`^([^ ]+) +(0[1-9]|1[0-2])-([0-9]{2}|[0-9]{4})$`)
)

func parseCSVDecimal(raw string) (c.Decimal, error) {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")") {
		s = "-" + strings.TrimSpace(s[1:len(s)-1])
	}
	if sign, amount, ok := strings.Cut(s, "$"); ok && (sign == "" || sign == "-" || sign == "+") {
		s = sign + amount
	}
	if len(s) > 128 || !csvNumber.MatchString(s) {
		return c.Decimal{}, errors.New("Expected a decimal number")
	}
	n, err := decimal.NewFromString(strings.ReplaceAll(s, ",", ""))
	return c.Decimal{Decimal: n}, err
}

func parseCSVTime(raw string, loc *time.Location) (time.Time, error) {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05Z07:00", "2006-01-02 15:04:05 -0700", "2006-01-02 15:04:05 -07:00"} {
		if t, err := time.Parse(layout, raw); err == nil {
			return t.UTC(), nil
		}
	}
	for _, layout := range []string{
		"2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02T15:04:05", "2006-01-02, 15:04:05", "2006-01-02,15:04:05",
		"20060102;150405", "20060102 150405", "20060102 15:04:05", "2006-01-02;15:04:05",
		"1/2/2006 15:04:05", "1/2/2006 15:04", "1/2/2006 3:04:05 PM", "1/2/2006 3:04 PM", "1/2/06 15:04:05", "1/2/06 3:04:05 PM",
	} {
		wall, e := time.Parse(layout, raw)
		if e != nil {
			continue
		}
		t, e := time.ParseInLocation(layout, raw, loc)
		if e != nil {
			continue
		}
		wallClock := func(v time.Time) time.Time {
			y, m, d := v.Date()
			h, n, s := v.Clock()
			return time.Date(y, m, d, h, n, s, v.Nanosecond(), time.UTC)
		}
		if wallClock(t) != wall {
			return time.Time{}, errors.New("Local time does not exist; use a timestamp with an explicit offset")
		}
		for _, around := range []time.Time{t.Add(-24 * time.Hour), t.Add(24 * time.Hour)} {
			_, base := t.Zone()
			_, other := around.Zone()
			if base != other && wallClock(t.Add(time.Duration(base-other)*time.Second)) == wall {
				return time.Time{}, errors.New("Local time is ambiguous; use a timestamp with an explicit offset")
			}
		}
		return t.UTC(), nil
	}
	return time.Time{}, errors.New("Expected an RFC3339 or supported broker date/time")
}

type csvFillGroup struct {
	raw  string
	inst instrument
	legs []c.ExecutionLeg
}

type csvPreview struct {
	response c.CSVImportPreview
	format   c.CSVSourceFormat
}

func previewCSV(ctx context.Context, q querier, in c.CSVImportInput) (csvPreview, error) {
	var out csvPreview
	if err := checkReferences(ctx, q, in.WorkbookID, nil); err != nil {
		return out, err
	}
	loc := eastern
	if zone := value(in.DateTimeZone); zone != "" {
		var err error
		if zone == "Local" {
			return out, invalidRequest("Use an explicit IANA date_time_zone")
		}
		if loc, err = time.LoadLocation(zone); err != nil {
			return out, invalidRequest("Invalid IANA date_time_zone")
		}
	}
	reader, header, wrappedIBKR, err := csvHeader(in.CSV)
	if err != nil {
		return out, err
	}
	format, cols, mode, err := configureCSV(in, header, wrappedIBKR)
	if err != nil {
		return out, err
	}
	out.format = format
	issue := func(row int, key, code string, err error) {
		out.response.Issues = append(out.response.Issues, c.CSVImportIssue{Row: row, Field: key, Code: code, Message: err.Error()})
	}
	type groupKey struct{ account, symbol string }
	groups := make(map[groupKey]*csvFillGroup)
	known := make(map[string]instrument)
	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		row, readErr := reader.Read()
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			var parseErr *csv.ParseError
			if errors.As(readErr, &parseErr) {
				out.response.RowCount++
				issue(parseErr.StartLine, "", "INVALID_ROW", parseErr.Err)
				continue
			}
			return out, readErr
		}
		line, _ := reader.FieldPos(0)
		if wrappedIBKR {
			if len(row) < 3 || !strings.EqualFold(row[0], "Trades") || !strings.EqualFold(row[1], "Data") || !strings.EqualFold(row[2], "Order") {
				continue
			}
			row = row[2:]
		}
		out.response.RowCount++
		if len(row) != len(header) {
			issue(line, "", "INVALID_ROW", errors.New("Column count does not match header"))
			continue
		}
		get := func(key string) string {
			if pos, ok := cols[key]; ok {
				return strings.TrimSpace(row[pos])
			}
			return ""
		}
		switch headerKey(get("status")) {
		case "", "filled", "executed", "completed", "partiallyfilled", "partialfill":
		case "canceled", "cancelled", "rejected", "expired", "pending", "working", "inactive", "open", "submitted", "new", "accepted", "queued", "pendingcancel":
			continue // A known non-execution status is not a fill.
		default:
			issue(line, "status", "INVALID_VALUE", errors.New("Unrecognized order status"))
			continue
		}
		raw := upper(get("symbol"))
		lookup := csvLookupSymbol(raw, format)
		i, ok := known[lookup]
		if !ok {
			i, err = resolveInstrument(ctx, q, lookup, "")
			if err != nil {
				var bad invalidRequest
				if !errors.As(err, &bad) {
					return out, err
				}
				issue(line, "symbol", "UNKNOWN_INSTRUMENT", bad)
				continue
			}
			known[lookup] = i
		}
		legs, field, err := parseCSVLegs(get, mode, loc, out.format)
		if err != nil {
			issue(line, field, "INVALID_VALUE", err)
			continue
		}
		if mode != "fills" {
			// Matched round-trip exports already identify entry/exit legs; they
			// must not be re-netted against other matched rows or deliveries.
			base, err := normalizeTrade(c.TradeInput{WorkbookID: in.WorkbookID}, i, raw)
			if err != nil {
				return out, err
			}
			trades, err := executionTrades(legs, base, i, nil)
			if err != nil {
				return out, fmt.Errorf("CSV line %d: %w", line, err)
			}
			out.response.Trades = append(out.response.Trades, trades...)
			continue
		}
		key := groupKey{account: get("account"), symbol: lookup}
		group := groups[key]
		if group == nil {
			group = &csvFillGroup{raw: raw, inst: i}
			groups[key] = group
		}
		group.legs = append(group.legs, legs...)
	}
	keys := make([]groupKey, 0, len(groups))
	for key := range groups {
		keys = append(keys, key)
	}
	slices.SortFunc(keys, func(a, b groupKey) int {
		if n := strings.Compare(a.symbol, b.symbol); n != 0 {
			return n
		}
		return strings.Compare(a.account, b.account)
	})
	for _, key := range keys {
		group := groups[key]
		base, err := normalizeTrade(c.TradeInput{WorkbookID: in.WorkbookID}, group.inst, group.raw)
		if err != nil {
			return out, err
		}
		trades, err := executionTrades(group.legs, base, group.inst, nil)
		if err != nil {
			return out, err
		}
		out.response.Trades = append(out.response.Trades, trades...)
	}
	slices.SortStableFunc(out.response.Trades, func(a, b c.TradeDetail) int { return a.OpenedAt.Compare(b.OpenedAt) })
	if len(out.response.Trades) == 0 && len(out.response.Issues) == 0 {
		issue(0, "", "NO_FILLS", errors.New("CSV has no executions"))
	}
	return out, nil
}

func csvLookupSymbol(raw string, format c.CSVSourceFormat) string {
	switch format {
	case c.CSVSourceFormatTradingview:
		if _, visible, ok := strings.Cut(raw, ":"); ok {
			return visible
		}
	case c.CSVSourceFormatNinjatrader:
		if m := ninjaExpiry.FindStringSubmatch(raw); m != nil {
			month := int(m[2][0]-'0')*10 + int(m[2][1]-'0')
			return m[1] + string("FGHJKMNQUVXZ"[month-1]) + m[3][len(m[3])-2:]
		}
	}
	return raw
}

func csvHeader(contents string) (*csv.Reader, []string, bool, error) {
	data := strings.TrimSpace(strings.TrimPrefix(contents, "\uFEFF"))
	if data == "" {
		return nil, nil, false, invalidRequest("CSV is empty")
	}
	reader := csv.NewReader(strings.NewReader(data))
	reader.TrimLeadingSpace = true
	reader.FieldsPerRecord = -1
	// Infer comma, tab or semicolon without counting delimiters inside quotes.
	maxCols := 0
	for _, delim := range []rune{',', '\t', ';'} {
		candidate := csv.NewReader(strings.NewReader(data))
		candidate.Comma = delim
		row, err := candidate.Read()
		if err == nil && len(row) > maxCols {
			maxCols = len(row)
			reader.Comma = delim
		}
	}
	header, err := reader.Read()
	if err != nil {
		return nil, nil, false, invalidRequest("Cannot read CSV header")
	}
	// IBKR Activity Statement CSV may wrap fills as Trades,Header / Trades,Data.
	wrappedIBKR := len(header) > 1 && strings.EqualFold(header[1], "Header")
	if wrappedIBKR {
		for !strings.EqualFold(header[0], "Trades") || !strings.EqualFold(header[1], "Header") {
			header, err = reader.Read()
			if err != nil {
				return nil, nil, false, invalidRequest("IBKR statement does not contain a Trades section")
			}
			if len(header) < 2 {
				header = append(header, "")
			}
		}
		header = header[2:]
	}
	return reader, header, wrappedIBKR, nil
}

func configureCSV(in c.CSVImportInput, header []string, wrappedIBKR bool) (c.CSVSourceFormat, map[string]int, string, error) {
	headers := make(map[string]int, len(header))
	for pos, h := range header {
		key := headerKey(h)
		if key == "" {
			continue
		}
		if _, exists := headers[key]; exists {
			return "", nil, "", invalidRequest("Ambiguous CSV header: " + h)
		}
		headers[key] = pos
	}
	format := in.SourceFormat
	switch format {
	case "", "AUTO":
		format = identifyFormat(headers)
		if wrappedIBKR {
			format = c.CSVSourceFormatIbkr
		}
	case c.CSVSourceFormatCustom, c.CSVSourceFormatIbkr, c.CSVSourceFormatTradingview, c.CSVSourceFormatTradovate, c.CSVSourceFormatNinjatrader:
	default:
		return "", nil, "", invalidRequest("Unsupported source_format")
	}
	cols, err := buildMapping(headers, format, in.ColumnMapping)
	if err != nil {
		return "", nil, "", err
	}
	has := func(keys ...string) bool {
		for _, k := range keys {
			if _, ok := cols[k]; !ok {
				return false
			}
		}
		return true
	}
	var mode string
	switch {
	case has("symbol", "qty", "executed_at", "price") && (has("action") || wrappedIBKR):
		mode = "fills"
	case has("symbol", "qty", "entry_time", "exit_time", "entry_price", "exit_price", "action"):
		mode = "entry_exit"
	case has("symbol", "qty", "buy_time", "sell_time", "buy_price", "sell_price"):
		mode = "buy_sell"
	default:
		return "", nil, "", invalidRequest("Map symbol, time, action, quantity and price (or a supported round-trip export)")
	}
	return format, cols, mode, nil
}

func parseCSVLegs(get func(string) string, mode string, loc *time.Location, format c.CSVSourceFormat) ([]c.ExecutionLeg, string, error) {
	bad := func(key, msg string) ([]c.ExecutionLeg, string, error) { return nil, key, errors.New(msg) }
	qty, err := parseCSVDecimal(get("qty"))
	if err != nil || qty.IsZero() {
		return bad("qty", "Expected a nonzero quantity")
	}
	var action c.ExecutionAction
	switch headerKey(get("action")) {
	case "b", "buy", "long", "buytocover", "buytoopen", "bought", "bot":
		action = c.ExecutionActionBuy
	case "s", "sell", "short", "sellshort", "selltoclose", "sold", "sld":
		action = c.ExecutionActionSell
	case "":
		if format == c.CSVSourceFormatIbkr {
			action = c.ExecutionActionBuy
			if qty.IsNegative() {
				action = c.ExecutionActionSell
			}
		}
	}
	if mode != "buy_sell" && action == "" {
		return bad("action", "Expected BUY or SELL")
	}
	if qty.IsNegative() && action == c.ExecutionActionBuy {
		return bad("qty", "Negative quantity conflicts with BUY")
	}
	qty.Decimal = qty.Abs()
	var fee *c.Decimal
	if raw := get("fee"); raw != "" {
		f, err := parseCSVDecimal(raw)
		if err != nil {
			return nil, "fee", err
		}
		if f.IsNegative() && format != c.CSVSourceFormatIbkr {
			return bad("fee", "Expected a nonnegative fee")
		}
		f.Decimal = f.Abs()
		fee = &f
	}
	leg := func(ts, price string, side c.ExecutionAction) (c.ExecutionLeg, string, error) {
		stamp := get(ts)
		if ts == "executed_at" && get("date") != "" && !strings.ContainsAny(stamp, "-/;") {
			stamp = get("date") + " " + stamp
		}
		at, err := parseCSVTime(stamp, loc)
		if err != nil {
			return c.ExecutionLeg{}, ts, err
		}
		if !validRecordedAt(at) {
			return c.ExecutionLeg{}, ts, errors.New("Timestamp outside supported range")
		}
		p, err := parseCSVDecimal(get(price))
		if err != nil {
			return c.ExecutionLeg{}, price, err
		}
		note := get("note")
		return c.ExecutionLeg{ExecutedAt: at, Action: side, Qty: qty, Price: p, Fee: fee, LegNote: &note}, "", nil
	}
	if mode == "fills" {
		l, k, err := leg("executed_at", "price", action)
		return []c.ExecutionLeg{l}, k, err
	}
	firstTime, secondTime, firstPrice, secondPrice := "entry_time", "exit_time", "entry_price", "exit_price"
	if mode == "buy_sell" {
		firstTime, secondTime, firstPrice, secondPrice, action = "buy_time", "sell_time", "buy_price", "sell_price", c.ExecutionActionBuy
	}
	other := c.ExecutionActionSell
	if action == other {
		other = c.ExecutionActionBuy
	}
	a, key, err := leg(firstTime, firstPrice, action)
	if err != nil {
		return nil, key, err
	}
	b, key, err := leg(secondTime, secondPrice, other)
	if err != nil {
		return nil, key, err
	}
	if mode == "entry_exit" && b.ExecutedAt.Before(a.ExecutedAt) {
		return bad(secondTime, "Exit time precedes entry time")
	}
	if mode == "buy_sell" && b.ExecutedAt.Equal(a.ExecutedAt) {
		return bad(secondTime, "Cannot determine trade direction from equal buy and sell timestamps")
	}
	if fee != nil {
		half := fee.Mul(decimal.New(5, -1))
		a.Fee, b.Fee = decimalPtr(half), decimalPtr(fee.Sub(half))
	}
	return []c.ExecutionLeg{a, b}, "", nil
}
