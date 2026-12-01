package exporter

import (
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestMarkUnconfirmedAIOriginPrefixes(t *testing.T) {
	for _, origin := range []string{"ai", "ai-day", "AI-legacy", "AiDraft"} {
		for _, accepted := range []bool{false, true} {
			review := c.DailyReview{}
			review.Conclusion.Lessons = c.List[c.Lesson]{{Title: "lesson", Action: "action"}}
			review.AIProvenance = map[string]c.AIProvenanceEntry{"conclusion.lessons.0": {Origin: origin, Accepted: accepted}}
			got := markUnconfirmed(review)
			if strings.Contains(got.Conclusion.Lessons[0].Title, draftMarker) == accepted || strings.Contains(got.Conclusion.Lessons[0].Action, draftMarker) == accepted {
				t.Fatalf("origin=%s accepted=%v: %+v", origin, accepted, got.Conclusion.Lessons)
			}
		}
	}
}
