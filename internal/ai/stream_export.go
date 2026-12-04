package ai

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	c "portfolio/internal/contracts"
)

// StreamMessage represents a single chat turn for chart-agent completions.
type StreamMessage struct {
	Role    string
	Content string
}

// StreamResult captures the final content and accumulated reasoning stream.
type StreamResult struct {
	Content   string
	Reasoning string
	Model     string
}

// IsZenMode reads the current zen_mode setting from the ledger.
func IsZenMode(ctx context.Context, database *sql.DB) (bool, error) {
	return (service{database: database}).zenMode(ctx)
}

// ScrubCurrency masks explicit monetary currency tokens ($ / USD / 美元 / ⟦$:...⟧) while preserving chart price levels and R ratios.
func ScrubCurrency(text string) string {
	return currencyText.ReplaceAllString(text, "[金额已隐藏]")
}

// WriteAIError maps gateway/configuration/cancellation errors to the canonical HTTP JSON error contract.
func WriteAIError(w http.ResponseWriter, r *http.Request, err error) {
	aiError(w, r, err)
}

// StreamChartCompletion streams a multi-message chart completion using the saved encrypted AI provider configuration,
// SSRF validation, concurrency slot limits, and reasoning/content delta observer callbacks, without mangling chart OHLC numbers.
func StreamChartCompletion(
	ctx context.Context,
	database *sql.DB,
	stateDir string,
	messages []StreamMessage,
	structured bool,
	onDelta func(kind c.AIStreamKind, delta string),
) (StreamResult, error) {
	s := service{database: database, stateDir: stateDir, client: gatewayClient}
	p, err := s.resolve(ctx)
	if err != nil {
		return StreamResult{}, err
	}
	base, err := validateProviderURL(p.BaseURL)
	if err != nil {
		return StreamResult{}, unavailable(err.Error())
	}
	key, err := p.apiKey(stateDir)
	if err != nil || (key != "" && !validAPIKey(key)) {
		return StreamResult{}, unavailable("The saved AI credential is unavailable; re-enter or clear it in Settings")
	}
	var reasoningBuf strings.Builder
	ctx = context.WithValue(ctx, freeTextCompletionKey{}, !structured)
	ctx = withStreamObserver(ctx, func(kind c.AIStreamKind, delta string) {
		if kind == c.AIStreamKindThinking {
			reasoningBuf.WriteString(delta)
		}
		if onDelta != nil && delta != "" {
			onDelta(kind, delta)
		}
	})
	ctx, cancel := context.WithTimeout(ctx, gatewayTimeout)
	defer cancel()
	select {
	case upstreamSlots <- struct{}{}:
		defer func() { <-upstreamSlots }()
	case <-ctx.Done():
		return StreamResult{}, gatewayTransportError(ctx.Err())
	}
	maxTokens := p.MaxTokens
	if maxTokens == 0 {
		maxTokens = 8192
	}
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("PORTFOLIO_AI_MAX_TOKENS"))); err == nil && n >= 512 && n <= 131072 {
		maxTokens = n
	}
	wireMsgs := make([]chatMessage, len(messages))
	for i, m := range messages {
		wireMsgs[i] = chatMessage{Role: m.Role, Content: ScrubCurrency(m.Content)}
	}
	body := chatRequest{Stream: true, Model: p.Model, Messages: wireMsgs, MaxTokens: maxTokens}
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
		reasoningBuf.Reset()
		encoded, err := json.Marshal(body)
		if err != nil {
			return StreamResult{}, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base.JoinPath("chat/completions").String(), bytes.NewReader(encoded))
		if err != nil {
			return StreamResult{}, unavailable("Invalid AI endpoint URL")
		}
		req.Header.Set("Accept", "text/event-stream, application/json")
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		res, err := gatewayClient.Do(req)
		if err != nil {
			return StreamResult{}, gatewayTransportError(err)
		}
		res.Body = &idleReadCloser{body: res.Body, timeout: streamIdleTimeout}
		if res.StatusCode == http.StatusBadRequest && attempt == 0 {
			data, readErr := io.ReadAll(io.LimitReader(res.Body, 8193))
			res.Body.Close()
			if readErr != nil {
				return StreamResult{}, gatewayTransportError(readErr)
			}
			lower := strings.ToLower(string(data))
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
			return StreamResult{}, upstream("AI provider returned HTTP 400")
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			res.Body.Close()
			switch res.StatusCode {
			case http.StatusUnauthorized, http.StatusForbidden:
				return StreamResult{}, upstream("AI provider rejected authentication; check the API key and model access")
			case http.StatusNotFound:
				return StreamResult{}, upstream("AI endpoint or model was not found; check the base URL and model name")
			case http.StatusTooManyRequests:
				return StreamResult{}, upstream("AI provider rate limit exceeded; try again later")
			default:
				return StreamResult{}, upstream(fmt.Sprintf("AI provider returned HTTP %d", res.StatusCode))
			}
		}
		var content string
		if strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "text/event-stream") {
			content, err = readStreamCompletion(ctx, res.Body)
		} else {
			content, err = readCompletion(ctx, res.Body)
		}
		res.Body.Close()
		if err != nil && attempt == 0 {
			if strings.Contains(err.Error(), "思考链耗尽") {
				if body.MaxTokens > 0 && body.MaxTokens < 32768 {
					body.MaxTokens = 32768
					continue
				}
				if body.MaxCompletionTokens > 0 && body.MaxCompletionTokens < 32768 {
					body.MaxCompletionTokens = 32768
					continue
				}
			}
			if strings.Contains(err.Error(), "模型未返回正文") {
				body.ResponseFormat = nil
				continue
			}
		}
		return StreamResult{Content: content, Reasoning: reasoningBuf.String(), Model: p.Model}, err
	}
	return StreamResult{}, upstream("AI 请求失败")
}
