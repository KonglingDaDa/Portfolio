package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	c "portfolio/internal/contracts"
)

const gatewayTimeout = 300 * time.Second
const streamIdleTimeout = 60 * time.Second

var upstreamSlots = make(chan struct{}, 12)

const replyLimit = 1 << 20

var gatewayClient = &http.Client{
	Timeout: 0,
	// A redirected request must never carry a saved credential to another URL.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		MaxIdleConns:          16, IdleConnTimeout: 60 * time.Second,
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
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		status, code, message := safeJobError(err)
		c.WriteError(w, status, code, message)
		return
	}
	var invalid *configInputError
	if errors.As(err, &invalid) {
		badRequest(w, invalid.message)
		return
	}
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
	Role     string `json:"role"`
	Content  string `json:"content"`
	ImageURL string `json:"-"`
}

func (m chatMessage) MarshalJSON() ([]byte, error) {
	var content any = m.Content
	if m.ImageURL != "" {
		content = []any{map[string]any{"type": "text", "text": m.Content}, map[string]any{"type": "image_url", "image_url": map[string]string{"url": m.ImageURL}}}
	}
	return json.Marshal(struct {
		Role    string `json:"role"`
		Content any    `json:"content"`
	}{m.Role, content})
}

type chatRequest struct {
	Stream              bool              `json:"stream,omitempty"`
	ReasoningEffort     string            `json:"reasoning_effort,omitempty"`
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
	return s.completeMessages(ctx, p, []chatMessage{{Role: "system", Content: system}, {Role: "user", Content: input}}, structured, defaultMaxTokens)
}

type freeTextCompletionKey struct{}

func (s service) completeMessages(ctx context.Context, p provider, messages []chatMessage, structured bool, defaultMaxTokens int) (result string, resultErr error) {
	ctx = context.WithValue(withTaskPrivacy(ctx), freeTextCompletionKey{}, !structured)
	started := time.Now()
	defer func() {
		if resultErr != nil {
			status, code, _ := safeJobError(resultErr)
			slog.Warn("AI completion failed", "model", p.Model, "latency_ms", time.Since(started).Milliseconds(), "status", status, "error_code", code)
		}
	}()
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
	maxTokens := p.MaxTokens
	if maxTokens == 0 {
		maxTokens = 8192
	}
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("PORTFOLIO_AI_MAX_TOKENS"))); err == nil && n >= 512 && n <= 131072 {
		maxTokens = n
	}
	if defaultMaxTokens == 512 {
		maxTokens = 512
	}
	body := chatRequest{Stream: true, Model: p.Model, Messages: append([]chatMessage(nil), messages...), MaxTokens: maxTokens}
	model := strings.ToLower(p.Model)
	effort := p.ReasoningEffort
	if effort == "" {
		effort = "low"
	}
	if strings.HasPrefix(model, "deepseek-") {
		body.ReasoningEffort = effort
	}
	for _, prefix := range []string{"o1", "o3", "o4", "gpt-5"} {
		if strings.HasPrefix(model, prefix) {
			body.MaxCompletionTokens, body.MaxTokens = maxTokens, 0
			if effort == "low" || effort == "high" {
				body.ReasoningEffort = effort
			}
			break
		}
	}
	if structured {
		body.ResponseFormat = map[string]string{"type": "json_object"}
	}
	for attempt := 0; attempt < 2; attempt++ {
		for i := range body.Messages {
			m := &body.Messages[i]
			var safe string
			var privacyErr error
			if m.Role == "system" {
				safe, privacyErr = s.privateSystemPrompt(ctx, m.Content)
			} else {
				safe, _, privacyErr = s.privateInput(ctx, m.Content)
			}
			if privacyErr != nil {
				return "", privacyErr
			}
			m.Content = safe
			if m.ImageURL != "" {
				zen, err := s.zenMode(ctx)
				if err != nil {
					return "", err
				}
				if zen {
					return "", &configInputError{visionPrivacyMessage}
				}
			}
		}
		// A later message may observe a privacy upgrade after earlier messages
		// were prepared. Apply that latched snapshot to the entire request.
		zen, err := s.zenMode(ctx)
		if err != nil {
			return "", err
		}
		if zen {
			for i := range body.Messages {
				m := &body.Messages[i]
				if m.ImageURL != "" {
					return "", &configInputError{visionPrivacyMessage}
				}
				if m.Role == "system" {
					m.Content = redactSystemPromptZen(m.Content)
				} else {
					m.Content, _, err = s.privateInput(ctx, m.Content)
					if err != nil {
						return "", err
					}
				}
			}
		}
		encoded, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base.JoinPath("chat/completions").String(), bytes.NewReader(encoded))
		if err != nil {
			return "", unavailable("Invalid AI endpoint URL")
		}
		req.Header.Set("Accept", "text/event-stream, application/json")
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		res, err := s.client.Do(req)
		if err != nil {
			return "", gatewayTransportError(err)
		}
		res.Body = &idleReadCloser{body: res.Body, timeout: streamIdleTimeout}
		if res.StatusCode == http.StatusBadRequest && attempt == 0 {
			data, readErr := io.ReadAll(io.LimitReader(res.Body, 8193))
			res.Body.Close()
			lower := strings.ToLower(string(data))
			if readErr != nil {
				return "", gatewayTransportError(readErr)
			}
			if len(data) <= 8192 {
				retry := false
				if body.ResponseFormat != nil && (strings.Contains(lower, "json_object") || strings.Contains(lower, "response_format")) {
					body.ResponseFormat = nil
					retry = true
				}
				if body.ReasoningEffort != "" && strings.Contains(lower, "reasoning_effort") {
					body.ReasoningEffort = ""
					retry = true
				}
				if body.Stream && strings.Contains(lower, "stream") {
					body.Stream = false
					retry = true
				}
				if retry {
					continue
				}
			}
			return "", upstream("AI provider returned HTTP 400")
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			res.Body.Close()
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
		var content string
		if strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "text/event-stream") {
			content, err = readStreamCompletion(ctx, res.Body)
		} else {
			content, err = readCompletion(ctx, res.Body)
		}
		res.Body.Close()
		if err != nil && attempt == 0 && defaultMaxTokens == 0 {
			if strings.Contains(err.Error(), "思考链耗尽") {
				if body.MaxTokens > 0 && body.MaxTokens < 32768 {
					body.MaxTokens = 32768
					observeStream(ctx, c.AIStreamKindTool, "思考链较深，自动扩容输出配额至 32768 Token 重试…\n")
					continue
				}
				if body.MaxCompletionTokens > 0 && body.MaxCompletionTokens < 32768 {
					body.MaxCompletionTokens = 32768
					observeStream(ctx, c.AIStreamKindTool, "思考链较深，自动扩容输出配额至 32768 Token 重试…\n")
					continue
				}
			}
			if strings.Contains(err.Error(), "模型未返回正文") {
				body.ResponseFormat = nil
				observeStream(ctx, c.AIStreamKindTool, "推理采样结束未吐正文，自动切换兼容解码重试…\n")
				continue
			}
		}
		return content, err
	}
	return "", upstream("AI 请求失败")
}

