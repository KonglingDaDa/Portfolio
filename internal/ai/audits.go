package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"portfolio/internal/analytics"
	c "portfolio/internal/contracts"
)

// Consume existing local aggregation routes so the AI evidence cannot drift
// from the UI's decimal ledger calculations. This never performs network I/O.
type evidenceResponse struct {
	header http.Header
	body   bytes.Buffer
	status int
}

func (w *evidenceResponse) Header() http.Header { return w.header }
func (w *evidenceResponse) WriteHeader(status int) {
	if w.status == 0 {
		w.status = status
	}
}
func (w *evidenceResponse) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = 200
	}
	return w.body.Write(b)
}
func localEvidence(ctx context.Context, mux *http.ServeMux, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", path, nil)
	if err != nil {
		return err
	}
	w := &evidenceResponse{header: http.Header{}}
	mux.ServeHTTP(w, req)
	if w.status != 200 {
		var failure c.ErrorResponse
		if json.Unmarshal(w.body.Bytes(), &failure) == nil {
			return &gatewayError{w.status, failure.Error.Code, failure.Error.Message}
		}
		return fmt.Errorf("evidence aggregation failed: %d", w.status)
	}
	return json.Unmarshal(w.body.Bytes(), out)
}
func queryOf(input any) (url.Values, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	var values map[string]any
	if err = json.Unmarshal(raw, &values); err != nil {
		return nil, err
	}
	q := url.Values{}
	for k, v := range values {
		if text, ok := v.(string); ok {
			q.Set(k, text)
		}
	}
	return q, nil
}
func (s service) auditAnalytics(w http.ResponseWriter, r *http.Request) {
	var in c.AnalyticsAuditRequest
	if c.DecodeJSON(w, r, &in, 8192) != nil {
		badRequest(w, "统计筛选条件无效")
		return
	}
	mux := http.NewServeMux()
	analytics.RegisterRoutes(mux, s.database, s.stateDir)
	q, err := queryOf(in.AnalyticsFilter)
	if err != nil {
		aiError(w, r, err)
		return
	}
	q.Set("unit", "R")
	var overview c.Overview
	if err = localEvidence(r.Context(), mux, c.APIPrefix+"/analytics/overview?"+q.Encode(), &overview); err != nil {
		aiError(w, r, err)
		return
	}
	state := map[string]any{"overview": overview.KPIs, "unit": "R"}
	// Five views: setup, execution adherence, session, holding duration, direction.
	for _, dim := range []string{"SETUP", "ADHERENCE", "SESSION", "HOLD_DURATION", "DIRECTION"} {
		q.Set("dimension", dim)
		var breakdown any
		if err = localEvidence(r.Context(), mux, c.APIPrefix+"/analytics/breakdown?"+q.Encode(), &breakdown); err != nil {
			aiError(w, r, err)
			return
		}
		state[strings.ToLower(dim)] = breakdown
	}
	if in.UseExternalSearch != nil && *in.UseExternalSearch {
		sources, err := s.auditSearch(r.Context(), in.DateTo, "trading execution discipline")
		if err != nil {
			aiError(w, r, err)
			return
		}
		state["external_sources"] = sources
	}
	state, err = explicitRMetrics(state)
	if err != nil {
		aiError(w, r, err)
		return
	}
	var out c.AnalyticsAuditResponse
	prompt, err := s.playbookPrompt(r.Context(), `只用数据库统计检查五个复盘维度：形态、纪律执行、交易时段、持仓时长、方向。不得推断因果；样本稀少、R 缺失须明说。比较聚合比率而非金额，不给买卖建议。返回 {"summary":"","findings":[{"title":"","detail":""}],"lessons":[{"title":"","action":"可核验的记录或复盘动作"}],"insufficient_evidence":false}。没有逐笔 ID 时不得输出 trade_id。`)
	if err != nil {
		aiError(w, r, err)
		return
	}
	p, raw, zen, err := s.generate(r.Context(), prompt, state, &out)
	if err != nil {
		aiError(w, r, err)
		return
	}
	out.ZenRedacted = zen
	out.InsufficientEvidence = out.InsufficientEvidence || overview.KPIs.TradeCount < 5
	if !validAudit(out.Summary, out.Findings) || !unlinkedLessons(out.Lessons) {
		aiError(w, r, upstream("统计体检字段无效"))
		return
	}
	out.RunID, err = s.persistRun(r.Context(), "ANALYTICS", p.Model, raw, zen, out, nil)
	if err != nil {
		aiError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}
func (s service) auditSearch(ctx context.Context, to *string, query string) ([]c.ExternalContextItem, error) {
	day := time.Now().Format(time.DateOnly)
	if to != nil {
		day = *to
	}
	p, err := loadProvider(ctx, s.database)
	if err != nil {
		return nil, err
	}
	if !p.Search.Enabled {
		return nil, unavailable("联网搜索未启用")
	}
	return s.search(ctx, p.Search, query, day, p)
}
func (s service) auditStocks(w http.ResponseWriter, r *http.Request) {
	var in c.StockAuditRequest
	if c.DecodeJSON(w, r, &in, 8192) != nil {
		badRequest(w, "股票筛选条件无效")
		return
	}
	state, insufficient, err := s.stockEvidence(r.Context(), in.StockFilter)
	if err != nil {
		assistantError(w, r, err)
		return
	}
	var sources []c.ExternalContextItem
	if in.UseExternalSearch != nil && *in.UseExternalSearch {
		sources, err = s.auditSearch(r.Context(), in.DateTo, "portfolio record keeping and diversification")
		if err != nil {
			aiError(w, r, err)
			return
		}
		state["external_sources"] = sources
	}
	var out c.StockAuditResponse
	p, raw, zen, err := s.generate(r.Context(), `只检查当前组合记录与用户已设规则是否一致：集中度阈值、缺少止损/目标计划、现金比例偏离设置、缺失或陈旧行情。不得提出买卖、仓位调整或价格预测，不把未填计划推断为已违反交易规则。返回 {"summary":"","findings":[{"title":"","detail":""}],"insufficient_evidence":false}。缺少持仓、报价或阈值应明确证据不足。`, state, &out)
	if err != nil {
		aiError(w, r, err)
		return
	}
	if !validAudit(out.Summary, out.Findings) {
		aiError(w, r, upstream("组合体检字段无效"))
		return
	}
	out.ZenRedacted = zen
	out.ExternalSources = sources
	out.InsufficientEvidence = out.InsufficientEvidence || insufficient
	out.RunID, err = s.persistRun(r.Context(), "STOCKS", p.Model, raw, zen, out, nil)
	if err != nil {
		aiError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}
func validAudit(summary string, findings []c.ReviewItem) bool {
	if strings.TrimSpace(summary) == "" {
		return false
	}
	for _, item := range findings {
		if item.Title == "" || item.Detail == "" || item.TradeID != nil {
			return false
		}
	}
	return true
}
func unlinkedLessons(items []c.Lesson) bool {
	for _, item := range items {
		if item.Title == "" || item.Action == "" || item.TradeID != nil {
			return false
		}
	}
	return true
}
func validTimezone(zone string) bool {
	_, err := time.LoadLocation(zone)
	return zone != "" && zone != "Local" && err == nil
}

func explicitRMetrics(state map[string]any) (map[string]any, error) {
	raw, err := json.Marshal(state)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err = json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	names := map[string]string{"net_pnl": "realized_r", "avg_win": "avg_win_r", "avg_loss": "avg_loss_r", "expectancy": "expectancy_r", "max_drawdown": "max_drawdown_r"}
	var walk func(any)
	walk = func(x any) {
		switch v := x.(type) {
		case map[string]any:
			for key, a := range v {
				walk(a)
				if name, ok := names[key]; ok {
					v[name] = a
					delete(v, key)
				}
			}
		case []any:
			for _, a := range v {
				walk(a)
			}
		}
	}
	walk(out)
	return out, nil
}

var csvNumeric = regexp.MustCompile(`^[+-]?[0-9,.]+$`)

func sampleShape(cell string) string {
	cell = strings.TrimSpace(cell)
	if cell == "" {
		return "EMPTY"
	}
	if strings.Contains(cell, "$") || strings.Contains(strings.ToUpper(cell), "USD") {
		return "CURRENCY"
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02 15:04:05", time.DateOnly, "01/02/2006", "02/01/2006"} {
		if _, err := time.Parse(layout, cell); err == nil {
			return "DATE_FORMAT:" + layout
		}
	}
	if csvNumeric.MatchString(cell) {
		return "DECIMAL"
	}
	switch strings.ToUpper(cell) {
	case "BUY", "SELL", "LONG", "SHORT", "DIVIDEND", "DEPOSIT", "WITHDRAWAL":
		return strings.ToUpper(cell)
	}
	return "TEXT"
}
