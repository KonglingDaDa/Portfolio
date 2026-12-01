package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

const gatewayTimeout = 120 * time.Second

var upstreamSlots = make(chan struct{}, 4)

const replyLimit = 1 << 20

var gatewayClient = &http.Client{
	Timeout: gatewayTimeout,
	// A redirected request must never carry a saved credential to another URL.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{
		DialContext:         (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:   true,
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConns:        16, IdleConnTimeout: 60 * time.Second,
	},
}

type gatewayError struct {
	status  int
	code    c.ErrorCode
	message string
}

func (e *gatewayError) Error() string { return e.message }

func unavailable(message string) error {
	return &gatewayError{http.StatusServiceUnavailable, c.CodeAIUnconfigured, message}
}
func upstream(message string) error {
	return &gatewayError{http.StatusBadGateway, c.CodeUpstream, message}
}
func aiError(w http.ResponseWriter, r *http.Request, err error) {
	var failure *gatewayError
	if errors.As(err, &failure) {
		c.WriteError(w, failure.status, failure.code, failure.message)
		return
	}
	c.InternalError(w, r, err)
}

func decodeStrict(body []byte, out any) error {
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return err
	}
	if !errors.Is(dec.Decode(new(any)), io.EOF) {
		return errors.New("expected exactly one JSON value")
	}
	return nil
}

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}
type chatRequest struct {
	Model               string            `json:"model"`
	Messages            []chatMessage     `json:"messages"`
	ResponseFormat      map[string]string `json:"response_format,omitempty"`
	MaxTokens           int               `json:"max_tokens,omitempty"`
	MaxCompletionTokens int               `json:"max_completion_tokens,omitempty"`
}

func (s service) resolve(ctx context.Context) (provider, error) {
	p, err := loadProvider(ctx, s.database)
	if err != nil {
		return p, err
	}
	if _, urlErr := validateProviderURL(p.BaseURL); p.Model == "" || urlErr != nil {
		return p, unavailable("Configure an AI base URL and model in Settings first")
	}
	return p, nil
}

func (s service) complete(ctx context.Context, p provider, system, input string, structured bool, defaultMaxTokens int) (string, error) {
	base, err := validateProviderURL(p.BaseURL)
	if err != nil {
		return "", unavailable(err.Error())
	}
	key, err := p.apiKey(s.stateDir)
	if err != nil || (key != "" && !validAPIKey(key)) {
		return "", unavailable("The saved AI credential is unavailable; re-enter or clear it in Settings")
	}
	ctx, cancel := context.WithTimeout(ctx, gatewayTimeout)
	defer cancel()
	select {
	case upstreamSlots <- struct{}{}:
		defer func() { <-upstreamSlots }()
	case <-ctx.Done():
		return "", gatewayTransportError(ctx.Err())
	}
	input, _, err = s.privateInput(ctx, input)
	if err != nil {
		return "", err
	}
	system, _, err = s.privateInput(ctx, system)
	if err != nil {
		return "", err
	}
	maxTokens := p.MaxTokens
	if maxTokens == 0 {
		maxTokens = 8192
	}
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("PORTFOLIO_AI_MAX_TOKENS"))); err == nil && n >= 512 && n <= 32768 {
		maxTokens = n
	}
	if defaultMaxTokens == 512 {
		maxTokens = 512
	}
	body := chatRequest{Model: p.Model, Messages: []chatMessage{{"system", system}, {"user", input}}, MaxTokens: maxTokens}
	model := strings.ToLower(p.Model)
	for _, prefix := range []string{"o1", "o3", "o4", "gpt-5"} {
		if strings.HasPrefix(model, prefix) {
			body.MaxCompletionTokens, body.MaxTokens = maxTokens, 0
			break
		}
	}
	if structured {
		body.ResponseFormat = map[string]string{"type": "json_object"}
	}
	for attempt := 0; attempt < 2; attempt++ {
		for i := range body.Messages {
			safe, _, privacyErr := s.privateInput(ctx, body.Messages[i].Content)
			if privacyErr != nil {
				return "", privacyErr
			}
			body.Messages[i].Content = safe
		}
		encoded, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base.JoinPath("chat/completions").String(), bytes.NewReader(encoded))
		if err != nil {
			return "", unavailable("Invalid AI endpoint URL")
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		res, err := s.client.Do(req)
		if err != nil {
			return "", gatewayTransportError(err)
		}
		if res.StatusCode == http.StatusBadRequest && body.ResponseFormat != nil && attempt == 0 {
			data, readErr := io.ReadAll(io.LimitReader(res.Body, 8193))
			res.Body.Close()
			lower := strings.ToLower(string(data))
			if readErr == nil && len(data) <= 8192 && (strings.Contains(lower, "json_object") || strings.Contains(lower, "response_format")) && (strings.Contains(lower, "support") || strings.Contains(lower, "invalid") || strings.Contains(lower, "unknown")) {
				body.ResponseFormat = nil
				continue
			}
			return "", upstream("AI provider returned HTTP 400")
		}
		defer res.Body.Close()
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			// Provider bodies and transport URLs can include secrets or ledger content.
			switch res.StatusCode {
			case http.StatusUnauthorized, http.StatusForbidden:
				return "", upstream("AI provider rejected authentication; check the API key and model access")
			case http.StatusNotFound:
				return "", upstream("AI endpoint or model was not found; check the base URL and model name")
			case http.StatusTooManyRequests:
				return "", upstream("AI provider rate limit exceeded; try again later")
			default:
				return "", upstream(fmt.Sprintf("AI provider returned HTTP %d", res.StatusCode))
			}
		}
		return readCompletion(res.Body)
	}
	return "", upstream("AI 请求失败")
}

