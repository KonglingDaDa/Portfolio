package ai

import (
	"strings"
	"time"
	"unicode/utf8"
)

// deepSeekQueries never truncates an operator or silently discards a domain.
// The provider's 128-character limit counts Unicode code points, not bytes.
func deepSeekQueries(query string, cutoff time.Time, domains []string) ([]string, error) {
	words := []rune(strings.TrimSpace(query))
	if len(words) == 0 {
		return nil, &configInputError{"搜索词不能为空"}
	}
	if len(words) > 48 {
		words = words[:48]
	}
	base := string(words) + " before:" + cutoff.UTC().Add(24*time.Hour).Format(time.DateOnly)
	if len(domains) == 0 {
		return []string{base}, nil
	}
	out := []string{}
	current := base
	for _, domain := range domains {
		if !validDomain(domain) {
			return nil, &configInputError{"白名单必须为域名"}
		}
		clause := " site:" + domain
		if current != base {
			clause = " OR site:" + domain
		}
		if utf8.RuneCountInString(current+clause) > 128 {
			if current != base {
				out = append(out, current)
			}
			current = base
			clause = " site:" + domain
			if utf8.RuneCountInString(current+clause) > 128 {
				return nil, &configInputError{"DeepSeek 搜索域名过长，无法放入 128 字符查询"}
			}
		}
		current += clause
	}
	if current != base {
		out = append(out, current)
	}
	if len(out) > 4 {
		return nil, &configInputError{"DeepSeek 搜索白名单超过 4 批查询容量，请缩减域名"}
	}
	return out, nil
}
