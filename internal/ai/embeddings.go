package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
)

// Embed returns ("", nil, nil) only when the optional module is disabled.
// Enabled but misconfigured/unreachable providers always return an error.
func Embed(ctx context.Context, database *sql.DB, stateDir string, texts []string) (string, [][]float32, error) {
	s := newService(database, stateDir)
	p, err := loadProvider(ctx, database)
	if err != nil {
		return "", nil, err
	}
	if !p.Embedding.Enabled {
		return "", nil, nil
	}
	vectors, err := s.embed(ctx, p.Embedding, texts)
	if err != nil {
		return "", nil, err
	}
	out := make([][]float32, len(vectors))
	for i, vector := range vectors {
		out[i] = make([]float32, len(vector))
		norm := 0.0
		for j, n := range vector {
			f := float32(n)
			if math.IsInf(float64(f), 0) {
				return "", nil, upstream("Embedding 向量超出 float32 范围")
			}
			out[i][j] = f
			norm = math.Hypot(norm, float64(f))
		}
		if norm == 0 {
			return "", nil, upstream("Embedding 转换后范数为零")
		}
	}
	return p.Embedding.Model, out, nil
}
func (s service) embed(ctx context.Context, e endpointConfig, texts []string) ([][]float64, error) {
	ctx = withTaskPrivacy(ctx)
	if len(texts) == 0 || len(texts) > 128 {
		return nil, upstream("Embedding 输入数量必须为 1..128")
	}
	safe := make([]string, len(texts))
	for i, text := range texts {
		if len(text) > 64<<10 {
			return nil, upstream("Embedding 输入过长")
		}
		var err error
		safe[i], _, err = s.privateInput(ctx, text)
		if err != nil {
			return nil, err
		}
	}
	raw, err := s.endpointPOST(ctx, e.provider("EMBEDDING"), "embeddings", map[string]any{"model": e.Model, "input": safe}, false)
	if err != nil {
		return nil, err
	}
	var response struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &response) != nil || len(response.Data) != len(texts) {
		return nil, upstream("Embedding 返回数量不匹配")
	}
	out := make([][]float64, len(texts))
	dims := 0
	for _, item := range response.Data {
		if item.Index < 0 || item.Index >= len(out) || out[item.Index] != nil || len(item.Embedding) == 0 || len(item.Embedding) > 65536 {
			return nil, upstream("Embedding 向量索引或维度无效")
		}
		if dims == 0 {
			dims = len(item.Embedding)
		}
		if dims != len(item.Embedding) {
			return nil, upstream("Embedding 向量维度不一致")
		}
		norm := 0.0
		for _, n := range item.Embedding {
			if math.IsNaN(n) || math.IsInf(n, 0) {
				return nil, upstream("Embedding 向量包含非有限值")
			}
			norm = math.Hypot(norm, n)
		}
		if norm <= 0 || math.IsInf(norm, 0) {
			return nil, upstream("Embedding 向量范数无效")
		}
		out[item.Index] = item.Embedding
	}
	return out, nil
}
