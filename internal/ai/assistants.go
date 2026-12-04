package ai

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	c "portfolio/internal/contracts"
)

const draftPrompt = `你是交易记录审阅助手。只复盘已发生的行为，不提出买卖建议。只用证据中的 trade_id、revision 和行为事实，不能因盈亏倒推心理状态或行情。持仓时间、方向、止损是否记录是物理事实，缺乏盘面时不能臆造形态或信号质量。给出可供用户确认的中文笔记与经验总结，绝不直接改账本。金额及 R 只能引用证据。jev_judgments 按 trade_id 提供闭合词库候选；缺乏对应 has_*_evidence 支持时不得把 Choice 猜测当事实，候选不能覆盖已记录的行为证据。返回 {"trade_drafts":[{"trade_id":"已知ID","evidence":"实际记录证据","insufficient_evidence":false,"notes_md":"深度心得","lesson_summary_md":"下次复盘的可核验动作","setup_tags":[],"mistake_tags":[],"grade":"NONE","plan_adherence":"UNRATED"}]}，每个输入交易恰好一条。`

func (s service) generate(ctx context.Context, prompt string, input any, out any) (provider, []byte, bool, error) {
	ctx = withTaskPrivacy(ctx)
	p, err := s.resolve(ctx)
	if err != nil {
		return p, nil, false, err
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return p, nil, false, err
	}
	zen, err := s.zenMode(ctx)
	if err != nil {
		return p, nil, false, err
	}
	content, err := s.complete(ctx, p, prompt, string(raw), true, 0)
	if err != nil {
		return p, raw, zen, err
	}
	nowZen, err := s.zenMode(ctx)
	if err != nil {
		return p, raw, zen, err
	}
	zen = zen || nowZen
	checked, err := verifyNarrativeNumbers([]byte(content), raw, zen)
	if err != nil {
		return p, raw, zen, err
	}
	if err = decodeStrict(checked, out); err != nil {
		return p, raw, zen, upstream("模型返回不符合字段契约的 JSON")
	}
	return p, raw, zen, nil
}
func (s service) tradeEvidence(ctx context.Context, ids []string) ([]map[string]any, error) {
	result := []map[string]any{}
	seen := map[string]bool{}
	for _, id := range ids {
		if strings.TrimSpace(id) == "" || len(id) > 256 || seen[id] {
			return nil, &configInputError{"交易 ID 为空、重复或过长"}
		}
		seen[id] = true
		var raw string
		err := s.database.QueryRowContext(ctx, `SELECT json_object('id',t.id,'revision',COALESCE(m.revision,1),'workbook_id',t.workbook_id,'trading_day',t.trading_day,'symbol',t.symbol,'direction',t.direction,'trade_style',t.trade_style,'close_outcome',COALESCE(oc.close_outcome,''),'net_pnl',t.net_pnl,'gross_pnl',t.gross_pnl,'initial_risk_1r',t.initial_risk_1r,'realized_r',t.realized_r,'planned_r',t.planned_r,'mae_r',t.mae_r,'mfe_r',t.mfe_r,'avg_entry_price',t.avg_entry_price,'avg_exit_price',t.avg_exit_price,'total_qty',t.total_qty,'hold_minutes',CASE WHEN t.closed_at IS NOT NULL THEN round((julianday(t.closed_at)-julianday(t.opened_at))*1440,2) END,'has_stop',t.initial_stop_price IS NOT NULL,'has_target',t.target_price IS NOT NULL,'setup_tags',json(t.setup_tags_json),'mistake_tags',json(t.mistake_tags_json),'plan_adherence',t.plan_adherence,'grade',t.grade,'notes_md',t.notes_md,'lesson_summary_md',COALESCE(m.lesson_summary_md,''),'signal_bar_quality',COALESCE(m.signal_bar_quality,''),'entry_order_type',COALESCE(m.entry_order_type,''),'open_type',COALESCE(m.open_type,''),'ref_aligned',COALESCE(m.ref_aligned,0)) FROM trades t LEFT JOIN trade_review_meta m ON m.trade_id=t.id LEFT JOIN trade_close_outcomes oc ON oc.trade_id=t.id WHERE t.id=?`, id).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errMissingWorkbook
		}
		if err != nil {
			return nil, err
		}
		var item map[string]any
		if err = json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, nil
}
func (s service) makeDrafts(ctx context.Context, ids []string, external *bool) (c.BatchSuggestTradesResponse, error) {
	ctx = withTaskPrivacy(ctx)
	out := c.BatchSuggestTradesResponse{}
	evidence, err := s.tradeEvidence(ctx, ids)
	if err != nil {
		return out, err
	}
	state := map[string]any{"trades": evidence}
	if external != nil && *external {
		p, err := loadProvider(ctx, s.database)
		if err != nil {
			return out, err
		}
		if !p.Search.Enabled {
			return out, unavailable("联网搜索未启用")
		}
		sources := []c.ExternalContextItem{}
		seen := map[string]bool{}
		for _, e := range evidence {
			day := e["trading_day"].(string)
			if !seen[day] {
				seen[day] = true
				if len(seen) > 8 {
					return out, &configInputError{"联网批量建议最多覆盖八个交易日"}
				}
				items, err := s.search(ctx, p.Search, "market events "+day, day)
				if err != nil {
					return out, err
				}
				sources = append(sources, items...)
			}
		}
		state["external_sources"] = sources
	}
	judgments, used, degraded := s.tradeTagJudgments(ctx, evidence)
	if used {
		state["jev_judgments"] = judgments
	} else {
		state["local_rule"] = "只有明确记录的计划偏离可认定为偏离；缺失盘面、止损、行为说明时标注证据不足"
	}
	prompt, err := s.playbookPrompt(ctx, draftPrompt)
	if err != nil {
		return out, err
	}
	p, raw, zen, err := s.generate(ctx, prompt, state, &out)
	if err != nil {
		return out, err
	}
	known := map[string]bool{}
	for _, id := range ids {
		known[id] = true
	}
	if len(out.TradeDrafts) != len(ids) {
		return out, upstream("交易草稿数量不匹配")
	}
	if err = s.validateDrafts(ctx, out.TradeDrafts, known); err != nil {
		return out, err
	}
	if err = guardDraftRevisions(out.TradeDrafts, raw); err != nil {
		return out, err
	}
	out.ZenRedacted = zen
	out.JevUsed = used
	out.JevDegradedReason = degraded
	out.RunID, err = s.persistRun(ctx, "TRADES", p.Model, raw, zen, out, nil)
	return out, err
}

