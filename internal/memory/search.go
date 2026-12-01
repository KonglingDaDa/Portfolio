package memory

import (
	"context"
	"database/sql"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/shopspring/decimal"
	c "portfolio/internal/contracts"
)

type ranked struct {
	id    string
	score float64
}

func rank(items []ranked) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].score == items[j].score {
			return items[i].id < items[j].id
		}
		return items[i].score > items[j].score
	})
}
func norm(v []float32) (float64, bool) {
	var n float64
	for _, x := range v {
		f := float64(x)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		n += f * f
	}
	return math.Sqrt(n), n > 0 && !math.IsInf(n, 0)
}

// EncodeEmbedding validates the same finite/nonzero contract as the reader.
func EncodeEmbedding(v []float32) ([]byte, error) {
	if _, ok := norm(v); !ok {
		return nil, invalid("embedding must be finite and nonzero")
	}
	b := make([]byte, len(v)*4)
	for i, x := range v {
		binary.LittleEndian.PutUint32(b[i*4:], math.Float32bits(x))
	}
	return b, nil
}
func decodeEmbedding(b []byte, dims int) ([]float32, bool) {
	if dims <= 0 || dims > 65536 || len(b) != dims*4 {
		return nil, false
	}
	v := make([]float32, dims)
	for i := range v {
		v[i] = math.Float32frombits(binary.LittleEndian.Uint32(b[i*4:]))
	}
	_, ok := norm(v)
	return v, ok
}
func cosine(a, b []float32) float64 {
	an, _ := norm(a)
	bn, _ := norm(b)
	var dot float64
	for i := range a {
		dot += float64(a[i]) * float64(b[i])
	}
	return dot / an / bn
}

