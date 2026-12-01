package intraday_test

import (
	"database/sql"
	"net/http"
	"reflect"
	"testing"

	c "portfolio/internal/contracts"
)

func seedTradeAttachment(t *testing.T, d *sql.DB, id, hash string) {
	t.Helper()
	if _, err := d.Exec(`INSERT INTO attachments(id,filename,mime_type,rel_path,size_bytes,sha256)
		VALUES (?,?,'image/png',?,100,?)`, id, id+".png", "attachments/"+hash+".png", hash); err != nil {
		t.Fatal(err)
	}
}

func TestTradeGalleryCRUD(t *testing.T) {
	s, d := harness(t)
	seedTradeAttachment(t, d, "first", "1111111111111111111111111111111111111111111111111111111111111111")
	seedTradeAttachment(t, d, "second", "2222222222222222222222222222222222222222222222222222222222222222")
	in := map[string]any{"mode": "QUICK", "workbook_id": book, "symbol": "MES", "opened_at": "2026-05-12T13:30:00Z", "direction": "LONG", "net_pnl": "12"}
	in["screenshot_attachment_id"] = "first"
	legacy := trade(t, s, in)
	if legacy.AttachmentCount != 1 || len(legacy.Attachments) != 1 || legacy.Attachments[0].Category != c.AttachmentCategoryEntry || legacy.Attachments[0].AttachmentID != "first" {
		t.Fatalf("legacy input did not populate gallery: %+v", legacy)
	}
	path := "/trades/" + legacy.ID
	in["screenshot_attachment_id"] = "ignored_missing_cover"
	in["attachments"] = []map[string]any{
		{"attachment_id": "second", "category": "HTF", "caption": "60m context", "sort_order": 20},
		{"attachment_id": "first", "category": "REVIEW", "caption": "Replay", "sort_order": 10},
		{"attachment_id": "second", "category": "EXIT", "caption": "duplicate"},
	}
	updated := request[c.TradeSaveResult](t, s, "PUT", path, in, 200).Trades[0]
	want := c.List[c.TradeAttachment]{
		{AttachmentID: "second", Category: c.AttachmentCategoryHTF, Caption: "60m context", SortOrder: 0, Filename: "second.png", MimeType: "image/png", SizeBytes: 100, URL: c.APIPrefix + "/attachments/second"},
		{AttachmentID: "first", Category: c.AttachmentCategoryReview, Caption: "Replay", SortOrder: 1, Filename: "first.png", MimeType: "image/png", SizeBytes: 100, URL: c.APIPrefix + "/attachments/first"},
	}
	assertGallery := func(got c.TradeDetail) {
		t.Helper()
		if got.AttachmentCount != 2 || got.ScreenshotAttachmentID == nil || *got.ScreenshotAttachmentID != "second" || !reflect.DeepEqual(got.Attachments, want) {
			t.Fatalf("gallery: %+v, attachments: %+v", got.Trade, got.Attachments)
		}
	}
	assertGallery(updated)
	assertGallery(request[c.TradeDetail](t, s, "GET", path, nil, 200))
	history := request[c.HistoryResult](t, s, "GET", "/trades?trade_id="+legacy.ID, nil, 200)
	if history.Total != 1 || len(history.Trades) != 1 || history.Trades[0].AttachmentCount != 2 {
		t.Fatalf("history count: %+v", history)
	}
	for _, invalid := range []map[string]any{{"attachment_id": "missing"}, {"attachment_id": "first", "category": "invalid"}} {
		in["attachments"] = []map[string]any{invalid}
		request[c.ErrorResponse](t, s, "PUT", path, in, 400)
		assertGallery(request[c.TradeDetail](t, s, "GET", path, nil, 200))
	}
	// An explicit empty array wins even when the legacy cover is still supplied.
	in["attachments"] = []map[string]any{}
	request[c.TradeSaveResult](t, s, "PUT", path, in, 200)
	cleared := request[c.TradeDetail](t, s, "GET", path, nil, 200)
	if cleared.ScreenshotAttachmentID != nil || cleared.AttachmentCount != 0 || cleared.Attachments == nil || len(cleared.Attachments) != 0 {
		t.Fatalf("gallery not cleared to an empty JSON array: %+v", cleared)
	}
	in["attachments"] = []map[string]any{{"attachment_id": "first"}}
	request[c.TradeSaveResult](t, s, "PUT", path, in, 200)
	request[struct{}](t, s, http.MethodDelete, path, nil, http.StatusNoContent)
	var links, images int
	if err := d.QueryRow(`SELECT (SELECT COUNT(*) FROM trade_attachments), (SELECT COUNT(*) FROM attachments)`).Scan(&links, &images); err != nil || links != 0 || images != 2 {
		t.Fatalf("delete removed wrong records: links=%d images=%d (%v)", links, images, err)
	}
}

func TestSplitExecutionsShareGallery(t *testing.T) {
	s, d := harness(t)
	seedTradeAttachment(t, d, "chart", "3333333333333333333333333333333333333333333333333333333333333333")
	in := map[string]any{"mode": "EXECUTIONS", "workbook_id": book, "symbol": "MES",
		"attachments": []map[string]string{{"attachment_id": "chart", "category": "EXIT"}},
		"execution_legs": []map[string]string{
			{"executed_at": "2026-06-01T14:00:00Z", "action": "BUY", "qty": "1", "price": "100"},
			{"executed_at": "2026-06-01T14:10:00Z", "action": "SELL", "qty": "2", "price": "101"},
		},
	}
	trades := request[c.TradeSaveResult](t, s, "POST", "/trades", in, 201).Trades
	if len(trades) != 2 || trades[0].ID == trades[1].ID {
		t.Fatalf("expected flip to create two trades: %+v", trades)
	}
	for _, tr := range trades {
		stored := request[c.TradeDetail](t, s, "GET", "/trades/"+tr.ID, nil, 200)
		if stored.AttachmentCount != 1 || len(stored.Attachments) != 1 || stored.Attachments[0].AttachmentID != "chart" || stored.Attachments[0].Category != c.AttachmentCategoryExit {
			t.Fatalf("split gallery not persisted: %+v", stored)
		}
	}
}
