package ai

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	c "portfolio/internal/contracts"
	"portfolio/internal/memory"
)

func (s service) enrichDay(ctx context.Context, in c.DiagnoseDayRequest, input []byte, p provider) ([]byte, int, []c.ExternalContextItem, error) {
	var ev map[string]any
	if err := json.Unmarshal(input, &ev); err != nil {
		return nil, 0, nil, err
	}
	// Only prior trading days, bounded to the latest 20 observed days. Review
	// rules remain evidence; no model ever gets to alter accepted records.
	rows, err := s.database.QueryContext(ctx, `SELECT t.trading_day,t.realized_r,t.plan_adherence,t.mistake_tags_json,t.grade
 FROM trades t WHERE t.workbook_id=? AND t.trading_day IN
 (SELECT DISTINCT trading_day FROM trades WHERE workbook_id=? AND trading_day<? ORDER BY trading_day DESC LIMIT 20)
 ORDER BY t.trading_day DESC,t.opened_at DESC LIMIT 2000`, in.WorkbookID, in.WorkbookID, in.TradingDay)
	if err != nil {
		return nil, 0, nil, err
	}
	history := []map[string]any{}
	for rows.Next() {
		var day, plan, tags, grade string
		var realized sql.NullString
		if err = rows.Scan(&day, &realized, &plan, &tags, &grade); err != nil {
			rows.Close()
			return nil, 0, nil, err
		}
		var r any
		if realized.Valid {
			r = realized.String
		}
		history = append(history, map[string]any{"trading_day": day, "realized_r": r, "plan_adherence": plan, "mistake_tags": json.RawMessage(tags), "grade": grade})
	}
	err = errors.Join(rows.Err(), rows.Close())
	if err != nil {
		return nil, 0, nil, err
	}
	ev["prior_20_days"] = history
	rows, err = s.database.QueryContext(ctx, `SELECT d.trading_day,d.lessons_json,COALESCE(m.ai_provenance_json,'{}') FROM daily_reviews d LEFT JOIN daily_review_meta m USING(workbook_id,trading_day) WHERE d.workbook_id=? AND d.trading_day<? ORDER BY d.trading_day DESC LIMIT 20`, in.WorkbookID, in.TradingDay)
	if err != nil {
		return nil, 0, nil, err
	}
	lessons := []map[string]any{}
	for rows.Next() {
		var day, raw, provenanceJSON string
		if err = rows.Scan(&day, &raw, &provenanceJSON); err != nil {
			rows.Close()
			return nil, 0, nil, err
		}
		var items []c.Lesson
		var provenance map[string]c.AIProvenanceEntry
		if err = json.Unmarshal([]byte(raw), &items); err == nil {
			err = json.Unmarshal([]byte(provenanceJSON), &provenance)
		}
		if err != nil {
			rows.Close()
			return nil, 0, nil, err
		}
		lessons = append(lessons, map[string]any{"trading_day": day, "lessons": memory.ConfirmedLessons(items, provenance)})
	}
	err = errors.Join(rows.Err(), rows.Close())
	if err != nil {
		return nil, 0, nil, err
	}
	ev["prior_commitments"] = lessons
	rows, err = s.database.QueryContext(ctx, "SELECT id,title,category,summary FROM pattern_cards ORDER BY id LIMIT 200")
	if err != nil {
		return nil, 0, nil, err
	}
	cards := []map[string]string{}
	for rows.Next() {
		var id, title, category, summary string
		if err = rows.Scan(&id, &title, &category, &summary); err != nil {
			rows.Close()
			return nil, 0, nil, err
		}
		cards = append(cards, map[string]string{"id": id, "title": title, "category": category, "summary": summary})
	}
	err = errors.Join(rows.Err(), rows.Close())
	if err != nil {
		return nil, 0, nil, err
	}
	ev["pattern_cards"] = cards
	hits := 0
	retrievalMode := "SQL_TRENDS"
	if s.history != nil {
		bundle, err := s.history(ctx, in)
		if err != nil {
			return nil, 0, nil, err
		}
		hits = bundle.MemoryHitCount
		if bundle.RetrievalMode != "" {
			retrievalMode = bundle.RetrievalMode
		} else if hits > 0 {
			retrievalMode = "HISTORY_CONTEXT"
		}
		ev["memory"] = bundle.Payload
		ev["coach_context"] = bundle.CoachContext
		ev["history_metadata"] = map[string]any{"retrieval_mode": bundle.RetrievalMode, "jev_used": bundle.JevUsed, "jev_degraded_reason": bundle.JevDegradedReason}
	}
	observeStream(ctx, c.AIStreamKindTool, fmt.Sprintf("检索本地记忆库与近 20 日纪律趋势（%s，命中 %d 条）…\n", retrievalMode, hits))
	if s.macro != nil {
		events, err := s.macro(ctx, in.TradingDay)
		if err != nil {
			return nil, 0, nil, err
		}
		safe := []c.MacroEvent{}
		for _, event := range events {
			if event.Date == in.TradingDay {
				safe = append(safe, event)
			}
		}
		ev["macro_events"] = safe
	}
	sources := []c.ExternalContextItem{}
	if in.UseExternalSearch != nil && *in.UseExternalSearch {
		if !p.Search.Enabled {
			return nil, 0, nil, unavailable("联网搜索未启用")
		}
		sources, err = s.search(ctx, p.Search, "market events "+in.TradingDay, in.TradingDay, p)
		if err != nil {
			return nil, 0, nil, err
		}
		observeStream(ctx, c.AIStreamKindTool, fmt.Sprintf("调用 %s 受控白名单联网搜索（返回 %d 条收盘前资料）…\n", p.Search.Provider, len(sources)))
		ev["external_sources"] = sources
	}
	if s.marketSummary != nil {
		var symbols []string
		if trades, ok := ev["trades"].([]any); ok {
			seen := map[string]bool{}
			for _, entry := range trades {
				if trade, ok := entry.(map[string]any); ok {
					if symbol, ok := trade["symbol"].(string); ok && symbol != "" && !seen[symbol] {
						seen[symbol] = true
						symbols = append(symbols, symbol)
					}
				}
			}
		}
		bars, err := s.marketSummary(ctx, in.WorkbookID, in.TradingDay, symbols)
		if err != nil {
			return nil, 0, nil, err
		}
		ev["market_session_bars"] = bars
	}
	ev["section"] = in.Section
	raw, err := json.Marshal(ev)
	if len(raw) > 1<<20 {
		return nil, 0, nil, errDayTooLarge
	}
	return raw, hits, sources, err
}
func newRunID() string               { var id [16]byte; rand.Read(id[:]); return fmt.Sprintf("ai_%x", id[:]) }
func evidenceHash(raw []byte) string { return fmt.Sprintf("%x", sha256.Sum256(raw)) }
func dayInputHash(raw []byte) string {
	var input map[string]any
	if json.Unmarshal(raw, &input) != nil {
		return evidenceHash(raw)
	}
	delete(input, "section")
	delete(input, "jev_judgments")
	b, err := json.Marshal(input)
	if err != nil {
		return evidenceHash(raw)
	}
	return evidenceHash(b)
}
func (s service) saveDayRun(ctx context.Context, in c.DiagnoseDayRequest, section c.DiagnoseSection, model string, evidence []byte, out *c.DiagnoseDayResponse) (err error) {
	ctx = withTaskPrivacy(ctx)
	tx, err := s.database.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Lock order is database writer -> task privacy, never the reverse.
	// A privacy upgrade remains free to finish while we wait for the connection
	// or SQLite writer; the snapshot below therefore includes that upgrade.
	if _, err = tx.ExecContext(ctx, "UPDATE app_settings SET value_json=value_json WHERE key='ai_config'"); err != nil {
		return err
	}
	return withTaskPrivacyCommit(ctx, out.ZenRedacted, func(zen bool) error {
		// Rollback on any error before the privacy callback releases its lock.
		defer tx.Rollback()
		// This same snapshot governs chapter selection, merge, redaction, flags and
		// commit. A concurrent upgrade is ordered either before this entire write
		// or after its commit/rollback, never halfway through it.
		out.ZenRedacted = zen
		hash := out.EvidenceHash
		if hash == "" {
			hash = evidenceHash(evidence)
		}
		if section != c.DiagnoseSectionAll {
			var raw, previousHash string
			err = tx.QueryRowContext(ctx, `SELECT output_json,evidence_hash FROM ai_runs WHERE workbook_id=? AND trading_day=? AND scope='DAY_DIAGNOSIS' AND zen_redacted=? ORDER BY created_at DESC,rowid DESC LIMIT 1`, in.WorkbookID, in.TradingDay, out.ZenRedacted).Scan(&raw, &previousHash)
			previous := c.DiagnoseDayResponse{MarketPhasesInsufficientEvidence: true}
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && previousHash == hash {
				if err = json.Unmarshal([]byte(raw), &previous); err != nil {
					return err
				}
			}
			switch section {
			case c.DiagnoseSectionOverviewConclusion:
				out.ExecutionNotes = previous.ExecutionNotes
				out.TradeDrafts = previous.TradeDrafts
			case c.DiagnoseSectionExecutionDiscipline:
				previous.ExecutionNotes = out.ExecutionNotes
				copyRunMetadata(&previous, *out)
				*out = previous
			case c.DiagnoseSectionKeyTrades:
				previous.TradeDrafts = out.TradeDrafts
				copyRunMetadata(&previous, *out)
				*out = previous
			}
		}
		out.RunID = newRunID()
		out.EvidenceHash = hash
		raw, err := json.Marshal(out)
		if err != nil {
			return err
		}
		if zen {
			// Sanitize the entire merged output under the same commit snapshot,
			// including any retained chapter, and return exactly what is persisted.
			raw, err = verifyNarrativeNumbers(raw, evidence, true)
			if err != nil {
				return err
			}
			if err = json.Unmarshal(raw, out); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO ai_runs(id,scope,workbook_id,trading_day,model,prompt_version,evidence_hash,zen_redacted,output_json) VALUES (?,'DAY_DIAGNOSIS',?,?,?,'v2',?,?,?)`, out.RunID, in.WorkbookID, in.TradingDay, model, hash, out.ZenRedacted, string(raw))
		if err != nil {
			return err
		}
		return tx.Commit()
	})
}
func copyRunMetadata(dst *c.DiagnoseDayResponse, src c.DiagnoseDayResponse) {
	dst.ZenRedacted = src.ZenRedacted
	dst.JevUsed = src.JevUsed
	dst.JevDegradedReason = src.JevDegradedReason
	dst.RetrievalMode = src.RetrievalMode
	dst.MemoryHitCount = src.MemoryHitCount
	dst.ExternalSources = src.ExternalSources
}
func (s service) persistRun(ctx context.Context, scope, model string, evidence []byte, zen bool, out any, tradeID *string) (string, error) {
	id := newRunID()
	raw, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	var object map[string]any
	if err = json.Unmarshal(raw, &object); err != nil {
		return "", err
	}
	object["run_id"] = id
	raw, err = json.Marshal(object)
	if err != nil {
		return "", err
	}
	_, err = s.database.ExecContext(ctx, `INSERT INTO ai_runs(id,scope,trade_id,model,evidence_hash,zen_redacted,output_json) VALUES (?,?,?,?,?,?,?)`, id, scope, tradeID, model, evidenceHash(evidence), zen, string(raw))
	return id, err
}
func (s service) validatePatterns(ctx context.Context, ids []string) error {
	for _, id := range ids {
		var exists bool
		if err := s.database.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM pattern_cards WHERE id=?)", id).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return upstream("模型返回未知形态卡片 ID")
		}
	}
	return nil
}
func (s service) validateDrafts(ctx context.Context, drafts []c.TradeAIDraft, ids map[string]bool) error {
	seen := map[string]bool{}
	for i := range drafts {
		d := &drafts[i]
		if !ids[d.TradeID] || seen[d.TradeID] {
			return upstream("模型返回未知或重复交易 ID")
		}
		seen[d.TradeID] = true
		if strings.TrimSpace(d.Evidence) == "" {
			return upstream("交易草稿缺少证据")
		}
		var revision int
		if err := s.database.QueryRowContext(ctx, "SELECT COALESCE((SELECT revision FROM trade_review_meta WHERE trade_id=t.id),1) FROM trades t WHERE id=?", d.TradeID).Scan(&revision); err != nil {
			return err
		}
		d.ExpectedRevision = &revision
		if d.Grade != nil && *d.Grade != c.GradeA && *d.Grade != c.GradeB && *d.Grade != c.GradeC && *d.Grade != c.GradeF && *d.Grade != c.GradeNone {
			return upstream("交易评级无效")
		}
		if d.PlanAdherence != nil && *d.PlanAdherence != c.PlanAdherenceOnPlan && *d.PlanAdherence != c.PlanAdherencePartial && *d.PlanAdherence != c.PlanAdherenceOffPlan && *d.PlanAdherence != c.PlanAdherenceUnrated {
			return upstream("执行评级无效")
		}
		if d.RefAligned != nil && (*d.RefAligned < -1 || *d.RefAligned > 1) {
			return upstream("参考对齐标记无效")
		}
		if d.TradeStyle != nil && *d.TradeStyle != c.TradeStyleSwing && *d.TradeStyle != c.TradeStyleScalp {
			return upstream("交易风格无效")
		}
	}
	return nil
}
