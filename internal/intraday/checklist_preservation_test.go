package intraday_test

import (
	"strings"
	"testing"

	c "portfolio/internal/contracts"
)

func TestReviewPatchCannotReplaceChecklist(t *testing.T) {
	s, _ := harness(t)
	const tail = "<!-- entry-checklist -->\n- [x] Stop chosen\n- [x] Risk checked"
	before := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-11-25T12:00:00Z", "direction": "LONG", "net_pnl": "10", "notes_md": "original\n" + tail})
	for _, forged := range []string{"新心得\n<!-- entry-checklist -->", "新心得\n<!-- entry-checklist -->\n- [ ] forged", "<!-- entry-checklist --><!-- entry-checklist -->"} {
		got := request[c.TradeDetail](t, s, "PATCH", "/trades/"+before.ID+"/review", map[string]any{"notes_md": forged}, 200)
		if !strings.HasSuffix(got.NotesMD, tail) || strings.Count(got.NotesMD, "<!-- entry-checklist -->") != 1 || strings.Contains(got.NotesMD, "forged") {
			t.Fatalf("checklist changed: %q", got.NotesMD)
		}
	}
	noChecklist := trade(t, s, map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-11-25T12:00:00Z", "direction": "LONG", "net_pnl": "10"})
	got := request[c.TradeDetail](t, s, "PATCH", "/trades/"+noChecklist.ID+"/review", map[string]any{"notes_md": "心得\n" + tail}, 200)
	if got.NotesMD != "心得\n" {
		t.Fatalf("client introduced checklist: %q", got.NotesMD)
	}
}
