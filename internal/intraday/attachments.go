package intraday

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	c "portfolio/internal/contracts"
	"portfolio/internal/intraday/tradequery"
)

func prepareAttachments(ctx context.Context, q querier, in c.TradeInput, t *c.TradeDetail) error {
	var inputs []c.TradeAttachmentInput
	if in.Attachments != nil {
		inputs = *in.Attachments
	} else if in.ScreenshotAttachmentID != nil {
		inputs = []c.TradeAttachmentInput{{AttachmentID: *in.ScreenshotAttachmentID}}
	}
	if len(inputs) == 0 {
		return nil
	}
	positions := make(map[string]int, len(inputs))
	ids := make([]string, 0, len(inputs))
	for _, input := range inputs {
		if input.AttachmentID == "" {
			return invalidRequest("Attachment ID is required")
		}
		if _, seen := positions[input.AttachmentID]; seen {
			continue
		}
		category := c.AttachmentCategoryEntry
		if input.Category != nil {
			category = *input.Category
		}
		switch category {
		case c.AttachmentCategoryHTF, c.AttachmentCategory5M, c.AttachmentCategory1M, c.AttachmentCategoryEntry, c.AttachmentCategoryExit, c.AttachmentCategoryReview, c.AttachmentCategoryOther:
		default:
			return invalidRequest("Invalid trade attachment category")
		}
		order := len(ids)
		positions[input.AttachmentID] = order
		ids = append(ids, input.AttachmentID)
		t.Attachments = append(t.Attachments, c.TradeAttachment{
			AttachmentID: input.AttachmentID, Category: category, Caption: value(input.Caption), SortOrder: order,
			URL: tradequery.AttachmentURL(input.AttachmentID),
		})
	}
	if err := readAttachmentMetadata(ctx, q, ids, positions, t.Attachments); err != nil {
		return err
	}
	t.ScreenshotAttachmentID = &t.Attachments[0].AttachmentID
	t.AttachmentCount = len(t.Attachments)
	return nil
}

func readAttachmentMetadata(ctx context.Context, q querier, ids []string, positions map[string]int, gallery []c.TradeAttachment) error {
	encoded, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	rows, err := q.QueryContext(ctx, `SELECT id, filename, mime_type, size_bytes FROM attachments
		WHERE id IN (SELECT value FROM json_each(?))`, string(encoded))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, filename, mime string
		var size int64
		if err := rows.Scan(&id, &filename, &mime, &size); err != nil {
			return err
		}
		a := &gallery[positions[id]]
		a.Filename, a.MimeType, a.SizeBytes = filename, mime, size
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, a := range gallery {
		if a.SizeBytes == 0 {
			return invalidRequest(fmt.Sprintf("Unknown trade attachment %q", a.AttachmentID))
		}
	}
	return nil
}

func writeAttachments(ctx context.Context, tx *sql.Tx, t *c.TradeDetail) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM trade_attachments WHERE trade_id = ?`, t.ID); err != nil {
		return err
	}
	for _, a := range t.Attachments {
		if _, err := tx.ExecContext(ctx, `INSERT INTO trade_attachments (trade_id, attachment_id, category, caption, sort_order)
			VALUES (?, ?, ?, ?, ?)`, t.ID, a.AttachmentID, a.Category, a.Caption, a.SortOrder); err != nil {
			return err
		}
	}
	t.AttachmentCount = len(t.Attachments)
	return nil
}
