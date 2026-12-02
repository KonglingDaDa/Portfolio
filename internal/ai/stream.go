package ai

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"time"
)

// Closing an HTTP response body unblocks a pending Read for both HTTP/1 and HTTP/2.
// A timer exists only while Read is blocked; every chunk gets a fresh idle budget.
type idleReadCloser struct {
	body    io.ReadCloser
	timeout time.Duration
}

func (r *idleReadCloser) Read(p []byte) (int, error) {
	expired := make(chan struct{})
	timer := time.AfterFunc(r.timeout, func() { _ = r.body.Close(); close(expired) })
	n, err := r.body.Read(p)
	if !timer.Stop() {
		<-expired
		return n, context.DeadlineExceeded
	}
	return n, err
}
func (r *idleReadCloser) Close() error { return r.body.Close() }

func readStreamCompletion(body io.Reader) (string, error) {
	limited := &io.LimitedReader{R: body, N: replyLimit + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 64<<10), 1<<20)
	var content, reasoning, refusal strings.Builder
	finish := ""
	terminal := false
	for scanner.Scan() {
		if limited.N == 0 {
			return "", upstream("AI stream response exceeds size limit")
		}
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			terminal = true
			break
		}
		if data == "" {
			continue
		}
		var frame struct {
			Error   json.RawMessage `json:"error"`
			Choices []struct {
				Delta struct {
					Content   string `json:"content"`
					Reasoning string `json:"reasoning_content"`
					Refusal   string `json:"refusal"`
				} `json:"delta"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
		}
		if json.Unmarshal([]byte(data), &frame) != nil {
			return "", upstream("AI provider returned an invalid stream frame")
		}
		if len(frame.Error) > 0 && string(frame.Error) != "null" {
			return "", upstream("AI provider returned a stream error")
		}
		if len(frame.Choices) == 0 {
			continue
		} // usage-only frame
		choice := frame.Choices[0]
		content.WriteString(choice.Delta.Content)
		reasoning.WriteString(choice.Delta.Reasoning)
		refusal.WriteString(choice.Delta.Refusal)
		if choice.FinishReason != "" {
			finish = choice.FinishReason
		}
	}
	if limited.N == 0 {
		return "", upstream("AI stream response exceeds size limit")
	}
	if err := scanner.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return "", upstream("AI stream response exceeds size limit")
		}
		return "", gatewayTransportError(err)
	}
	if !terminal && finish == "" {
		return "", upstream("AI stream ended before completion")
	}
	return completionContent(content.String(), reasoning.String(), refusal.String(), finish)
}
