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
