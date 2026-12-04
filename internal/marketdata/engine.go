// Package marketdata owns disposable OHLCV caches, independent of the ledger.
package marketdata

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/shopspring/decimal"
	_ "modernc.org/sqlite"
	c "portfolio/internal/contracts"
)

const maxBars = 5000
const maxCSVBytes = 16 << 20
const maxCSVRows = 200000

var intervals = map[c.KlineInterval]int64{"1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400}
var fineIntervals = []c.KlineInterval{"1m", "5m", "15m", "1h", "4h", "1d"}
var futuresSuffix = regexp.MustCompile(`^(.+)[FGHJKMNQUVXZ][0-9]{1,2}$`)
var commonFutures = map[string]bool{"MES": true, "MNQ": true, "MGC": true, "MYM": true, "M2K": true, "MCL": true, "ES": true, "NQ": true, "GC": true, "YM": true, "RTY": true, "CL": true, "SI": true, "ZB": true, "ZN": true, "6E": true, "6J": true}
var numberPattern = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]{1,2})?$`)

type invalid string

func (e invalid) Error() string { return string(e) }

type Provider interface {
	Fetch(context.Context, string, c.KlineInterval, time.Time, time.Time) ([]c.KlineBar, error)
}
type Option func(*Engine)

func WithProvider(p Provider) Option { return func(e *Engine) { e.provider = p } }
func WithBaseURL(base string) Option { return func(e *Engine) { e.provider = newYahoo(base) } }

type Engine struct {
	cache    *sql.DB
	ledger   *sql.DB
	path     string
	provider Provider
}

func sqlitePathURI(filePath string, windowsOS bool) url.URL {
	p := filepath.ToSlash(filePath)
	if windowsOS {
		p = strings.ReplaceAll(p, `\`, "/")
		if len(p) >= 2 && p[1] == ':' {
			p = "/" + p
		}
	}
	return url.URL{Scheme: "file", Path: p}
}

func New(ledger *sql.DB, stateDir string, opts ...Option) (*Engine, error) {
	e := &Engine{ledger: ledger, provider: newYahoo(defaultYahooBaseURL())}
	name := ":memory:"
	if stateDir != "" {
		if err := os.MkdirAll(stateDir, 0700); err != nil {
			return nil, err
		}
		p, err := filepath.Abs(filepath.Join(stateDir, "klines.db"))
		if err != nil {
			return nil, err
		}
		e.path = p
		u := sqlitePathURI(p, runtime.GOOS == "windows")
		name = u.String()
	}
	db, err := sql.Open("sqlite", name)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	e.cache = db
	_, err = db.Exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS kline_bars(
 symbol TEXT NOT NULL, interval TEXT NOT NULL CHECK(interval IN ('1m','5m','15m','1h','4h','1d')),
 open_time INTEGER NOT NULL, open TEXT NOT NULL, high TEXT NOT NULL, low TEXT NOT NULL, close TEXT NOT NULL,
 volume TEXT, source TEXT NOT NULL CHECK(source IN ('PUBLIC','CSV')), updated_at TEXT NOT NULL,
 PRIMARY KEY(symbol,interval,open_time)) STRICT`)
	if err != nil {
		return nil, errors.Join(err, db.Close())
	}
	for _, opt := range opts {
		opt(e)
	}
	if e.provider == nil {
		return nil, errors.Join(errors.New("marketdata provider is required"), db.Close())
	}
	return e, nil
}
func (e *Engine) Close() error { return e.cache.Close() }

type symbolQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func (e *Engine) normalize(ctx context.Context, symbol string) (string, bool, error) {
	var q symbolQuery
	if e.ledger != nil {
		q = e.ledger
	}
	return normalizeSymbol(ctx, q, symbol)
}