func gatewayTransportError(err error) error {
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		return &gatewayError{http.StatusGatewayTimeout, c.CodeTimeout, "AI request timed out"}
	}
	return upstream("Could not reach the configured AI endpoint")
}

func readCompletion(body io.Reader) (string, error) {
	payload, err := io.ReadAll(io.LimitReader(body, replyLimit+1))
	if err != nil {
		return "", gatewayTransportError(err)
	}
	var envelope struct {
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content          string `json:"content"`
				Refusal          string `json:"refusal"`
				ReasoningContent string `json:"reasoning_content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if len(payload) > replyLimit || json.Unmarshal(payload, &envelope) != nil || len(envelope.Choices) != 1 {
		return "", upstream("AI provider returned an invalid completion response")
	}
	choice := envelope.Choices[0]
	if choice.FinishReason == "length" {
		if choice.Message.ReasoningContent != "" {
			return "", upstream("模型思考链耗尽输出配额，请在设置中调大最大输出 Token")
		}
		return "", upstream("模型输出被截断，请在设置中调大最大输出 Token")
	}
	if choice.FinishReason == "content_filter" || choice.Message.Refusal != "" {
		return "", upstream("模型拒绝或过滤了本次请求")
	}
	if choice.FinishReason != "" && choice.FinishReason != "stop" {
		return "", upstream("模型未返回完整正文，结束原因：" + choice.FinishReason)
	}
	content := strings.TrimSpace(choice.Message.Content)
	if content == "" {
		return "", upstream("模型未返回正文；思考内容不会作为诊断结果")
	}
	if strings.HasPrefix(content, "```") {
		first := strings.IndexByte(content, '\n')
		if first < 0 || !strings.HasSuffix(content, "```") {
			return "", upstream("模型返回了未闭合代码围栏")
		}
		lang := strings.TrimSpace(content[3:first])
		if lang != "" && !strings.EqualFold(lang, "json") {
			return "", upstream("模型返回了非 JSON 代码围栏")
		}
		content = strings.TrimSpace(content[first+1 : len(content)-3])
		if !json.Valid([]byte(content)) {
			return "", upstream("模型 JSON 不完整")
		}
	}
	return content, nil
}

func (s service) testConfig(w http.ResponseWriter, r *http.Request) {
	var in c.AIConnectionTestInput
	data, err := io.ReadAll(io.LimitReader(r.Body, 4097))
	if err != nil || len(data) > 4096 || (len(bytes.TrimSpace(data)) > 0 && decodeStrict(data, &in) != nil) {
		badRequest(w, "测试请求无效")
		return
	}
	target := "MAIN"
	if in.Target != nil {
		target = *in.Target
	}
	start := time.Now()
	p, err := loadProvider(r.Context(), s.database)
	if err == nil {
		switch target {
		case "MAIN":
			p, err = s.resolve(r.Context())
			if err == nil {
				_, err = s.complete(r.Context(), p, "This is a connection test. Reply with the single word OK.", "Connection test", false, 512)
			}
		case "JEV":
			p.Model = p.Jev.Model
			_, err = s.evaluateJev(r.Context(), p.Jev, map[string]any{"connection_test": true}, map[string]JevQuestion{"ok": {Type: "noul", Instructions: "Is connection_test true?"}})
		case "EMBEDDING":
			p.Model = p.Embedding.Model
			_, err = s.embed(r.Context(), p.Embedding, []string{"connection test"})
		case "SEARCH":
			p.Model = p.Search.Provider
			_, err = s.search(r.Context(), p.Search, "Federal Reserve", time.Now().Format(time.DateOnly))
		default:
			badRequest(w, "Target 必须为 MAIN / JEV / EMBEDDING / SEARCH")
			return
		}
	}
	if err != nil {
		aiError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, c.AIConnectionResult{Reachable: true, Model: p.Model, LatencyMS: time.Since(start).Milliseconds(), Detail: "连接成功"})
}
