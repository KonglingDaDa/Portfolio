import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { TradeDetail } from '../../src/contracts/types';

type MessagePart = { type: string; text?: string; image_url?: { url: string } };
interface WireBody {
  model: string; max_tokens: number; query: string; need_content: boolean;
  messages?: { role: string; content: string | MessagePart[] }[];
  questions: Record<string, { type: string; criteria: Record<string, string> }>;
}
interface UpstreamBody {
  model: string; max_tokens: number; query: string; need_content: boolean;
  messages: { role: string; content: string }[];
  questions: Record<string, { type: string; criteria: Record<string, string> }>;
}
interface CapturedRequest { path: string | undefined; raw: string; body: UpstreamBody; auth: string; section: string | undefined; hasVisionImage?: boolean }
export interface DayGate { markStarted(section: string): void; waitRelease(): Promise<void>; release(): void }
interface Evidence { trades: TradeDetail[]; trading_day?: string }


export async function createMockAI() {
// Only the external AI boundary is simulated. Browser -> Go -> SQLite -> HTTP stays real.
const upstreamRequests: CapturedRequest[] = [], upstreamErrors: string[] = [];
const reasoningSentinel = 'PRIVATE_REASONING_MUST_NEVER_RENDER';
let chapterGate: null | ((section: string) => Promise<void>) = null;
const sseDayGates = new Map<string, DayGate>();
const mockAI = createServer(async (request, response) => {
  try {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const wire = JSON.parse(raw) as WireBody;
    let hasVisionImage = false;
    const normalizedMessages = (wire.messages ?? []).map((m) => {
      if (typeof m.content === 'string') return { role: m.role, content: m.content };
      const textPart = m.content.find((p) => p.type === 'text');
      const imgPart = m.content.find((p) => p.type === 'image_url');
      assert.ok(textPart?.text !== undefined && imgPart?.image_url?.url.startsWith('data:image/'), 'vision call requires text + data:image/*');
      hasVisionImage = true;
      return { role: m.role, content: textPart.text };
    });
    const body: UpstreamBody = { ...wire, messages: normalizedMessages };
    const record: CapturedRequest = { path: request.url, raw, body, auth: request.headers.authorization ?? '', section: undefined, hasVisionImage };
    upstreamRequests.push(record);
    let result;
    if (request.url === '/v1/tools/search') {
      assert.equal(typeof body.query, 'string');
      assert.ok([...body.query].length >= 1 && [...body.query].length <= 128, `DeepSeek search query exceeded 128 runes: ${body.query.length}`);
      assert.equal(body.need_content, true);
      result = {
        results: [{
          rerank_score: 2.6,
          title: 'FOMC Macro Release',
          url: 'https://federalreserve.gov/newsevents/pressreleases/monetary20260701a.htm',
          snippet: 'FOMC policy statement summary.',
          summary: 'Federal Reserve maintained policy rate band with data-dependent guidance.',
          content: 'Official Federal Reserve release content before regular close.',
          date: '2026-07-01T18:00:00Z',
          authority: 4,
        }],
      };
    } else if (request.url === '/v1/systemone') {
      assert.equal(body.model, 'jev-latest');
      result = { answers: Object.fromEntries(Object.entries(body.questions).map(([id, q]) => [id,
        q.type === 'choice' ? { choice: Object.keys(q.criteria)[0], confidence: 0.99 }
          : q.type === 'noul' ? { noul: /injection|^inj_/.test(id) ? 0.01 : 0.99 } : { score: 0.95 }])) };
    } else {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(body.model, 'deepseek-v4-pro');
      const systemMessage = body.messages.find((m) => m.role === 'system');
      const userMessage = body.messages.find((m) => m.role === 'user');
      assert.ok(systemMessage && userMessage, 'chat requires system and user messages');
      const system = systemMessage.content;
      const isDayChat = system.includes('你是复盘教练，只讨论已发生的交易');
      if (isDayChat) {
        const lastMsg = body.messages[body.messages.length - 1];
        assert.ok(lastMsg, 'day chat requires trailing user JSON');
        const ask = JSON.parse(lastMsg.content) as { question: string; book_notes?: { title: string }[] };
        const firstBookTitle = ask.book_notes?.[0]?.title;
        const citeNote = firstBookTitle ? '（已参考《' + firstBookTitle + '》）' : '';
        const md = '**教练复盘解答**：针对「' + ask.question + '」' + citeNote + '，已对照你的个人交易系统完成复核，建议下一交易日按系统规则执行 **1:2** 门槛与连亏停手。';
        result = { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: 'DAY_CHAT_REASONING_SENTINEL: 核对当日成交序列与知识库切片。', content: md } }] };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
        return;
      }
      const sendAgentStream = (reasoning: string, content: string) => {
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        const chunk = (delta: { reasoning_content?: string; content?: string }, finish = '') =>
          `data: ${JSON.stringify({ model: body.model, choices: [{ delta, finish_reason: finish }] })}\n\n`;
        response.write(chunk({ reasoning_content: reasoning }));
        const mid = Math.max(1, Math.floor(content.length / 2));
        response.write(chunk({ content: content.slice(0, mid) }));
        response.write(chunk({ content: content.slice(mid) }, 'stop'));
        response.end('data: [DONE]\n\n');
      };
      if (system.includes('阶段一：前置环境闸门')) {
        const win = JSON.parse(userMessage.content) as {
          stance: string; k1_close?: string | null; bars?: { close: string }[]; local_playbook?: string;
          bar_rows_newest_first?: string[];
        };
        assert.ok(Array.isArray(win.bar_rows_newest_first) && win.bar_rows_newest_first[0]?.startsWith('K1|'), 'stage1 expects compact K1-first bar table');
        const k1Close = Number(win.k1_close ?? win.bars?.at(-1)?.close ?? 5520);
        const waitMode = win.stance === 'CONSERVATIVE';
        const isInc = body.messages.length > 2;
        const s1 = {
          market_state: waitMode ? 'tight_congestion' : 'tight_channel',
          direction: waitMode ? 'neutral' : 'bullish',
          market_phase: waitMode ? 'transitioning' : 'stable',
          gate_result: waitMode ? 'wait' : 'proceed',
          diagnosis_confidence: waitMode ? 64 : 84,
          context_summary: waitMode ? 'K1-K8 陷入窄幅横向收缩，等待边界有效突破。' : 'K1-K5 沿 EMA20 上方稳步抬升，多头通道结构清晰。',
          transition_risk: waitMode ? '中等：双向假突破风险偏高' : '较低：回踩深度可控',
          detected_patterns: waitMode ? ['窄幅收敛', '内包孕线'] : ['窄通道顺势回踩', '均线支撑'],
          key_signals: waitMode ? ['K1-K3 连续重叠收缩'] : ['K1 回踩 EMA20 获买盘承接', 'K3 放量阳线推进'],
          support_levels: [(k1Close - 6).toFixed(2), (k1Close - 11).toFixed(2)],
          resistance_levels: [(k1Close + 12).toFixed(2), (k1Close + 18).toFixed(2)],
          risk_warning: waitMode ? '窄幅收缩末端方向未明，保守倾向优先观望。' : '注意上方前高附近的短线获利回吐。',
          bar_by_bar_summary: [
            { bar: 'K1-K3', role: '顺势回踩', bar_type: 'trend_bull', context_effect: 'K1 至 K3 在均线上方保持多头结构。', follow_through: '买盘延续', reason: '收盘站稳 EMA20 上方' },
          ],
          gate_trace: [
            { node_id: 'G1', phase: 'GATE', title: '波动率与流动性核验', question: '当前波幅是否适合执行计划？', answer: '是', passed: true, reason: 'K1-K5 波幅处于正常 ATR 区间。', bar_from: 5, bar_to: 1, bar_range: 'K5-K1', alt_label: '波幅异常观望' },
            { node_id: 'G2', phase: 'GATE', title: '趋势结构清晰度', question: '是否存在清晰顺势结构？', answer: waitMode ? '等待' : '是', passed: !waitMode, reason: waitMode ? '保守倾向要求等待突破确认。' : '多头通道回踩均线受撑。', bar_from: 8, bar_to: 1, bar_range: 'K8-K1', alt_label: waitMode ? '激进试单' : '结构混乱等待' },
          ],
          incremental_delta: isInc ? { anchor_open_time: 0, new_closed_bars: 2, new_bar_refs: ['K1', 'K2'], summary: '新增 2 根收盘棒延续收敛，关键支撑未破。', changed_fields: ['gate_result'] } : null,
        };
        sendAgentStream('阶段一推演：核对 K1 几何特征、EMA20 距离与波段高低点…', JSON.stringify(s1));
        return;
      }
      if (system.includes('阶段二：执行与风控节点')) {
        const payload = JSON.parse(userMessage.content) as {
          k1_close?: string | null; bars?: { close: string }[]; recent_bar_rows?: string[];
          mounted_context?: { playbook_active?: boolean };
        };
        assert.ok(Array.isArray(payload.recent_bar_rows) && payload.recent_bar_rows[0]?.startsWith('K1|'), 'stage2 expects compact recent_bar_rows');
        const k1Close = Number(payload.k1_close ?? payload.bars?.at(-1)?.close ?? 5520);
        const entry = (k1Close - 2).toFixed(2);
        const stop = (k1Close - 7).toFixed(2);
        const tp1 = (k1Close + 8).toFixed(2);
        const tp2 = (k1Close + 13).toFixed(2);
        const s2 = {
          decision: {
            order_type: 'LIMIT',
            order_direction: 'LONG',
            entry_price: entry,
            stop_loss_price: stop,
            take_profit_price: tp1,
            take_profit_price_2: tp2,
            risk_reward_ratio: '2.00',
            planned_rr_2: '3.00',
            diagnosis_confidence: 84,
            trade_confidence: 78,
            estimated_win_rate: 60,
            entry_rule: '等待价格回踩 K1 下沿与均线共振位挂限价多单',
            entry_basis_bar: 'K1',
            reasoning: payload.mounted_context?.playbook_active ? '结合本地启用交易系统与客观结构，顺势回踩盈亏比达标。' : '按通用中性结构规则，窄通道回踩具备正期望盈亏比。',
            invalidation_condition: '收盘实体有效跌破止损位则撤销挂单',
            risk_assessment: '止损距离 5 点，RR1=2.00，风险边界明确',
            key_factors: ['K1-K3 EMA20 动态支撑有效', '上方前高空间满足 2R 以上'],
            watch_points: ['留意 K1 下沿回踩过程中是否出现放量大阴线'],
            overlay_carried: false,
          },
          decision_trace: [
            { node_id: 'S1', phase: 'STRATEGY', title: '回踩挂单盈亏比核验', question: '止损到第一目标是否达到 1:2？', answer: '是', passed: true, reason: '入场距止损 5 点，第一目标 10 点，满足 2R。', bar_from: 3, bar_to: 1, bar_range: 'K3-K1', alt_label: '盈亏比不足放弃' },
          ],
          terminal: { node_id: 'T_LONG_LIMIT', outcome: 'trade', label: '回踩均线限价做多' },
          next_bar_forecast: {
            direction: 'bullish',
            top_state: 'tight_channel',
            unpredictable: false,
            reasoning: '多头买盘在均线附近承接良好。',
            probabilities: [
              { key: 'bull_close', label: '收阳延续', pct: 60 },
              { key: 'pullback_doji', label: '十字星整固', pct: 25 },
              { key: 'bear_pullback', label: '阴线深踩', pct: 15 },
            ],
          },
          next_state_forecast: {
            direction: 'bullish',
            top_state: 'normal_channel',
            unpredictable: false,
            reasoning: '窄通道推进后大概率延续或转入常规多头通道。',
            probabilities: [
              { key: 'channel_cont', label: '通道延续', pct: 65 },
              { key: 'trading_range', label: '转入震荡区间', pct: 35 },
            ],
          },
          gate_short_circuited: false,
        };
        sendAgentStream('阶段二推演：测算止损距离、目标盈亏比与本地历史同周期案例…', JSON.stringify(s2));
        return;
      }
      if (system.includes('你是通用盘面复盘助手')) {
        const anchor = JSON.parse(userMessage.content) as { recent_bars?: string[]; refresh_delta?: { new_closed_bars: number } };
        assert.ok(Array.isArray(anchor.recent_bars) && anchor.recent_bars.length > 0, 'agent chat expects panorama recent_bars');
        const lastMsg = body.messages[body.messages.length - 1];
        assert.ok(lastMsg, 'agent chat requires user question');
        const refreshNote = anchor.refresh_delta ? `（已核验最新盘面新增 ${anchor.refresh_delta.new_closed_bars} 根收盘棒）` : '';
        sendAgentStream(
          '复核原始 K1 锚点、多周期摘要与阶段二挂单价位…',
          `**盘面追问答复**${refreshNote}：针对「${lastMsg.content}」，原始锚点 **K1** 仍位于均线上方；若后续收盘有效跌破止损位，应立即取消原限价多单并等待重新筑底。`,
        );
        return;
      }
      const user = userMessage.content;
      const connection = system.includes('connection test');
      const evidence: Evidence = connection ? { trades: [] } : JSON.parse(user) as Evidence;
      const section = system.match(/（(OVERVIEW_CONCLUSION|EXECUTION_DISCIPLINE|KEY_TRADES)）/)?.[1];
      record.section = section;
      assert.equal(body.max_tokens, connection ? 512 : 8192);
      const draftOf = (t: TradeDetail) => ({ trade_id: t.id, expected_revision: t.revision, evidence: '成交记录与已保存心得',
        insufficient_evidence: false, notes_md: 'AI 单笔心得：核对实际成交顺序。', lesson_summary_md: 'AI 单笔总结：补全执行记录。',
        setup_tags: ['回踩'], mistake_tags: [], grade: 'B', plan_adherence: 'UNRATED' });
      let output: Record<string, unknown>;
      if (connection) output = { ok: true };
      else if (section) {
        const t = evidence.trades[0];
        assert.ok(t?.id, 'diagnosis needs real ledger evidence');
        output = { market_phases: [], market_phases_insufficient_evidence: true, worked_items: [], didnt_items: [],
          lessons: [], suggested_pattern_ids: [], reflection_prompts: [], execution_notes: [], trade_drafts: [] };
        if (section === 'OVERVIEW_CONCLUSION') Object.assign(output, {
          grade_comment: 'AI 评级：核对实际执行。',
          executive_summary: t.net_pnl ? `已核实净收益 $${t.net_pnl}；已记录 ${t.realized_r}R，样本占比 50%。` : `隐私复盘：已记录 ${t.realized_r}R，样本占比 50%。`,
          edge_note: '优势：保留成交记录。', danger_note: '风险：检查缺失的执行证据。',
          lessons: [{ title: '核对成交', action: '复盘时逐项核对执行记录。', trade_id: t.id }],
          reflection_prompts: [{ question: '成交顺序与心得是否一致？', evidence: '已保存分批成交。', trade_id: t.id, facet: 'legs' }],
        });
        if (section === 'EXECUTION_DISCIPLINE') output.execution_notes = [{ category: '出场与利润保护', comment: '核对出场记录与复盘描述。', trade_id: t.id }];
        if (section === 'KEY_TRADES') output.trade_drafts = [draftOf(t)];
        if (chapterGate) await chapterGate(section);
      } else if (system.includes('交易记录审阅助手')) output = { trade_drafts: evidence.trades.map(draftOf) };
      else if (system.includes('CSV 映射')) output = { column_mapping: { symbol: 'Symbol', executed_at: 'Time', action: 'Side', qty: 'Qty', price: 'Price', account: 'Account' }, date_time_zone: 'America/New_York', warnings: [] };
      else if (system.includes('结构化读书卡片')) output = { cards: [{ title: hasVisionImage ? '图卡识图：区间假突破' : '止损后反手复盘', category: hasVisionImage ? '形态图卡' : '执行复盘', summary: hasVisionImage ? '看图要点：区间边缘突破后未能站稳，常演变为假突破。' : '止损后秒反手与逆价亏损加仓需分别记录证据。', book_name: '', chapter_ref: '', print_page: '', pdf_page: '', is_book_explicit: hasVisionImage, attachment_id: null }], warnings: [] };
      else if (system.includes('五个复盘维度')) output = { summary: '五维体检：已核对当前筛选范围。', findings: [{ title: '记录完整度', detail: '继续补录缺失的复盘标签。' }], lessons: [{ title: '补全标签', action: '逐笔核对未填写项。' }], insufficient_evidence: false };
      else if (system.includes('当前组合记录')) output = { summary: '组合体检：已核对当前账户。', findings: [{ title: '计划完整度', detail: '核对未填写的计划字段。' }], insufficient_evidence: false };
      else throw new Error(`Unexpected AI prompt: ${system.slice(0, 180)}`);
      const sseGate = !connection && evidence.trading_day ? sseDayGates.get(evidence.trading_day) : null;
      if (sseGate) {
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        const sseChunk = (delta: { reasoning_content?: string; content?: string }, finish = '') => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
        response.write(sseChunk({ reasoning_content: `正在推演 ${evidence.trading_day} ${section} 费用 $\n 195.00\n继续分析结构与风控链… ` }));
        const fullJson = JSON.stringify(output);
        const half = Math.floor(fullJson.length / 2);
        response.write(sseChunk({ content: fullJson.slice(0, half) }));
        assert.ok(section, 'stream gates require a diagnosis section');
        sseGate.markStarted(section);
        await sseGate.waitRelease();
        response.write(sseChunk({ content: fullJson.slice(half) }, 'stop'));
        response.end('data: [DONE]\n\n');
        return;
      }
      result = { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: reasoningSentinel,
        content: '```json\n' + JSON.stringify(output) + '\n```' } }] };
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    upstreamErrors.push(message);
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: message }));
  }
});


mockAI.listen(0, '127.0.0.1');
await once(mockAI, 'listening');
const mockURL = `http://127.0.0.1:${(mockAI.address() as import('node:net').AddressInfo).port}/v1`;
return { mockURL, upstreamRequests, upstreamErrors, reasoningSentinel, sseDayGates,
  get chapterGate() { return chapterGate; },
  set chapterGate(value) { chapterGate = value; },
  async close() { for (const gate of sseDayGates.values()) gate.release(); await new Promise<void>((resolve) => { mockAI.close(() => resolve()); mockAI.closeAllConnections(); }); }
};
}
