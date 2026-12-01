// Package memory provides local, workbook-scoped journal retrieval.
package memory

import (
	"strings"
	"unicode"
)

// TokenizeSearch emits Han unigrams and adjacent bigrams, and lower-case
// letter/number words. The same tokenizer is used at ingestion and query time.
func TokenizeSearch(text string) string {
	var tokens []string
	var han, word []rune
	flushHan := func() {
		for i, r := range han {
			tokens = append(tokens, string(r))
			if i+1 < len(han) {
				tokens = append(tokens, string(han[i:i+2]))
			}
		}
		han = nil
	}
	flushWord := func() {
		if len(word) > 0 {
			tokens = append(tokens, string(word))
			word = nil
		}
	}
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Han, r):
			flushWord()
			han = append(han, r)
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			flushHan()
			word = append(word, unicode.ToLower(r))
		default:
			flushHan()
			flushWord()
		}
	}
	flushHan()
	flushWord()
	return strings.Join(tokens, " ")
}

func matchExpression(text string) string {
	seen := map[string]bool{}
	var terms []string
	for _, t := range strings.Fields(TokenizeSearch(text)) {
		if !seen[t] {
			terms = append(terms, `"`+t+`"`)
			seen[t] = true
		}
		if len(terms) >= 128 {
			break
		}
	}
	return strings.Join(terms, " OR ")
}
