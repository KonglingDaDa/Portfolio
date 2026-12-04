package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

var currencyText = regexp.MustCompile(`(?i)(?:⟦\$:[+-]?[0-9][0-9,]*(?:\.[0-9]+)?⟧|(?:US\$\s*|\$\s*|USD\s*)[+-]?[0-9][0-9,]*(?:\.[0-9]+)?|[+-]?[0-9][0-9,]*(?:\.[0-9]+)?\s*(?:USD\b|美元|美金))`)
var currencyNumber = regexp.MustCompile(`[+-]?[0-9][0-9,]*(?:\.[0-9]+)?`)
var rText = regexp.MustCompile(`(?i)[+-]?[0-9]+(?:\.[0-9]+)?\s*R\b`)
var freeNumber = regexp.MustCompile(`[+-]?[0-9]+(?:\.[0-9]+)?(?:\s*[Rr%％])?`)
var safeIntervalLiteral = regexp.MustCompile(`^(?:1m|3m|5m|15m|30m|45m|1h|2h|4h|1d|1w)$`)
var safeSymbolLiteral = regexp.MustCompile(`^[A-Z0-9._:/=-]{1,24}$`)

type taskPrivacyKey struct{}

// mu serializes privacy upgrades with the final database commit. Code holding
// it must never acquire a database connection or wait for the database writer.
type taskPrivacy struct {
	mu  sync.Mutex
	zen bool
}

// withTaskPrivacy creates one monotonically private task, or inherits its
// parent's state. It never stores state on the service or a global context.
func withTaskPrivacy(ctx context.Context) context.Context {
	if _, ok := ctx.Value(taskPrivacyKey{}).(*taskPrivacy); ok {
		return ctx
	}
	return context.WithValue(ctx, taskPrivacyKey{}, &taskPrivacy{})
}

// shareTaskPrivacy preserves a task's privacy while using a different lifetime
// (a stream subscriber or a staggered chapter of the same job).
func shareTaskPrivacy(ctx, owner context.Context) context.Context {
	if state, ok := owner.Value(taskPrivacyKey{}).(*taskPrivacy); ok {
		return context.WithValue(ctx, taskPrivacyKey{}, state)
	}
	return withTaskPrivacy(ctx)
}

func retainTaskZen(ctx context.Context, observed bool) bool {
	if state, ok := ctx.Value(taskPrivacyKey{}).(*taskPrivacy); ok {
		state.mu.Lock()
		defer state.mu.Unlock()
		state.zen = state.zen || observed
		return state.zen
	}
	return observed
}

// withTaskPrivacyCommit requires a task context and an already acquired
// database write transaction. write must Commit or Rollback before returning;
// it must not call retainTaskZen/zenMode. The lexical lock scope includes both
// the chosen privacy snapshot and the completed transaction.
func withTaskPrivacyCommit(ctx context.Context, observed bool, write func(bool) error) error {
	state := ctx.Value(taskPrivacyKey{}).(*taskPrivacy)
	state.mu.Lock()
	defer state.mu.Unlock()
	state.zen = state.zen || observed
	return write(state.zen)
}

func (s service) zenMode(ctx context.Context) (bool, error) {
	if retainTaskZen(ctx, false) {
		return true, nil
	}
	var raw string
	err := s.database.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='zen_mode'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return retainTaskZen(ctx, false), nil
	}
	if err != nil {
		return false, err
	}
	var enabled bool
	if err = json.Unmarshal([]byte(raw), &enabled); err != nil {
		return false, errors.New("invalid zen_mode setting")
	}
	return retainTaskZen(ctx, enabled), nil
}
func sensitiveField(key string) bool {
	key = strings.ToLower(key)
	for _, part := range []string{"pnl", "price", "qty", "quantity", "fee", "amount", "balance", "cash_value", "market_value", "cost_basis", "initial_risk", "multiplier", "tick_size", "measured_move_target", "net_worth", "avg_cost", "unit_cost", "prev_close", "net_deposits", "dividends", "tax_withheld"} {
		if strings.Contains(key, part) {
			return true
		}
	}
	return key == "max_daily_loss" || key == "max_single_loss" || key == "max_position_qty"
}

