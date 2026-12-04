package memory

import (
	"context"
	"database/sql"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	c "portfolio/internal/contracts"
)

const (
	maxSectionHeadingBytes = 512
	maxImportChunks        = 8192
	maxChunkedOutputBytes  = 8 << 20
)

type markdownChunk struct{ title, body string }

// chunkMarkdown keeps heading ancestry and paragraph boundaries while bounding
// heading breadcrumbs, chunk count, cumulative output bytes, and cancellation.
func chunkMarkdown(ctx context.Context, title, markdown string) ([]markdownChunk, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var chunks []markdownChunk
	var headings [3]string
	var pending []string
	size := 0
	totalBytes := 0
	headingTitle := func() string {
		parts := []string{title}
		for _, h := range headings {
			if h != "" {
				parts = append(parts, h)
			}
		}
		return strings.Join(parts, " / ")
	}
	flush := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		body := strings.TrimSpace(strings.Join(pending, "\n\n"))
		pending = nil
		size = 0
		if body == "" {
			return nil
		}
		t := headingTitle()
		if len(t) > 4096 {
			return invalid("combined title and section heading exceeds 4096 bytes")
		}
		totalBytes += len(t) + len(body)
		if len(chunks)+1 > maxImportChunks || totalBytes > maxChunkedOutputBytes {
			return invalid("document exceeds chunk count or 8 MiB chunked output limit")
		}
		chunks = append(chunks, markdownChunk{t, body})
		return nil
	}
	add := func(paragraph string) error {
		r := []rune(strings.TrimSpace(paragraph))
		for len(r) > 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
			if size > 0 && size+len(r)+2 > 1000 {
				if err := flush(); err != nil {
					return err
				}
			}
			n := min(len(r), 1000)
			pending = append(pending, string(r[:n]))
			size += n + 2
			r = r[n:]
			if size >= 800 {
				if err := flush(); err != nil {
					return err
				}
			}
		}
		return nil
	}
	var paragraph []string
	fenced := false
	flushParagraph := func() error {
		if len(paragraph) == 0 {
			return nil
		}
		joined := strings.Join(paragraph, "\n")
		paragraph = nil
		return add(joined)
	}
	for rest := markdown; ; {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var line string
		idx := strings.IndexByte(rest, '\n')
		if idx >= 0 {
			line = strings.TrimSuffix(rest[:idx], "\r")
			rest = rest[idx+1:]
		} else {
			line = strings.TrimSuffix(rest, "\r")
		}
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			fenced = !fenced
		}
		level := 0
		if !fenced {
			for level < len(trimmed) && trimmed[level] == '#' {
				level++
			}
		}
		if level >= 1 && level <= 3 && len(trimmed) > level && trimmed[level] == ' ' {
			h := strings.TrimSpace(strings.TrimRight(strings.TrimSpace(trimmed[level:]), "#"))
			if h != "" && len(h) <= maxSectionHeadingBytes {
				if err := flushParagraph(); err != nil {
					return nil, err
				}
				if err := flush(); err != nil {
					return nil, err
				}
				headings[level-1] = h
				for i := level; i < 3; i++ {
					headings[i] = ""
				}
				if idx < 0 {
					break
				}
				continue
			}
			// Oversized headings are demoted to body text so no prose is lost and breadcrumbs cannot amplify memory.
			line = h
			trimmed = h
		}
		if trimmed == "" && !fenced {
			if err := flushParagraph(); err != nil {
				return nil, err
			}
		} else {
			paragraph = append(paragraph, line)
		}
		if idx < 0 {
			break
		}
	}
	if err := flushParagraph(); err != nil {
		return nil, err
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return chunks, ctx.Err()
}
func ImportMarkdown(ctx context.Context, db *sql.DB, in c.MemoryImportMarkdownRequest) (c.MemoryImportMarkdownResult, error) {
	return importMarkdown(ctx, db, in, nil)
}
func (e *Engine) ImportMarkdown(ctx context.Context, db *sql.DB, in c.MemoryImportMarkdownRequest) (c.MemoryImportMarkdownResult, error) {
	out, err := importMarkdown(ctx, db, in, e.embed)
	if err == nil && len(out.Entries) > 0 && out.Entries[0].EmbeddingModel != "" {
		e.recordEmbeddingModel(out.Entries[0].EmbeddingModel, out.Entries[0].EmbeddingDims)
	}
	return out, err
}
func importMarkdown(ctx context.Context, db *sql.DB, in c.MemoryImportMarkdownRequest, embed Embedder) (c.MemoryImportMarkdownResult, error) {
	out := c.MemoryImportMarkdownResult{}
	if strings.TrimSpace(in.Title) == "" || len(in.Title) > 4096 || strings.TrimSpace(in.Markdown) == "" || len(in.Markdown) > 4<<20 || !utf8.ValidString(in.Markdown) {
		return out, invalid("title and valid Markdown (up to 4 MiB) are required")
	}
	chunks, err := chunkMarkdown(ctx, in.Title, in.Markdown)
	if err != nil {
		return out, err
	}
	// Generate optional embeddings before acquiring a write transaction.
	model, blobs, dims, err := embedTexts(ctx, embed, func() []string {
		v := []string{}
		for _, ch := range chunks {
			v = append(v, ch.body)
		}
		return v
	}())
	if err != nil {
		return out, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	if err = checkWorkbook(ctx, tx, in.WorkbookID); err != nil {
		return out, err
	}
	for i, ch := range chunks {
		var n int
		if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM memory_entries WHERE kind='BOOK_NOTE' AND workbook_id IS ? AND content_sha256=?`, in.WorkbookID, hash(ch.body)).Scan(&n); err != nil {
			return out, err
		}
		if n > 0 {
			out.Skipped++
			continue
		}
		entry, err := insertEntry(ctx, tx, c.MemoryEntryInput{Kind: c.MemoryKindBookNote, WorkbookID: in.WorkbookID, Title: ch.title, ContentMD: ch.body, Tags: in.Tags}, "mem_"+uuid.NewString())
		if err != nil {
			return out, err
		}
		if model != "" {
			if _, err = tx.ExecContext(ctx, `UPDATE memory_entries SET embedding_model=?,embedding_dims=?,embedding_blob=? WHERE id=?`, model, dims[i], blobs[i], entry.ID); err != nil {
				return out, err
			}
			entry.EmbeddingModel = model
			entry.EmbeddingDims = dims[i]
		}
		out.Entries = append(out.Entries, entry)
		out.Imported++
	}
	return out, tx.Commit()
}

// importBooks imports user-provided document chunks atomically. Embeddings are
// prepared before the write transaction and only for content not already stored.
func (e *Engine) importBooks(ctx context.Context, db *sql.DB, inputs []c.MemoryEntryInput) (c.MemoryImportMarkdownResult, error) {
	out := c.MemoryImportMarkdownResult{}
	type contentKey struct{ workbook, digest string }
	seen := map[contentKey]bool{}
	pending := make([]c.MemoryEntryInput, 0, len(inputs))
	for _, in := range inputs {
		if err := validateInput(in); err != nil {
			return out, err
		}
		if in.Kind != c.MemoryKindBookNote {
			return out, invalid("document chunks must be book notes")
		}
		if err := checkWorkbook(ctx, db, in.WorkbookID); err != nil {
			return out, err
		}
		key := contentKey{value(in.WorkbookID), hash(in.ContentMD)}
		if seen[key] {
			out.Skipped++
			continue
		}
		seen[key] = true
		var exists bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM memory_entries WHERE kind='BOOK_NOTE' AND workbook_id IS ? AND content_sha256=?)`, in.WorkbookID, key.digest).Scan(&exists); err != nil {
			return out, err
		}
		if exists {
			out.Skipped++
			continue
		}
		pending = append(pending, in)
	}
	var model string
	var blobs [][]byte
	var dims []int
	for start := 0; start < len(pending); start += 32 {
		end := min(start+32, len(pending))
		texts := make([]string, 0, end-start)
		for _, in := range pending[start:end] {
			texts = append(texts, in.ContentMD)
		}
		batchModel, batchBlobs, batchDims, err := embedTexts(ctx, e.embed, texts)
		if err != nil {
			return out, err
		}
		if start > 0 && (model != batchModel || (model != "" && dims[0] != batchDims[0])) {
			return out, invalid("embedding model or dimensions changed between batches")
		}
		model = batchModel
		blobs = append(blobs, batchBlobs...)
		dims = append(dims, batchDims...)
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return out, err
	}
	defer tx.Rollback()
	for i, in := range pending {
		// Recheck inside the write transaction to handle concurrent imports.
		var exists bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM memory_entries WHERE kind='BOOK_NOTE' AND workbook_id IS ? AND content_sha256=?)`, in.WorkbookID, hash(in.ContentMD)).Scan(&exists); err != nil {
			return out, err
		}
		if exists {
			out.Skipped++
			continue
		}
		entry, err := insertEntry(ctx, tx, in, "mem_"+uuid.NewString())
		if err != nil {
			return out, err
		}
		if model != "" {
			if _, err = tx.ExecContext(ctx, `UPDATE memory_entries SET embedding_model=?,embedding_dims=?,embedding_blob=? WHERE id=?`, model, dims[i], blobs[i], entry.ID); err != nil {
				return out, err
			}
			entry.EmbeddingModel = model
			entry.EmbeddingDims = dims[i]
		}
		out.Entries = append(out.Entries, entry)
		out.Imported++
	}
	if err = tx.Commit(); err != nil {
		return out, err
	}
	if model != "" {
		e.recordEmbeddingModel(model, dims[0])
	}
	if err = e.RebuildIndex(ctx, db); err != nil {
		return out, err
	}
	return out, nil
}

func embedTexts(ctx context.Context, embed Embedder, texts []string) (string, [][]byte, []int, error) {
	if embed == nil || len(texts) == 0 {
		return "", nil, nil, nil
	}
	model, vectors, err := embed(ctx, texts)
	if err != nil {
		return "", nil, nil, err
	}
	if model == "" && vectors == nil {
		// Explicitly disabled optional capability; not an upstream failure.
		return "", nil, nil, nil
	}
	if model == "" || len(vectors) != len(texts) {
		return "", nil, nil, invalid("embedder returned mismatched vectors")
	}
	blobs := make([][]byte, len(vectors))
	dims := make([]int, len(vectors))
	for i, v := range vectors {
		if i > 0 && len(v) != len(vectors[0]) {
			return "", nil, nil, invalid("embedder returned inconsistent dimensions")
		}
		if len(v) > 65536 {
			return "", nil, nil, invalid("embedding exceeds dimension limit")
		}
		blobs[i], err = EncodeEmbedding(v)
		if err != nil {
			return "", nil, nil, err
		}
		dims[i] = len(v)
	}
	return model, blobs, dims, nil
}
func (e *Engine) CreateEntry(ctx context.Context, db *sql.DB, in c.MemoryEntryInput) (c.MemoryEntry, error) {
	if err := validateInput(in); err != nil {
		return c.MemoryEntry{}, err
	}
	model, blobs, dims, err := embedTexts(ctx, e.embed, []string{in.Title + "\n\n" + in.ContentMD})
	if err != nil {
		return c.MemoryEntry{}, err
	}
	if model != "" {
		e.recordEmbeddingModel(model, dims[0])
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return c.MemoryEntry{}, err
	}
	defer tx.Rollback()
	entry, err := insertEntry(ctx, tx, in, "mem_"+uuid.NewString())
	if err != nil {
		return entry, err
	}
	if model != "" {
		if _, err = tx.ExecContext(ctx, `UPDATE memory_entries SET embedding_model=?,embedding_dims=?,embedding_blob=? WHERE id=?`, model, dims[0], blobs[0], entry.ID); err != nil {
			return entry, err
		}
		entry.EmbeddingModel = model
		entry.EmbeddingDims = dims[0]
	}
	return entry, tx.Commit()
}