func normalizeSymbol(ctx context.Context, q symbolQuery, symbol string) (string, bool, error) {
	symbol = strings.ToUpper(strings.TrimSpace(symbol))
	if symbol == "" || len(symbol) > 64 || strings.ContainsAny(symbol, "\x00\r\n/\\") {
		return "", false, invalid("请提供有效品种代码")
	}
	isFuture := func(s string) (bool, error) {
		if commonFutures[s] {
			return true, nil
		}
		if q == nil {
			return false, nil
		}
		var asset string
		err := q.QueryRowContext(ctx, "SELECT asset_class FROM instruments WHERE symbol=?", s).Scan(&asset)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return asset == "FUTURES", err
	}
	if m := futuresSuffix.FindStringSubmatch(symbol); m != nil {
		ok, err := isFuture(m[1])
		if err != nil {
			return "", false, err
		}
		if ok {
			return m[1], true, nil
		}
	}
	f, err := isFuture(symbol)
	return symbol, f, err
}
func providerSymbol(s string) string {
	if commonFutures[s] {
		return s + "=F"
	}
	switch s {
	case "XAUUSD":
		return "GC=F"
	case "BTCUSD":
		return "BTC-USD"
	case "ETHUSD":
		return "ETH-USD"
	}
	return s
}
func checkInterval(i c.KlineInterval) error {
	if intervals[i] == 0 {
		return invalid("不支持的 K 线周期")
	}
	return nil
}
func parseDecimal(raw string) (decimal.Decimal, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) > 64 || !numberPattern.MatchString(raw) {
		return decimal.Zero, invalid("价格或成交量必须为有限十进制数")
	}
	d, err := decimal.NewFromString(raw)
	if err != nil {
		return decimal.Zero, invalid("无效十进制数")
	}
	return d, nil
}
func validateBar(b c.KlineBar) error {
	if b.OpenTime < 0 || b.OpenTime > 253402300799 {
		return invalid("K 线时间超出支持范围")
	}
	for _, d := range []decimal.Decimal{b.Open.Decimal, b.High.Decimal, b.Low.Decimal, b.Close.Decimal} {
		if _, err := parseDecimal(d.String()); err != nil {
			return err
		}
	}
	if b.High.LessThan(decimal.Max(b.Open.Decimal, b.Close.Decimal)) || b.Low.GreaterThan(decimal.Min(b.Open.Decimal, b.Close.Decimal)) || b.High.LessThan(b.Low.Decimal) {
		return invalid("K 线高低价与开收盘价不一致")
	}
	if b.Volume != nil {
		if _, err := parseDecimal(b.Volume.String()); err != nil {
			return err
		}
		if b.Volume.IsNegative() {
			return invalid("成交量不能为负数")
		}
	}
	return nil
}
func dec(d decimal.Decimal) c.Decimal     { return c.Decimal{Decimal: d} }
func decPtr(d decimal.Decimal) *c.Decimal { v := dec(d); return &v }
func stamp(t int64) *time.Time            { v := time.Unix(t, 0).UTC(); return &v }
func nullableDecimal(d *c.Decimal) any {
	if d == nil {
		return nil
	}
	return d.String()
}

type writeCounts struct{ inserted, updated, skipped, keptCSV int }

func (e *Engine) store(ctx context.Context, symbol string, interval c.KlineInterval, bars []c.KlineBar, source c.KlineSource, overwrite bool) (writeCounts, error) {
	var out writeCounts
	tx, err := e.cache.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, b := range bars {
		if err := validateBar(b); err != nil {
			return out, err
		}
		var previous string
		err := tx.QueryRowContext(ctx, "SELECT source FROM kline_bars WHERE symbol=? AND interval=? AND open_time=?", symbol, interval, b.OpenTime).Scan(&previous)
		exists := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return out, err
		}
		if exists && source == c.KlineSourcePublic && previous == string(c.KlineSourceCSV) {
			out.keptCSV++
			continue
		}
		if exists && source == c.KlineSourceCSV && previous == string(c.KlineSourceCSV) && !overwrite {
			out.skipped++
			continue
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO kline_bars(symbol,interval,open_time,open,high,low,close,volume,source,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(symbol,interval,open_time) DO UPDATE SET open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume=excluded.volume,source=excluded.source,updated_at=excluded.updated_at`, symbol, interval, b.OpenTime, b.Open.String(), b.High.String(), b.Low.String(), b.Close.String(), nullableDecimal(b.Volume), source, now)
		if err != nil {
			return out, err
		}
		if exists {
			out.updated++
		} else {
			out.inserted++
		}
	}
	return out, tx.Commit()
}
func scanBar(rows *sql.Rows) (c.KlineBar, error) {
	var b c.KlineBar
	var o, h, l, cl string
	var vol sql.NullString
	if err := rows.Scan(&b.OpenTime, &o, &h, &l, &cl, &vol, &b.Source); err != nil {
		return b, err
	}
	fields := []*c.Decimal{&b.Open, &b.High, &b.Low, &b.Close}
	for i, s := range []string{o, h, l, cl} {
		d, err := parseDecimal(s)
		if err != nil {
			return b, fmt.Errorf("invalid cached bar: %w", err)
		}
		*fields[i] = dec(d)
	}
	if vol.Valid {
		d, err := parseDecimal(vol.String)
		if err != nil {
			return b, err
		}
		b.Volume = decPtr(d)
	}
	return b, nil
}
func (e *Engine) readBars(ctx context.Context, symbol string, i c.KlineInterval, where string, args []any, descending bool, limit int) ([]c.KlineBar, error) {
	order := "ASC"
	if descending {
		order = "DESC"
	}
	params := []any{symbol, i}
	params = append(params, args...)
	params = append(params, limit)
	rows, err := e.cache.QueryContext(ctx, "SELECT open_time,open,high,low,close,volume,source FROM kline_bars WHERE symbol=? AND interval=? "+where+" ORDER BY open_time "+order+" LIMIT ?", params...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []c.KlineBar{}
	for rows.Next() {
		b, err := scanBar(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if descending {
		for a, b := 0, len(out)-1; a < b; a, b = a+1, b-1 {
			out[a], out[b] = out[b], out[a]
		}
	}
	return out, rows.Err()
}
