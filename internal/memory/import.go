package memory

import (
	"context"
	"database/sql"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	c "portfolio/internal/contracts"
)

type markdownChunk struct{ title, body string }

// chunkMarkdown keeps heading ancestry and paragraph boundaries. Oversized
// paragraphs are split by rune (never in the middle of a UTF-8 character).
func chunkMarkdown(title, markdown string) []markdownChunk {
	var chunks []markdownChunk
	var headings [3]string
	var pending []string
	size := 0
	headingTitle := func() string {
		parts := []string{title}
		for _, h := range headings {
			if h != "" {
				parts = append(parts, h)
			}
		}
		return strings.Join(parts, " / ")
	}
	flush := func() {
		body := strings.TrimSpace(strings.Join(pending, "\n\n"))
		if body != "" {
			chunks = append(chunks, markdownChunk{headingTitle(), body})
		}
		pending = nil
		size = 0
	}
	add := func(paragraph string) {
		r := []rune(strings.TrimSpace(paragraph))
		for len(r) > 0 {
			if size > 0 && size+len(r)+2 > 1000 {
				flush()
			}
			n := min(len(r), 1000)
			pending = append(pending, string(r[:n]))
			size += n + 2
			r = r[n:]
			if size >= 800 {
				flush()
			}
		}
	}
	var paragraph []string
	fenced := false
	flushParagraph := func() {
		if len(paragraph) > 0 {
			add(strings.Join(paragraph, "\n"))
			paragraph = nil
		}
	}
	for _, line := range strings.Split(strings.ReplaceAll(markdown, "\r\n", "\n"), "\n") {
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
			flushParagraph()
			flush()
			headings[level-1] = strings.TrimSpace(strings.TrimRight(strings.TrimSpace(trimmed[level:]), "#"))
			for i := level; i < 3; i++ {
				headings[i] = ""
			}
			continue
		}
		if trimmed == "" && !fenced {
			flushParagraph()
		} else {
			paragraph = append(paragraph, line)
		}
	}
	flushParagraph()
	flush()
	return chunks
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
	chunks := chunkMarkdown(in.Title, in.Markdown)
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
