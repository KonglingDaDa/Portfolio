package ai

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"time"

	c "portfolio/internal/contracts"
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

// Each 2-byte SSE token carries ~350 bytes of JSON envelope on the wire; bound raw
// wire framing separately from the 1 MiB accumulated completion text budget.
const streamWireLimit = 64 << 20

func readStreamCompletion(ctx context.Context, body io.Reader) (string, error) {
	limited := &io.LimitedReader{R: body, N: streamWireLimit + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 64<<10), replyLimit)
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
			Error         json.RawMessage `json:"error"`
			ServerToolUse json.RawMessage `json:"server_tool_use"`
			WebSearchCall json.RawMessage `json:"web_search_call"`
			Type          string          `json:"type"`
			Choices       []struct {
				Delta struct {
					Content   string `json:"content"`
					Reasoning string `json:"reasoning_content"`
					Refusal   string `json:"refusal"`
					ToolCalls []struct {
						Function struct {
							Name string `json:"name"`
						} `json:"function"`
					} `json:"tool_calls"`
					ServerToolUse json.RawMessage `json:"server_tool_use"`
					WebSearchCall json.RawMessage `json:"web_search_call"`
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
		observeServerTools(ctx, frame.ServerToolUse, frame.WebSearchCall, frame.Type)
		if len(frame.Choices) == 0 {
			continue
		} // usage-only frame
		choice := frame.Choices[0]
		for _, tool := range choice.Delta.ToolCalls {
			if tool.Function.Name != "" {
				observeStream(ctx, c.AIStreamKindTool, "模型调用工具："+tool.Function.Name+"\n")
			}
		}
		observeServerTools(ctx, choice.Delta.ServerToolUse, choice.Delta.WebSearchCall, "")
		observeStream(ctx, c.AIStreamKindThinking, choice.Delta.Reasoning)
		observeStream(ctx, c.AIStreamKindContent, choice.Delta.Content)
		content.WriteString(choice.Delta.Content)
		reasoning.WriteString(choice.Delta.Reasoning)
		refusal.WriteString(choice.Delta.Refusal)
		if content.Len()+reasoning.Len()+refusal.Len() > replyLimit {
			return "", upstream("AI stream response exceeds size limit")
		}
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
	return completionContent(ctx, content.String(), reasoning.String(), refusal.String(), finish)
}

func observeServerTools(ctx context.Context, server, search json.RawMessage, frameType string) {
	present := func(raw json.RawMessage) bool {
		return len(raw) > 0 && string(raw) != "null" && string(raw) != "false"
	}
	// Emit only tool identity, never argument objects, URLs, or credentials.
	if present(server) || frameType == "server_tool_use" {
		observeStream(ctx, c.AIStreamKindTool, "模型调用服务端工具…\n")
	}
	if present(search) || strings.Contains(frameType, "web_search_call") {
		observeStream(ctx, c.AIStreamKindTool, "模型调用联网搜索工具…\n")
	}
}