func gatewayTransportError(err error) error {
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		return &gatewayError{http.StatusGatewayTimeout, c.CodeTimeout, "AI request timed out"}
	}
	return upstream("Could not reach the configured AI endpoint")
}

func readCompletion(ctx context.Context, body io.Reader) (string, error) {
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
	observeStream(ctx, c.AIStreamKindThinking, choice.Message.ReasoningContent)
	observeStream(ctx, c.AIStreamKindContent, choice.Message.Content)
	return completionContent(ctx, choice.Message.Content, choice.Message.ReasoningContent, choice.Message.Refusal, choice.FinishReason)
}

func completionContent(ctx context.Context, content, reasoning, refusal, finish string) (string, error) {
	if finish == "length" {
		if reasoning != "" {
			return "", upstream("模型思考链耗尽输出配额，请在设置中调大最大输出 Token")
		}
		return "", upstream("模型输出被截断，请在设置中调大最大输出 Token")
	}
	if finish == "content_filter" || refusal != "" {
		return "", upstream("模型拒绝或过滤了本次请求")
	}
	if finish != "" && finish != "stop" {
		return "", upstream("模型未返回完整正文，结束原因无效")
	}
	content = strings.TrimSpace(content)
	if content == "" {
		return "", upstream("模型未返回正文；思考内容不会作为诊断结果")
	}
	freeText, _ := ctx.Value(freeTextCompletionKey{}).(bool)
	if !freeText && strings.HasPrefix(content, "```") {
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
	reportedModel := p.Model
	if err == nil {
		switch target {
		case "MAIN":
			p, err = s.resolve(r.Context())
			reportedModel = p.Model
			if err == nil {
				_, err = s.complete(r.Context(), p, "This is a connection test. Reply with the single word OK.", "Connection test", false, 512)
			}
		case "JEV":
			reportedModel = p.Jev.Model
			_, err = s.evaluateJev(r.Context(), p.Jev, map[string]any{"connection_test": true}, map[string]JevQuestion{"ok": {Type: "noul", Instructions: "Is connection_test true?"}})
		case "EMBEDDING":
			reportedModel = p.Embedding.Model
			_, err = s.embed(r.Context(), p.Embedding, []string{"connection test"})
		case "SEARCH":
			reportedModel = p.Search.Provider
			_, err = s.search(r.Context(), p.Search, "Federal Reserve", time.Now().Format(time.DateOnly), p)
		default:
			badRequest(w, "Target 必须为 MAIN / JEV / EMBEDDING / SEARCH")
			return
		}
	}
	if err != nil {
		aiError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, c.AIConnectionResult{Reachable: true, Model: reportedModel, LatencyMS: time.Since(start).Milliseconds(), Detail: "连接成功"})
}
