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

func TestRerankerDropsUnscreenedTailBeyondWindow(t *testing.T) {
	d, _, _ := fixture(t)
	ctx := context.Background()
	for i := 0; i < 25; i++ {
		if _, err := CreateEntry(ctx, d, c.MemoryEntryInput{
			Kind:      c.MemoryKindBookNote,
			Title:     "反转规则",
			ContentMD: "反转突破回踩测试记录",
			Tags:      c.List[string]{"test"},
		}); err != nil {
			t.Fatal(err)
		}
	}
	e, err := New("", WithReranker(func(_ context.Context, _ string, cands []c.MemorySearchHit) ([]c.MemorySearchHit, string, error) {
		// Filter out every screened candidate (e.g. all flagged as prompt injection).
		return []c.MemorySearchHit{}, "", nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	q := "反转"
	limit := 10
	res, err := e.Search(ctx, d, c.MemorySearchQuery{Q: &q, Limit: &limit})
	if err != nil {
		t.Fatal(err)
	}
	if !res.JevUsed || len(res.Hits) != 0 {
		t.Fatalf("unscreened tail leaked after reranker filtered window: JevUsed=%v hits=%d", res.JevUsed, len(res.Hits))
	}
}

func TestStaleEpisodeEvictedWhenLessonUnconfirmedAndGateFails(t *testing.T) {
	d, _, _ := fixture(t)
	ctx := context.Background()
	exec(t, d, `INSERT INTO daily_reviews(workbook_id,trading_day,lessons_json) VALUES (?,'2026-11-20','[{"title":"LessonAlpha","action":"keep alpha"},{"title":"LessonBeta","action":"keep beta"}]')`, live)
	exec(t, d, `INSERT INTO daily_review_meta(workbook_id,trading_day,revision,ai_provenance_json) VALUES (?,'2026-11-20',1,'{}')`, live)
	if err := SyncConfirmedDay(ctx, d, live, "2026-11-20"); err != nil {
		t.Fatal(err)
	}
	e, err := New("")
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()
	q := "LessonAlpha"
	res, err := e.Search(ctx, d, c.MemorySearchQuery{Q: &q})
	if err != nil || len(res.Hits) == 0 {
		t.Fatalf("expected initial LessonAlpha in search: %+v %v", res, err)
	}

	// User revokes confirmation on LessonAlpha while keeping LessonBeta (revision bumps to 2), and Jev gate fails.
	exec(t, d, `UPDATE daily_review_meta SET revision=2, ai_provenance_json='{"conclusion.lessons.0":{"origin":"ai","accepted":false}}' WHERE workbook_id=? AND trading_day='2026-11-20'`, live)
	err = SyncConfirmedDayWithGate(ctx, d, live, "2026-11-20", func(context.Context, string) (bool, error) {
		return false, errors.New("Jev timeout")
	})
	if err == nil {
		t.Fatal("expected gate failure")
	}
	res, err = e.Search(ctx, d, c.MemorySearchQuery{Q: &q})
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range res.Hits {
		if strings.Contains(h.Entry.ContentMD, "LessonAlpha") {
			t.Fatalf("revoked LessonAlpha leaked via stale episode after gate outage: %+v", h.Entry)
		}
	}
	entries, err := ListEntries(ctx, d, c.MemorySearchQuery{})
	if err != nil || len(entries) != 0 {
		t.Fatalf("expected stale episode evicted from ListEntries: %+v %v", entries, err)
	}
}
