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

const gatewayTimeout = 25 * time.Second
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
	Model          string            `json:"model"`
	Messages       []chatMessage     `json:"messages"`
	ResponseFormat map[string]string `json:"response_format,omitempty"`
	MaxTokens      int               `json:"max_tokens"`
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
	maxTokens := defaultMaxTokens
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv("PORTFOLIO_AI_MAX_TOKENS"))); err == nil && n > 0 {
		maxTokens = n
	}
	body := chatRequest{Model: p.Model, Messages: []chatMessage{{"system", system}, {"user", input}}, MaxTokens: maxTokens}
	if structured {
		body.ResponseFormat = map[string]string{"type": "json_object"}
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	base = base.JoinPath("chat/completions")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base.String(), bytes.NewReader(encoded))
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
				Content string `json:"content"`
				Refusal string `json:"refusal"`
			} `json:"message"`
		} `json:"choices"`
	}
	if len(payload) > replyLimit || json.Unmarshal(payload, &envelope) != nil || len(envelope.Choices) != 1 {
		return "", upstream("AI provider returned an invalid completion response")
	}
	choice := envelope.Choices[0]
	if choice.FinishReason == "length" || choice.FinishReason == "content_filter" || choice.Message.Refusal != "" || strings.TrimSpace(choice.Message.Content) == "" {
		return "", upstream("AI completion was empty, refused or incomplete")
	}
	return choice.Message.Content, nil
}

func (s service) testConfig(w http.ResponseWriter, r *http.Request) {
	p, err := s.resolve(r.Context())
	if err == nil {
		_, err = s.complete(r.Context(), p, "This is a connection test. Reply with the single word OK.", "Connection test", false, 32)
	}
	if err != nil {
		aiError(w, r, err)
		return
	}
	c.WriteJSON(w, http.StatusOK, c.AIConnectionResult{Reachable: true, Model: p.Model})
}
