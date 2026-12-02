package ai

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"
)

type JevQuestion struct {
	Type         string `json:"type"`
	Instructions any    `json:"instructions"`
	Criteria     any    `json:"criteria,omitempty"`
}
type JevAnswer struct {
	Choice        string             `json:"choice,omitempty"`
	Noul          *float64           `json:"noul,omitempty"`
	Score         *float64           `json:"score,omitempty"`
	Confidence    *float64           `json:"confidence,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
}
type JevResult struct {
	Answers map[string]JevAnswer `json:"answers"`
}

// EvaluateJev is shared by optional memory ranking integrations. Disabled is a
// distinct outcome, not an upstream error. No client may read a key directly.
func EvaluateJev(ctx context.Context, database *sql.DB, stateDir string, state any, questions map[string]JevQuestion) (JevResult, bool, string) {
	return newService(database, stateDir).jev(ctx, state, questions)
}
func (s service) jev(ctx context.Context, state any, questions map[string]JevQuestion) (JevResult, bool, string) {
	p, err := loadProvider(ctx, s.database)
	if err != nil {
		return JevResult{}, false, "无法读取 Jev 配置"
	}
	if !p.Jev.Enabled {
		return JevResult{}, false, ""
	}
	result, err := s.evaluateJev(ctx, p.Jev, state, questions)
	if err != nil {
		return JevResult{}, false, "Jev 评估失败，已采用本地规则：" + err.Error()
	}
	return result, true, ""
}
func (s service) evaluateJev(ctx context.Context, e endpointConfig, state any, questions map[string]JevQuestion) (out JevResult, err error) {
	ctx = withTaskPrivacy(ctx)
	if len(questions) == 0 || len(questions) > 128 {
		return out, errors.New("Jev question count must be 1..128")
	}
	for _, q := range questions {
		if q.Type != "choice" && q.Type != "noul" && q.Type != "score" {
			return out, errors.New("unsupported Jev question")
		}
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return out, err
	}
	safe, _, err := s.privateInput(ctx, string(raw))
	if err != nil {
		return out, err
	}
	payload := map[string]any{"model": e.Model, "state": json.RawMessage(safe), "questions": questions}
	raw, err = s.endpointPOST(ctx, e.provider("JEV"), "systemone", payload, true)
	if err != nil {
		return out, err
	}
	if json.Unmarshal(raw, &out) != nil || len(out.Answers) != len(questions) {
		return out, upstream("Jev 返回缺少答案")
	}
	for id, q := range questions {
		a, ok := out.Answers[id]
		if !ok {
			return out, upstream("Jev 答案 ID 不匹配")
		}
		finite := func(x *float64) bool { return x != nil && !math.IsNaN(*x) && !math.IsInf(*x, 0) }
		switch q.Type {
		case "noul":
			if !finite(a.Noul) || *a.Noul < 0 || *a.Noul > 1 {
				return out, upstream("Jev 概率无效")
			}
		case "score":
			if !finite(a.Score) {
				return out, upstream("Jev 分值无效")
			}
		case "choice":
			if a.Choice == "" {
				return out, upstream("Jev 选择无效")
			}
			b, _ := json.Marshal(q.Criteria)
			var choices map[string]any
			if json.Unmarshal(b, &choices) != nil {
				return out, upstream("Jev 选项无效")
			}
			if _, ok := choices[a.Choice]; !ok {
				return out, upstream("Jev 返回未知选项")
			}
		}
	}
	return out, nil
}
func apiEndpoint(base, path string) string {
	base = strings.TrimRight(base, "/")
	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	return base + "/" + path
}
func (s service) endpointPOST(ctx context.Context, p provider, path string, payload any, retry429 bool) ([]byte, error) {
	ctx = withTaskPrivacy(ctx)
	if _, err := validateProviderURL(p.BaseURL); err != nil {
		return nil, unavailable("请配置有效的服务 URL")
	}
	key, err := p.apiKey(s.stateDir)
	if err != nil {
		return nil, unavailable("服务密钥不可用，请重新保存")
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, gatewayTimeout)
	defer cancel()
	select {
	case upstreamSlots <- struct{}{}:
		defer func() { <-upstreamSlots }()
	case <-ctx.Done():
		return nil, gatewayTransportError(ctx.Err())
	}
	for attempt := 0; attempt < 3; attempt++ {
		var fields map[string]json.RawMessage
		if err = json.Unmarshal(encoded, &fields); err != nil {
			return nil, err
		}
		for _, field := range []string{"state", "input"} {
			if value, ok := fields[field]; ok {
				safe, _, privacyErr := s.privateInput(ctx, string(value))
				if privacyErr != nil {
					return nil, privacyErr
				}
				fields[field] = json.RawMessage(safe)
			}
		}
		encoded, err = json.Marshal(fields)
		if err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", apiEndpoint(p.BaseURL, path), bytes.NewReader(encoded))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		res, err := s.client.Do(req)
		if err != nil {
			return nil, gatewayTransportError(err)
		}
		raw, err := io.ReadAll(io.LimitReader(res.Body, replyLimit+1))
		res.Body.Close()
		if err != nil {
			return nil, gatewayTransportError(err)
		}
		if res.StatusCode == 429 && retry429 && attempt < 2 {
			timer := time.NewTimer(time.Duration(200*(1<<attempt)) * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, gatewayTransportError(ctx.Err())
			case <-timer.C:
			}
			continue
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return nil, upstream(fmt.Sprintf("%s 服务返回 HTTP %d", p.keyPurpose(), res.StatusCode))
		}
		if len(raw) > replyLimit {
			return nil, upstream("服务响应超出大小限制")
		}
		return raw, nil
	}
	return nil, upstream("服务请求失败")
}
