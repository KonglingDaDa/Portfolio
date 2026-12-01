// Package tradequery provides shared intraday trade reads and classifications.
package tradequery

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"slices"

	c "portfolio/internal/contracts"
)

const AttachmentCount = `(SELECT COUNT(*) FROM trade_attachments ta WHERE ta.trade_id = trades.id)`

// ReadAttachments loads ordered galleries for all selected trades in one query.
func ReadAttachments(ctx context.Context, q interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, byID map[string]*c.TradeDetail) error {
	ids, err := json.Marshal(slices.Collect(maps.Keys(byID)))
	if err != nil {
		return err
	}
	rows, err := q.QueryContext(ctx, `SELECT ta.trade_id, ta.attachment_id, ta.category, ta.caption, ta.sort_order, a.filename, a.mime_type, a.size_bytes
		FROM trade_attachments ta JOIN attachments a ON a.id = ta.attachment_id
		WHERE ta.trade_id IN (SELECT value FROM json_each(?))
		ORDER BY ta.trade_id, ta.sort_order, ta.attachment_id`, string(ids))
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var a c.TradeAttachment
		if err := rows.Scan(&id, &a.AttachmentID, &a.Category, &a.Caption, &a.SortOrder, &a.Filename, &a.MimeType, &a.SizeBytes); err != nil {
			return err
		}
		t := byID[id]
		if t == nil {
			return fmt.Errorf("attachment references absent trade %q", id)
		}
		a.URL = AttachmentURL(a.AttachmentID)
		t.Attachments = append(t.Attachments, a)
	}
	return rows.Err()
}

func AttachmentURL(id string) string { return c.APIPrefix + "/attachments/" + url.PathEscape(id) }
