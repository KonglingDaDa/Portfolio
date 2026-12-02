package ai

import (
	"context"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"unicode"

	c "portfolio/internal/contracts"
)

type streamObserverKey struct{}
type streamObserver func(c.AIStreamKind, string)

func withStreamObserver(ctx context.Context, observer func(c.AIStreamKind, string)) context.Context {
	return context.WithValue(ctx, streamObserverKey{}, streamObserver(observer))
}
func observeStream(ctx context.Context, kind c.AIStreamKind, delta string) {
	if observer, ok := ctx.Value(streamObserverKey{}).(streamObserver); ok && observer != nil && delta != "" {
		observer(kind, delta)
	}
}

const streamMoneyMask = "$••••"

// Hold any suffix that could become a monetary token with the next delta. A
// newline alone is not safe: currencyText permits whitespace inside amounts.
var incompleteStreamMoney = regexp.MustCompile(`(?i)(?:⟦(?:\$(?::[+-]?(?:[0-9][0-9,]*(?:\.[0-9]*)?)?)?)?|(?:US\$|USD|\$)\s*[+-]?(?:[0-9][0-9,]*(?:\.[0-9]*)?)?\s*|[+-]?[0-9][0-9,]*(?:\.[0-9]*)?\s*(?:U(?:S(?:D)?)?|美(?:元|金)?)?|U(?:S)?|美|[+-])$`)
var streamDollar = regexp.MustCompile(`\$(?:•{4})?`)

func redactStreamMoney(text string) string {
	text = currencyText.ReplaceAllString(text, streamMoneyMask)
	return streamDollar.ReplaceAllString(text, streamMoneyMask)
}

// Replayed/raw queued events can begin in the middle of an amount. Mask every
// numeric token at that boundary rather than guessing the missing prefix.
func redactStreamReplay(text string) string {
	return currencyNumber.ReplaceAllString(redactStreamMoney(text), streamMoneyMask)
}

type streamMoneyRedactor struct {
	pending    string
	quarantine bool
}

func (r *streamMoneyRedactor) push(delta string, final bool) string {
	var out strings.Builder
	// Work in bounded pieces even when JSON compatibility returns one huge delta.
	for _, ch := range delta {
		if r.quarantine {
			if unicode.IsSpace(ch) || strings.ContainsRune("0123456789.,+-USusDd$美元金⟦⟧:", ch) {
				continue
			}
			r.quarantine = false
		}
		r.pending += string(ch)
		// A long number/whitespace sequence has no safe boundary. Hide the
		// whole suspect token and discard its continuation with constant memory.
		if len(r.pending) >= 1024 {
			out.WriteString(streamMoneyMask)
			r.pending = ""
			r.quarantine = true
			continue
		}
		cut := len(r.pending)
		if loc := incompleteStreamMoney.FindStringIndex(r.pending); loc != nil {
			cut = loc[0]
		}
		if cut > 0 {
			out.WriteString(redactStreamMoney(r.pending[:cut]))
			r.pending = r.pending[cut:]
		}
	}
	if final {
		out.WriteString(redactStreamReplay(r.pending))
		r.pending = ""
		r.quarantine = false
	}
	return out.String()
}

// One observer belongs to one section; THINKING and CONTENT keep independent
// suffixes so interleaved provider deltas cannot corrupt each other's tokens.
func (s service) diagnosisObserver(job *diagnosisJob, section c.DiagnoseSection) (streamObserver, func()) {
	ctx := job.ctx
	var mu sync.Mutex
	private, warned := false, false
	buffers := map[c.AIStreamKind]*streamMoneyRedactor{}
	privacy := func() bool {
		zen, err := s.zenMode(ctx)
		if err != nil {
			zen = true // Fail closed; never log the database error or model text.
			if !warned && ctx.Err() == nil {
				slog.Warn("AI observation privacy setting unavailable; masking stream")
				warned = true
			}
		}
		private = retainTaskZen(ctx, private || zen)
		return private
	}
	observer := func(kind c.AIStreamKind, delta string) {
		mu.Lock()
		defer mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		buffer := buffers[kind]
		if buffer == nil {
			buffer = &streamMoneyRedactor{}
			buffers[kind] = buffer
		}
		// Track suffixes even while privacy is off: enabling it between "$"
		// and "195" must not lose the already-observed currency prefix.
		safe := buffer.push(delta, false)
		if privacy() {
			delta = safe
		}
		s.jobs.publish(job, section, kind, delta)
	}
	flush := func() {
		mu.Lock()
		defer mu.Unlock()
		for _, kind := range []c.AIStreamKind{c.AIStreamKindTool, c.AIStreamKindThinking, c.AIStreamKindContent} {
			if buffer := buffers[kind]; buffer != nil {
				delta := buffer.push("", true)
				if private && ctx.Err() == nil {
					s.jobs.publish(job, section, kind, delta)
				}
			}
		}
		clear(buffers)
	}
	return observer, flush
}
