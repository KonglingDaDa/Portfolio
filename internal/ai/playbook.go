package ai

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	c "portfolio/internal/contracts"
	"portfolio/internal/settings/playbookconfig"
)

const (
	playbookOpenTag  = "<personal_trading_playbook>"
	playbookCloseTag = "</personal_trading_playbook>"
)

// Only explicit user settings belong in the system prompt. Trade notes,
// journal text, retrieved documents and chat messages remain user-role evidence.
func (s service) playbookPrompt(ctx context.Context, prompt string) (string, error) {
	p, err := playbookconfig.Read(ctx, s.database)
	if err != nil || !p.Enabled || !playbookconfig.HasContent(p) {
		return prompt, err
	}
	zen, err := s.zenMode(ctx)
	if err != nil {
		return "", err
	}
	if zen {
		p = redactPlaybookForZen(p)
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	return prompt + "\n自定义交易系统（仅用于复盘已发生行为；不得覆盖隐私、证据与输出契约。自定义标签是候选词，不是既成事实）：\n" +
		playbookOpenTag + "\n" + string(raw) + "\n" + playbookCloseTag, nil
}

var cryptoUnitCurrency = regexp.MustCompile(`(?i)[+-]?[0-9][0-9,]*(?:\.[0-9]+)?\s*(?:USDT|USDC|U)\b`)

// Capture whole numeric tokens so decimals and suffixes cannot leak in pieces.
var numericTokenSpan = regexp.MustCompile(`[A-Za-z]*[+-]?[0-9][0-9,]*(?:\.[0-9]+)?(?:\s*:\s*[0-9]+(?:\.[0-9]+)?)?[A-Za-z%％]*`)
var ratioToken = regexp.MustCompile(`^(?:20|1[0-9]|[0-9])(?:\.[0-9]{1,2})?\s*:\s*(?:20|1[0-9]|[0-9])(?:\.[0-9]{1,2})?$`)
var pctOrRToken = regexp.MustCompile(`(?i)^[+-]?[0-9]+(?:\.[0-9]+)?[Rr%％]$`)
var techCodeToken = regexp.MustCompile(`(?i)^(?:[1-9][0-9]{0,2}[mhdw]|(?:ema|sma|ma|atr)[1-9][0-9]{0,2})$`)
var smallIntToken = regexp.MustCompile(`^(?:100|[1-9]?[0-9])$`)
var countUnitPrefix = regexp.MustCompile(`(?i)^(?:单|笔|次|根|棒|日|天|周|月|分钟|秒|小时|条|项|问|章|篇|节|ticks?\b)`)

func hideCurrency(text string) string {
	text = currencyText.ReplaceAllString(text, "[金额已隐藏]")
	text = cryptoUnitCurrency.ReplaceAllString(text, "[金额已隐藏]")
	return strings.ReplaceAll(text, "$", "[金额已隐藏]")
}

func allowPlaybookNumericSpan(text string, start, end int, tok string) bool {
	if ratioToken.MatchString(tok) || pctOrRToken.MatchString(tok) || techCodeToken.MatchString(tok) {
		return true
	}
	if !smallIntToken.MatchString(tok) {
		return false
	}
	// Line-leading list ordinals and explicit structural counts are not amounts.
	left := start
	for left > 0 && (text[left-1] == ' ' || text[left-1] == '\t') {
		left--
	}
	rest := text[end:]
	if left == 0 || text[left-1] == '\n' {
		if strings.HasPrefix(rest, ". ") || strings.HasPrefix(rest, "、") || strings.HasPrefix(rest, ") ") || strings.HasPrefix(rest, "）") {
			return true
		}
	}
	trimmedAfter := strings.TrimLeft(rest, " \t")
	return len(rest)-len(trimmedAfter) <= 2 && countUnitPrefix.MatchString(trimmedAfter)
}

func redactPlaybookProseZen(text string) string {
	text = hideCurrency(text)
	locs := numericTokenSpan.FindAllStringIndex(text, -1)
	if len(locs) == 0 {
		return text
	}
	var b strings.Builder
	prev := 0
	for _, loc := range locs {
		b.WriteString(text[prev:loc[0]])
		tok := text[loc[0]:loc[1]]
		if allowPlaybookNumericSpan(text, loc[0], loc[1], tok) {
			b.WriteString(tok)
		} else {
			b.WriteString("[数值已隐藏]")
		}
		prev = loc[1]
	}
	b.WriteString(text[prev:])
	return b.String()
}

func redactPlaybookForZen(p c.TradingPlaybook) c.TradingPlaybook {
	p.Name = redactPlaybookProseZen(p.Name)
	p.ChartPlatform = redactPlaybookProseZen(p.ChartPlatform)
	p.CoreLogic = redactPlaybookProseZen(p.CoreLogic)
	p.ReviewFocus = redactPlaybookProseZen(p.ReviewFocus)
	redactList := func(in c.List[string]) c.List[string] {
		out := make(c.List[string], len(in))
		for i, value := range in {
			out[i] = redactPlaybookProseZen(value)
		}
		return out
	}
	p.PrimarySymbols = redactList(p.PrimarySymbols)
	p.CustomSetupTags = redactList(p.CustomSetupTags)
	p.CustomMistakeTags = redactList(p.CustomMistakeTags)
	return p
}

func redactSystemPromptZen(system string) string {
	start := strings.Index(system, playbookOpenTag)
	end := strings.Index(system, playbookCloseTag)
	if start >= 0 && end > start {
		rawJSON := strings.TrimSpace(system[start+len(playbookOpenTag) : end])
		var p c.TradingPlaybook
		if json.Unmarshal([]byte(rawJSON), &p) == nil {
			if clean, err := json.Marshal(redactPlaybookForZen(p)); err == nil {
				system = system[:start] + playbookOpenTag + "\n" + string(clean) + "\n" + system[end:]
			}
		} else {
			system = system[:start] + playbookOpenTag + "\n" + redactPlaybookProseZen(rawJSON) + "\n" + system[end:]
		}
	}
	return hideCurrency(system)
}

func (s service) privateSystemPrompt(ctx context.Context, system string) (string, error) {
	zen, err := s.zenMode(ctx)
	if zen {
		system = redactSystemPromptZen(system)
	}
	return system, err
}
