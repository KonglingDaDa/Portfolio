package paagent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"

	c "portfolio/internal/contracts"
)

var klineRef = regexp.MustCompile(`\bK(\d+)\b`)

// shiftKlineRefs translates all textual refs and numeric trace endpoints, without touching prices.
func shiftKlineRefs(raw []byte, n int) ([]byte, error) {
	var tree any
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if err := d.Decode(&tree); err != nil {
		return nil, err
	}
	var walk func(any, string) (any, error)
	walk = func(v any, key string) (any, error) {
		switch x := v.(type) {
		case string:
			var shiftErr error
			s := klineRef.ReplaceAllStringFunc(x, func(s string) string {
				v, err := strconv.Atoi(s[1:])
				if err != nil || v > int(^uint(0)>>1)-n {
					shiftErr = fmt.Errorf("invalid K reference %q", s)
					return s
				}
				return kref(v + n)
			})
			return s, shiftErr
		case json.Number:
			if key == "bar_from" || key == "bar_to" {
				v, err := strconv.Atoi(string(x))
				if err != nil || v > int(^uint(0)>>1)-n {
					return nil, fmt.Errorf("invalid bar endpoint")
				}
				return v + n, nil
			}
		case []any:
			for i := range x {
				next, err := walk(x[i], "")
				if err != nil {
					return nil, err
				}
				x[i] = next
			}
		case map[string]any:
			for k, v := range x {
				next, err := walk(v, k)
				if err != nil {
					return nil, err
				}
				x[k] = next
			}
		}
		return v, nil
	}
	out, err := walk(tree, "")
	if err != nil {
		return nil, err
	}
	return json.Marshal(out)
}
func incrementalBase(current c.AgentRunDetail, base *c.AgentRunDetail) (int, int64) {
	if base == nil || base.State != c.AgentRunStateDone || base.Symbol != current.Symbol || base.Interval != current.Interval || len(base.Bars) == 0 {
		return 0, 0
	}
	anchor := base.Bars[len(base.Bars)-1].OpenTime
	found, n := false, 0
	for _, b := range current.Bars {
		if b.OpenTime == anchor {
			found = true
		}
		if b.OpenTime > anchor {
			n++
		}
	}
	if !found || n < 1 || n > 10 {
		return 0, anchor
	}
	return n, anchor
}
func deltaFor(base *c.AgentRunDetail, n int) *c.AgentIncrementalDelta {
	if base == nil || n == 0 {
		return nil
	}
	d := &c.AgentIncrementalDelta{AnchorOpenTime: base.Bars[len(base.Bars)-1].OpenTime, NewClosedBars: n, ChangedFields: c.List[string]{}, Summary: fmt.Sprintf("新增 %d 根已收盘 K 线，已重新核验完整窗口", n)}
	for i := 1; i <= n; i++ {
		d.NewBarRefs = append(d.NewBarRefs, kref(i))
	}
	return d
}