func allowedWorkbooks(ctx context.Context, db *sql.DB, q c.MemorySearchQuery) (map[string]bool, error) {
	if q.WorkbookID != nil {
		if err := checkWorkbook(ctx, db, q.WorkbookID); err != nil {
			return nil, err
		}
		return map[string]bool{*q.WorkbookID: true}, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT id FROM workbooks WHERE kind='LIVE' AND include_in_stats=1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}
func eligible(e c.MemoryEntry, q c.MemorySearchQuery, workbooks map[string]bool) bool {
	if e.WorkbookID != nil && !workbooks[*e.WorkbookID] {
		return false
	}
	if q.Kind != nil && e.Kind != *q.Kind {
		return false
	}
	if q.Symbol != nil && e.Symbol != "" && !strings.EqualFold(e.Symbol, *q.Symbol) {
		return false
	}
	if e.TradingDay != "" {
		if q.DateFrom != nil && e.TradingDay < *q.DateFrom {
			return false
		}
		if q.DateTo != nil && e.TradingDay > *q.DateTo {
			return false
		}
	}
	return true
}

// Search combines lexical and, when compatible vectors exist, exact cosine
// ranks. External adapters receive only already scoped candidates.
// ErrRerankerDisabled distinguishes an optional disabled provider from an
// applied rerank and from a provider failure.
var ErrRerankerDisabled = errors.New("reranker disabled")

func (e *Engine) Search(ctx context.Context, db *sql.DB, q c.MemorySearchQuery) (c.MemorySearchResponse, error) {
	out := c.MemorySearchResponse{RetrievalMode: "FTS5_LEXICAL"}
	if err := validateQuery(q); err != nil {
		return out, err
	}
	query := strings.TrimSpace(value(q.Q))
	expression := matchExpression(query)
	if expression == "" {
		return out, invalid("q must contain searchable text")
	}
	workbooks, err := allowedWorkbooks(ctx, db, q)
	if err != nil {
		return out, err
	}
	docs, lexical, err := e.candidates(ctx, db, q, workbooks, expression)
	if err != nil {
		return out, err
	}
	queryTokens := map[string]bool{}
	for _, token := range strings.Fields(TokenizeSearch(query)) {
		queryTokens[token] = true
	}
	for i := range lexical {
		d := docs[lexical[i].id].entry
		if (q.Symbol != nil && strings.EqualFold(d.Symbol, *q.Symbol)) || queryTokens[strings.ToLower(d.Symbol)] {
			lexical[i].score += 0.2
		}
		for _, tag := range d.Tags {
			if strings.Contains(strings.ToLower(query), strings.ToLower(tag)) && tag != "" {
				lexical[i].score += 0.1
			}
		}
	}
	rank(lexical)
	combined := lexical
	var model string
	var vectors [][]float32
	if e.embed != nil {
		model, vectors, err = e.embed(ctx, []string{query})
		if err != nil {
			return out, fmt.Errorf("embed query: %w", err)
		}
		if model == "" && vectors == nil {
			e.recordEmbeddingModel("", 0)
		}
	}
	if model != "" || vectors != nil {
		if model == "" || len(vectors) != 1 {
			return out, errors.New("embedder returned invalid query shape")
		}
		queryVector := vectors[0]
		if _, ok := norm(queryVector); !ok {
			return out, errors.New("embedder returned invalid query vector")
		}
		e.recordEmbeddingModel(model, len(queryVector))
		vectorRanks := []ranked{}
		for id, d := range docs {
			if d.entry.EmbeddingModel != model || d.entry.EmbeddingDims != len(queryVector) || d.entry.ContentSHA256 != hash(d.entry.ContentMD) {
				continue
			}
			v, ok := decodeEmbedding(d.blob, d.entry.EmbeddingDims)
			if !ok {
				continue
			}
			vectorRanks = append(vectorRanks, ranked{id, cosine(queryVector, v)})
		}
		if len(vectorRanks) > 0 {
			rank(vectorRanks)
			scores := map[string]float64{}
			for _, list := range [][]ranked{lexical, vectorRanks} {
				for i, r := range list {
					scores[r.id] += 1 / float64(60+i+1)
				}
			}
			combined = nil
			for id, score := range scores {
				combined = append(combined, ranked{id, score})
			}
			rank(combined)
			out.RetrievalMode = "HYBRID_RRF"
		}
	}
	hits := make([]c.MemorySearchHit, 0, len(combined))
	for _, r := range combined {
		v := docs[r.id].entry
		snippet := []rune(v.ContentMD)
		if len(snippet) > 360 {
			snippet = snippet[:360]
		}
		hits = append(hits, c.MemorySearchHit{Entry: v, Score: c.Decimal{Decimal: decimal.NewFromFloat(r.score)}, Snippet: string(snippet)})
	}
	if e.rerank != nil && len(hits) > 0 {
		n := min(20, len(hits))
		input := cloneHits(hits[:n])
		reranked, reason, err := e.rerank(ctx, query, input)
		switch {
		case errors.Is(err, ErrRerankerDisabled):
			// Explicitly disabled: keep lexical/vector order without claiming use.
		case err != nil:
			out.JevDegradedReason = "reranker failed: " + err.Error()
		case reason != "":
			out.JevDegradedReason = reason
		default:
			// Adapters may filter candidates and bound ContentMD to the screened prefix,
			// but must never introduce IDs, rewrite ledger text, or leak unscreened tail items.
			original := map[string]c.MemorySearchHit{}
			for _, h := range hits[:n] {
				original[h.Entry.ID] = h
			}
			ordered := []c.MemorySearchHit{}
			seen := map[string]bool{}
			valid := true
			for _, h := range reranked {
				canonical, ok := original[h.Entry.ID]
				if !ok || seen[h.Entry.ID] {
					valid = false
					break
				}
				if h.Entry.ContentMD != "" && strings.HasPrefix(canonical.Entry.ContentMD, h.Entry.ContentMD) {
					canonical.Entry.ContentMD = h.Entry.ContentMD
				}
				if h.Score.Decimal.IsPositive() || h.Score.Decimal.IsZero() {
					canonical.Score = h.Score
				}
				seen[h.Entry.ID] = true
				ordered = append(ordered, canonical)
			}
			if !valid {
				out.JevDegradedReason = "reranker returned unknown or duplicate candidates"
			} else {
				hits = ordered
				out.JevUsed = true
			}
		}
	}
	start, end := pageBounds(len(hits), q)
	out.Hits = cloneHits(hits[start:end])
	return out, nil
}
func cloneHits(hits []c.MemorySearchHit) []c.MemorySearchHit {
	out := append([]c.MemorySearchHit(nil), hits...)
	for i := range out {
		out[i].Entry.Tags = append(c.List[string](nil), out[i].Entry.Tags...)
		if p := out[i].Entry.WorkbookID; p != nil {
			v := *p
			out[i].Entry.WorkbookID = &v
		}
	}
	return out
}
func (e *Engine) candidates(ctx context.Context, db *sql.DB, q c.MemorySearchQuery, workbooks map[string]bool, expression string) (map[string]document, []ranked, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.refresh(ctx, db, false); err != nil {
		return nil, nil, err
	}
	docs := map[string]document{}
	for id, d := range e.docs {
		if eligible(d.entry, q, workbooks) {
			docs[id] = d
		}
	}
	rows, err := e.index.QueryContext(ctx, `SELECT entry_id,bm25(memory_fts,0,0,0,0,0,3,1) FROM memory_fts WHERE memory_fts MATCH ? ORDER BY bm25(memory_fts,0,0,0,0,0,3,1),entry_id`, expression)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var lexical []ranked
	for rows.Next() {
		var id string
		var score float64
		if err = rows.Scan(&id, &score); err != nil {
			return nil, nil, err
		}
		if _, ok := docs[id]; ok {
			lexical = append(lexical, ranked{id, -score})
		}
	}
	return docs, lexical, rows.Err()
}
func (e *Engine) Status(ctx context.Context, db *sql.DB) (c.MemoryStatus, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	s := c.MemoryStatus{CountsByKind: map[string]int{}, RetrievalMode: "FTS5_LEXICAL"}
	if err := e.refresh(ctx, db, false); err != nil {
		return s, err
	}
	rows, err := db.QueryContext(ctx, `SELECT kind,count(*) FROM memory_entries GROUP BY kind`)
	if err != nil {
		return s, err
	}
	for rows.Next() {
		var k string
		var n int
		if err = rows.Scan(&k, &n); err != nil {
			rows.Close()
			return s, err
		}
		s.CountsByKind[k] = n
		s.EntryCount += n
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return s, err
	}
	models := map[string]bool{}
	for _, d := range e.docs {
		if d.entry.EmbeddingModel != "" && d.entry.ContentSHA256 == hash(d.entry.ContentMD) {
			if _, ok := decodeEmbedding(d.blob, d.entry.EmbeddingDims); ok {
				s.EmbeddingCount++
				models[d.entry.EmbeddingModel] = true
				if e.embed != nil && e.activeModel == d.entry.EmbeddingModel && e.activeDims == d.entry.EmbeddingDims {
					s.RetrievalMode = "HYBRID_RRF"
				}
			}
		}
	}
	if len(models) == 1 {
		for m := range models {
			s.EmbeddingModel = m
		}
	}
	s.IndexedCount = len(e.docs)
	s.IndexReady = e.ready
	if e.activeModel != "" {
		s.EmbeddingModel = e.activeModel
	}
	return s, nil
}