// RedactZenJSON is also available to injected context providers. The gateway
// repeats this check immediately before sending; a caller cannot bypass it.
func RedactZenJSON(raw []byte) ([]byte, error) {
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, err
	}
	return json.Marshal(redactValue(value, ""))
}
func redactValue(value any, key string) any {
	switch v := value.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, x := range v {
			if !sensitiveField(k) {
				if k == "threshold" && (key == "max_profit_drawback_pct" || key == "max_consecutive_losses" || key == "max_daily_trades") {
					out[k] = redactValue(x, "count")
				} else {
					out[k] = redactValue(x, k)
				}
			}
		}
		return out
	case []any:
		for i, x := range v {
			v[i] = redactValue(x, key)
		}
		return v
	case string:
		// Do not leak money embedded in arbitrary prose, tags or titles.
		if currencyText.MatchString(v) || strings.Contains(v, "$") {
			return "[隐私内容已移除]"
		}
		if (key == "close_outcome" && c.ValidCloseOutcome(c.CloseOutcome(v))) || safeScalarKey(key) || (key == "interval" && safeIntervalLiteral.MatchString(v)) || (key == "symbol" && safeSymbolLiteral.MatchString(v)) {
			return v
		}
		return freeNumber.ReplaceAllStringFunc(v, func(n string) string {
			u := strings.ToUpper(strings.TrimSpace(n))
			if strings.HasSuffix(u, "R") || strings.HasSuffix(u, "%") || strings.HasSuffix(u, "％") {
				return n
			}
			return "[数值已隐藏]"
		})
	case float64:
		if safeScalarKey(key) || strings.Contains(key, "pct") || strings.Contains(key, "rate") || strings.Contains(key, "minutes") || strings.HasSuffix(key, "_r") {
			return v
		}
		return nil
	default:
		return value
	}
}
func safeScalarKey(k string) bool {
	return k == "wins" || k == "losses" || k == "break_even" || strings.HasSuffix(k, "_ratio") || k == "profit_factor" || strings.HasPrefix(k, "has_") || k == "id" || strings.HasSuffix(k, "_id") || strings.HasSuffix(k, "_ids") || strings.HasSuffix(k, "_at") || k == "trading_day" || k == "date" || k == "revision" || k == "expected_revision" || strings.HasSuffix(k, "_r") || strings.Contains(k, "pct") || strings.Contains(k, "rate") || strings.Contains(k, "minutes") || k == "count" || strings.HasSuffix(k, "_count") || k == "segment_no" || k == "ref_aligned"
}

// zenMode records every observed true in the shared task state, including
// callers that use only the sanitized text and do not need the returned flag.
func (s service) privateInput(ctx context.Context, input string) (string, bool, error) {
	zen, err := s.zenMode(ctx)
	if err != nil || !zen {
		return input, zen, err
	}
	if json.Valid([]byte(input)) {
		raw, e := RedactZenJSON([]byte(input))
		return string(raw), true, e
	}
	return redactValue(input, "").(string), true, nil
}

func monetaryField(k string) bool {
	k = strings.ToLower(k)
	if strings.HasSuffix(k, "_r") {
		return false
	}
	for _, part := range []string{"pnl", "price", "fee", "amount", "balance", "net_worth", "market_value", "cost_basis", "initial_risk", "max_daily_loss", "max_single_loss"} {
		if strings.Contains(k, part) {
			return true
		}
	}
	return false
}

func addVerifiedVariants(set map[string]bool, d decimal.Decimal) {
	for _, candidate := range []decimal.Decimal{
		d, d.Abs(), d.Neg(),
		d.Round(2), d.Abs().Round(2), d.Neg().Round(2),
		d.Round(1), d.Abs().Round(1), d.Neg().Round(1),
	} {
		set[candidate.String()] = true
	}
}

// narrativeNumberError contains only schema paths and units, never model prose or values.
// Unwrap preserves the existing HTTP error contract.
type narrativeNumberError struct {
	Path string
	Unit string
}

func (e *narrativeNumberError) Error() string { return e.Unwrap().Error() }
func (e *narrativeNumberError) Unwrap() error {
	return upstream("模型引用了无法从账本核实的金额或 R 倍数，请重新生成")
}

