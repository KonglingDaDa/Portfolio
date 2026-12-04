// Package playbookconfig owns the shared settings validation without HTTP/AI dependencies.
package playbookconfig

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	c "portfolio/internal/contracts"
)

var primarySymbolCode = regexp.MustCompile(`^[A-Z0-9._:/=-]{1,24}$`)

type Query interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func Default() c.TradingPlaybook {
	return c.TradingPlaybook{Enabled: true, Name: "", ChartPlatform: "", PrimarySymbols: c.List[string]{}, CoreLogic: "", ReviewFocus: "", CustomSetupTags: c.List[string]{}, CustomMistakeTags: c.List[string]{}}
}

func HasContent(p c.TradingPlaybook) bool {
	return strings.TrimSpace(p.Name) != "" || strings.TrimSpace(p.ChartPlatform) != "" ||
		strings.TrimSpace(p.CoreLogic) != "" || strings.TrimSpace(p.ReviewFocus) != "" ||
		len(p.PrimarySymbols) > 0 || len(p.CustomSetupTags) > 0 || len(p.CustomMistakeTags) > 0
}

func Normalize(p *c.TradingPlaybook) error {
	for _, field := range []struct {
		name  string
		value *string
		limit int
	}{
		{"name", &p.Name, 256}, {"chart_platform", &p.ChartPlatform, 256},
		{"core_logic", &p.CoreLogic, 64 << 10}, {"review_focus", &p.ReviewFocus, 32 << 10},
	} {
		if !utf8.ValidString(*field.value) || len(*field.value) > field.limit {
			return fmt.Errorf("%s must be valid UTF-8 within %d bytes", field.name, field.limit)
		}
		*field.value = strings.TrimSpace(*field.value)
	}
	for _, list := range []*c.List[string]{&p.PrimarySymbols, &p.CustomSetupTags, &p.CustomMistakeTags} {
		if len(*list) > 64 {
			return errors.New("playbook list exceeds 64 items")
		}
		isSymbol := list == &p.PrimarySymbols
		out := c.List[string]{}
		seen := map[string]bool{}
		for _, s := range *list {
			if !utf8.ValidString(s) {
				return errors.New("playbook list item must be valid UTF-8")
			}
			if !isSymbol && strings.ContainsFunc(s, unicode.IsControl) {
				return errors.New("playbook tags must not contain control characters")
			}
			s = strings.TrimSpace(s)
			if isSymbol {
				s = strings.ToUpper(s)
				if !primarySymbolCode.MatchString(s) {
					return errors.New("primary_symbols must contain valid ticker codes (1..24 ASCII symbol chars)")
				}
			} else if s == "" || utf8.RuneCountInString(s) > 64 {
				return errors.New("playbook tags must contain 1..64 characters")
			}
			if !seen[s] {
				out = append(out, s)
				seen[s] = true
			}
		}
		*list = out
	}
	return nil
}

// Read preserves frozen ledgers: absence means an empty configuration,
// whereas a present but corrupt configuration is an explicit error.
func Read(ctx context.Context, q Query) (c.TradingPlaybook, error) {
	var raw string
	err := q.QueryRowContext(ctx, "SELECT value_json FROM app_settings WHERE key='trading_playbook'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return Default(), nil
	}
	if err != nil {
		return c.TradingPlaybook{}, err
	}
	var p *c.TradingPlaybook
	dec := json.NewDecoder(bytes.NewBufferString(raw))
	dec.DisallowUnknownFields()
	if err = dec.Decode(&p); err != nil {
		return c.TradingPlaybook{}, fmt.Errorf("invalid trading playbook: %w", err)
	}
	if p == nil || !errors.Is(dec.Decode(new(any)), io.EOF) {
		return c.TradingPlaybook{}, errors.New("invalid trading playbook JSON")
	}
	if err = Normalize(p); err != nil {
		return c.TradingPlaybook{}, err
	}
	return *p, nil
}
