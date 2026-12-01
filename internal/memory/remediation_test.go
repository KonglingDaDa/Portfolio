package memory

import (
	"context"
	"errors"
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestAIOriginPrefixesExcludedFromHistoryAndMemory(t *testing.T) {
	for _, origin := range []string{"ai", "ai-day", "AI-legacy", "AiDraft"} {
		t.Run(origin, func(t *testing.T) {
			d, _, _ := fixture(t)
			exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,executive_summary,lessons_json) VALUES (?,'2026-11-20','unconfirmed summary','[{"title":"unconfirmed","action":"never recall"},{"title":"accepted","action":"confirmed rule"}]')`, live)
			exec(t, d, `INSERT INTO daily_review_meta(workbook_id,trading_day,ai_provenance_json) VALUES (?,'2026-11-20',json_object('overview',json_object('origin',?,'accepted',json('false')),'conclusion.lessons.0',json_object('origin',?,'accepted',json('false')),'conclusion.lessons.1',json_object('origin',?,'accepted',json('true'))))`, live, origin, origin, origin)
			ctx := context.Background()
			if err := SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
				t.Fatal(err)
			}
			entries, err := ListEntries(ctx, d, c.MemorySearchQuery{})
			if err != nil || len(entries) != 1 || strings.Contains(entries[0].ContentMD, "unconfirmed") {
				t.Fatalf("memory %+v %v", entries, err)
			}
			history, err := BuildDayHistoryContext(ctx, d, live, "2026-11-21", nil, "")
			if err != nil || len(history.RecentOverviews) != 0 || len(history.RecentLessons) != 1 || history.RecentLessons[0].Lesson.Title != "accepted" {
				t.Fatalf("history %+v %v", history, err)
			}
		})
	}
}

func TestMemoryGateRejectsAndDiscardsConcurrentVerdict(t *testing.T) {
	d, _, _ := fixture(t)
	ctx := context.Background()
	exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,lessons_json) VALUES (?,'2026-11-20','[{"title":"confirmed","action":"specific rule"}]')`, live)
	if err := SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
		t.Fatal(err)
	}
	if err := SyncConfirmedDayWithGate(ctx, d, live, "2026-11-20", func(context.Context, string) (bool, error) { return false, nil }); err != nil {
		t.Fatal(err)
	}
	entries, err := ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 0 {
		t.Fatalf("rejected replacement retained: %+v %v", entries, err)
	}
	err = SyncConfirmedDayWithGate(ctx, d, live, "2026-11-20", func(context.Context, string) (bool, error) {
		// A real write while the remote judgment is outstanding must neither
		// deadlock nor let the old judgment approve the new source.
		exec(t, d, `UPDATE daily_reviews SET lessons_json='[{"title":"changed","action":"not evaluated"}]' WHERE workbook_id=?`, live)
		return true, nil
	})
	if err == nil || !strings.Contains(err.Error(), "stale verdict") {
		t.Fatalf("concurrent edit: %v", err)
	}
	err = SyncConfirmedDayWithGate(ctx, d, live, "2026-11-20", func(context.Context, string) (bool, error) { return false, errors.New("Jev unavailable") })
	if err == nil {
		t.Fatal("gate outage silently accepted")
	}
	entries, err = ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 0 {
		t.Fatalf("unevaluated memory persisted: %+v %v", entries, err)
	}
}