func narrativePathKey(key string) string {
	if allowedTopDiagnosisKeys[key] || allowedTradeDraftKeys[key] {
		return key
	}
	switch key {
	case "title", "detail", "comment", "category", "action", "question", "text", "note":
		return key
	default:
		return "*"
	}
}

// verifyNarrativeNumbers checks currency and R claims against typed evidence.
// It never treats another model response or prose as numeric evidence.
func verifyNarrativeNumbers(raw []byte, evidence []byte, zen bool) ([]byte, error) {
	money, rs := map[string]bool{}, map[string]bool{
		// Dimensionless standard Price Action R-unit rule benchmarks (never monetary balances).
		"0": true, "0.5": true, "-0.5": true, "1": true, "-1": true,
		"1.5": true, "-1.5": true, "2": true, "-2": true, "2.5": true, "-2.5": true, "3": true, "-3": true,
	}
	var ev any
	if err := json.Unmarshal(evidence, &ev); err != nil {
		return nil, err
	}
	var collect func(any, string)
	collect = func(x any, k string) {
		switch v := x.(type) {
		case map[string]any:
			for key, a := range v {
				nextKey := key
				if k == "max_daily_loss" || k == "max_single_loss" {
					nextKey = k + "." + key
				}
				collect(a, nextKey)
			}
		case []any:
			for _, a := range v {
				collect(a, k)
			}
		case string:
			d, err := decimal.NewFromString(v)
			if err == nil {
				if monetaryField(k) {
					addVerifiedVariants(money, d)
				}
				if strings.HasSuffix(strings.ToLower(k), "_r") {
					addVerifiedVariants(rs, d)
				}
			}
		}
	}
	collect(ev, "")
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	isIdentifierKey := func(k string) bool {
		k = strings.ToLower(k)
		return k == "id" || k == "run_id" || k == "job_id" || strings.HasSuffix(k, "_id") || strings.HasSuffix(k, "_ids")
	}
	var walk func(any, string, string) (any, error)
	walk = func(x any, key, path string) (any, error) {
		switch v := x.(type) {
		case map[string]any:
			keys := make([]string, 0, len(v))
			for k := range v {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				n, e := walk(v[k], k, path+"."+narrativePathKey(k))
				if e != nil {
					return nil, e
				}
				v[k] = n
			}
		case []any:
			for i, a := range v {
				n, e := walk(a, key, fmt.Sprintf("%s[%d]", path, i))
				if e != nil {
					return nil, e
				}
				v[i] = n
			}
		case string:
			if isIdentifierKey(key) && !currencyText.MatchString(v) && !strings.Contains(v, "$") {
				return v, nil
			}
			invalidUnit := ""
			v = currencyText.ReplaceAllStringFunc(v, func(token string) string {
				if zen {
					return "[金额已隐藏]"
				}
				n := strings.ReplaceAll(currencyNumber.FindString(token), ",", "")
				d, e := decimal.NewFromString(strings.TrimSpace(n))
				if e != nil || !money[d.String()] {
					invalidUnit = "currency"
					return token
				}
				sign := ""
				if !d.IsNegative() {
					sign = "+"
				}
				return "⟦$:" + sign + d.StringFixed(2) + "⟧"
			})
			for _, loc := range rText.FindAllStringIndex(v, -1) {
				// Base32 trade IDs like tr_ABC47R contain ASCII letters/underscores immediately before digits+R.
				if loc[0] > 0 {
					prev := v[loc[0]-1]
					if (prev >= 'A' && prev <= 'Z') || (prev >= 'a' && prev <= 'z') || prev == '_' {
						continue
					}
				}
				token := v[loc[0]:loc[1]]
				n := strings.TrimSpace(strings.TrimRight(token, "Rr"))
				d, e := decimal.NewFromString(n)
				if e != nil || !rs[d.String()] {
					invalidUnit = "R"
				}
			}
			if invalidUnit != "" {
				return nil, &narrativeNumberError{Path: path, Unit: invalidUnit}
			}
			return v, nil
		}
		return x, nil
	}
	checked, err := walk(out, "", "$")
	if err != nil {
		return nil, err
	}
	return json.Marshal(checked)
}