// ExpectedRevision must remain the revision actually seen by the model, not
// a newer value read after generation. Reject a concurrently edited record.
func guardDraftRevisions(drafts []c.TradeAIDraft, raw []byte) error {
	var ev struct {
		Trades []struct {
			ID       string `json:"id"`
			Revision int    `json:"revision"`
		} `json:"trades"`
	}
	if err := json.Unmarshal(raw, &ev); err != nil {
		return err
	}
	versions := map[string]int{}
	for _, t := range ev.Trades {
		versions[t.ID] = t.Revision
	}
	for _, d := range drafts {
		if d.ExpectedRevision == nil || versions[d.TradeID] != *d.ExpectedRevision {
			return &gatewayError{http.StatusConflict, c.CodeConflict, "生成期间交易已更新，请重新生成草稿"}
		}
	}
	return nil
}
func assistantError(w http.ResponseWriter, r *http.Request, err error) {
	var invalid *configInputError
	switch {
	case errors.Is(err, errMissingWorkbook):
		c.WriteError(w, 404, c.CodeNotFound, "交易不存在")
	case errors.As(err, &invalid):
		badRequest(w, err.Error())
	default:
		aiError(w, r, err)
	}
}
func (s service) diagnoseTrade(w http.ResponseWriter, r *http.Request) {
	var in c.DiagnoseTradeRequest
	if c.DecodeJSON(w, r, &in, 4096) != nil || strings.TrimSpace(in.TradeID) == "" {
		badRequest(w, "请提供 trade_id")
		return
	}
	out, err := s.makeDrafts(r.Context(), []string{in.TradeID}, in.UseExternalSearch)
	if err != nil {
		assistantError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out.TradeDrafts[0])
}
func (s service) batchSuggestTrades(w http.ResponseWriter, r *http.Request) {
	var in c.BatchSuggestTradesRequest
	if c.DecodeJSON(w, r, &in, 64<<10) != nil || len(in.TradeIDs) == 0 || len(in.TradeIDs) > 100 {
		badRequest(w, "trade_ids 必须包含 1..100 条交易")
		return
	}
	out, err := s.makeDrafts(r.Context(), in.TradeIDs, in.UseExternalSearch)
	if err != nil {
		assistantError(w, r, err)
		return
	}
	c.WriteJSON(w, 200, out)
}
func (s service) suggestCSVMapping(w http.ResponseWriter, r *http.Request) {
	var in c.CSVMappingSuggestRequest
	if c.DecodeJSON(w, r, &in, 128<<10) != nil || len(in.Headers) == 0 || len(in.Headers) > 100 || len(in.SampleRows) > 10 || (in.Domain != c.ImportDomainIntraday && in.Domain != c.ImportDomainStock) {
		badRequest(w, "需要 INTRADAY/STOCK、1..100 列与最多十行样本")
		return
	}
	// Mapping requires formats, never actual account identifiers, size or money.
	rows := make([][]string, len(in.SampleRows))
	for i, row := range in.SampleRows {
		if len(row) != len(in.Headers) {
			badRequest(w, "样本列数必须与表头一致")
			return
		}
		rows[i] = make([]string, len(row))
		for j, cell := range row {
			rows[i][j] = sampleShape(cell)
		}
	}
	state := map[string]any{"domain": in.Domain, "headers": in.Headers, "sample_rows": rows}
	var out c.CSVMappingSuggestResponse
	_, _, zen, err := s.generate(r.Context(), `根据脱敏表头和格式样本提出 CSV 映射。JSON: {"column_mapping":{"目标字段":"原表头"},"date_time_zone":"可省略 IANA 时区","warnings":[]}。不确定时区必须省略并警告，不能凭空假设。INTRADAY 字段可用 symbol,executed_at,date,action,qty,price,fee,account,status,note,entry_time,exit_time,entry_price,exit_price,buy_time,sell_time,buy_price,sell_price；STOCK 可用 symbol,activity_type,occurred_at,qty,price,fee,net_amount,split_ratio,notes_md。样本全部为格式标记，不能用于推断账户身份。`, state, &out)
	if err != nil {
		aiError(w, r, err)
		return
	}
	valid := map[string]bool{}
	fields := "symbol executed_at date action qty price fee account status note entry_time exit_time entry_price exit_price buy_time sell_time buy_price sell_price"
	if in.Domain == c.ImportDomainStock {
		fields = "symbol activity_type occurred_at qty price fee net_amount split_ratio notes_md"
	}
	for _, f := range strings.Fields(fields) {
		valid[f] = true
	}
	headers := map[string]bool{}
	for _, h := range in.Headers {
		headers[h] = true
	}
	for field, header := range out.ColumnMapping {
		if !valid[field] || !headers[header] {
			aiError(w, r, upstream("模型返回未知表头或映射字段"))
			return
		}
	}
	if out.ColumnMapping == nil {
		out.ColumnMapping = map[string]string{}
	}
	if out.DateTimeZone != nil && !validTimezone(*out.DateTimeZone) {
		aiError(w, r, upstream("模型返回无效时区"))
		return
	}
	out.ZenRedacted = zen
	c.WriteJSON(w, 200, out)
}
func (s service) extractPatternCard(w http.ResponseWriter, r *http.Request) {
	var in c.ExtractPatternCardRequest
	if c.DecodeJSON(w, r, &in, 128<<10) != nil || (strings.TrimSpace(in.Text) == "" && (in.AttachmentID == nil || strings.TrimSpace(*in.AttachmentID) == "")) || len(in.Text) > 64<<10 {
		badRequest(w, "请提供最多 64 KiB 读书原文")
		return
	}
	var out c.ExtractPatternCardResponse
	const prompt = `将原文或图中信息拆成结构化读书卡片，仅总结提供的材料，不推导交易建议。返回 {"cards":[{"title":"","category":"","summary":"","book_name":"","chapter_ref":"","print_page":"","pdf_page":"","is_book_explicit":false,"attachment_id":null}],"warnings":[]}。缺失来源、页码、作者明确性必须留空或 false，不能编造。最多 20 张卡片。`
	var zen bool
	var err error
	attID := ""
	if in.AttachmentID != nil {
		attID = strings.TrimSpace(*in.AttachmentID)
	}
	if attID != "" {
		zen, err = s.generateImage(r.Context(), prompt, in, attID, &out)
	} else {
		_, _, zen, err = s.generate(r.Context(), prompt, in, &out)
	}
	if err != nil {
		aiError(w, r, err)
		return
	}
	if len(out.Cards) > 20 {
		aiError(w, r, upstream("形态卡片数量过多"))
		return
	}
	for i := range out.Cards {
		card := &out.Cards[i]
		if strings.TrimSpace(card.Title) == "" || strings.TrimSpace(card.Summary) == "" {
			aiError(w, r, upstream("形态卡片缺少标题或摘要"))
			return
		}
		card.AttachmentID = nil
		if attID != "" {
			card.AttachmentID = &attID
		}
		if in.BookName != nil {
			card.BookName = *in.BookName
		} else {
			card.BookName = ""
		}
		if in.ChapterRef != nil {
			card.ChapterRef = *in.ChapterRef
		} else {
			card.ChapterRef = ""
		}
	}
	out.ZenRedacted = zen
	c.WriteJSON(w, 200, out)
}
