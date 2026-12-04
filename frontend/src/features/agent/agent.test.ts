import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContextPreview, AgentRunDetail, AgentTraceNode } from '../../contracts/types';
import { answerSide, asPercent } from './agentLabels';
import { cacheSeries, entryDraftFrom, fmtRatio, planDirection, planLevels, submitModel } from './agentModel';
import {
  applyDelta, forceStage2, forceStartCursor, forcedEntry, forgetRun, getAgentEntry, overlayLive, parseAgentEvent, reconcileLive, shouldAcceptSnapshot, watchRun,
} from './agentStore';
import type { AgentRunEntry } from './agentStore';
import { clockSkewMs, countdownAnchor, formatCountdown, newBarClosed, secondsUntilBarCloses } from './barCloseWait';
import { focusLabel, nodeFocus, parseBarRange, splitBarRefs } from './barRefs';

const mocks = vi.hoisted(() => ({ getAgentRun: vi.fn(), forceAgentStage2: vi.fn() }));
vi.mock('../../contracts/api', async (original) => ({ ...await original<typeof import('../../contracts/api')>(), api: mocks }));
import { DX, ROW, layoutDecisionFlow } from './decisionFlowLayout';
import { maskPrices, redactDeep } from './privacy';

describe('secondsUntilBarCloses (modulo countdown)', () => {
  const open = Date.UTC(2026, 11, 3, 14, 35) / 1000; // a 5m bar opening 09:35 ET

  it('counts down to the close of the bar that contains now', () => {
    expect(secondsUntilBarCloses(open * 1000, open, '5m')).toBe(300);
    expect(secondsUntilBarCloses((open + 166) * 1000, open, '5m')).toBe(134);
    expect(secondsUntilBarCloses((open + 299) * 1000 + 999, open, '5m')).toBe(1);
  });

  it('rolls over into later bars without drifting and works before the anchor', () => {
    expect(secondsUntilBarCloses((open + 300 * 7 + 10) * 1000, open, '5m')).toBe(290);
    expect(secondsUntilBarCloses((open - 10) * 1000, open, '5m')).toBe(10);
  });

  it('is time-zone independent: a session anchored off epoch multiples (18:00 ET, 4h) keeps its phase', () => {
    const session = Date.UTC(2026, 11, 3, 23, 0) / 1000; // 18:00 ET futures open
    const offset = session + 3 * 3600 + 30 * 60; // 21:30 ET → 30 min left of the 18:00–22:00 bar
    expect(secondsUntilBarCloses(offset * 1000, session, '4h')).toBe(30 * 60);
    const shifted = session + 17; // a feed whose bars open at :17 seconds
    expect(secondsUntilBarCloses((shifted + 60) * 1000, shifted, '1m')).toBe(60);
  });

  it('returns null without an anchor and formats MM:SS / H:MM:SS', () => {
    expect(secondsUntilBarCloses(Date.now(), null, '1m')).toBeNull();
    expect(formatCountdown(134)).toBe('02:14');
    expect(formatCountdown(3725)).toBe('1:02:05');
    expect(formatCountdown(-3)).toBe('00:00');
    expect(formatCountdown(null)).toBe('--:--');
  });

  it('anchors on the forming bar or the bar after the newest closed one, corrects clock skew, detects the new bar', () => {
    expect(countdownAnchor(900, 600, '5m')).toBe(900);
    expect(countdownAnchor(null, 600, '5m')).toBe(900);
    expect(countdownAnchor(null, null, '5m')).toBeNull();
    expect(clockSkewMs(10_500, 10_000)).toBe(500);
    expect(clockSkewMs(null, 10_000)).toBe(0);
    expect(newBarClosed(600, 600)).toBe(false);
    expect(newBarClosed(600, 900)).toBe(true);
    expect(newBarClosed(null, 900)).toBe(true);
  });
});

const node = (id: string, phase: AgentTraceNode['phase'], answer: AgentTraceNode['answer'], passed = answer === '是'): AgentTraceNode => ({
  node_id: id, phase, title: id, question: `${id}?`, answer, passed, reason: '', bar_range: 'K1-K3', bar_from: 1, bar_to: 3, alt_label: `${id} 另一支`,
});

describe('layoutDecisionFlow (binary tree coordinates)', () => {
  it('branches 是 right and 否 left with a dim ghost on the untaken side', () => {
    const layout = layoutDecisionFlow([node('g1', 'GATE', '是'), node('g2', 'GATE', '否')], [node('s1', 'STRATEGY', '中性')],
      { node_id: 't', outcome: 'trade', label: '执行挂单' }, false);
    const steps = layout.nodes.filter((n) => n.kind === 'step');
    expect(steps.map((n) => [n.x, n.y])).toEqual([[0, 0], [DX, ROW], [0, 2 * ROW]]);
    const alts = layout.nodes.filter((n) => n.kind === 'alt');
    expect(alts.map((n) => [n.x, n.y, n.title])).toEqual([[-DX, ROW, 'g1 另一支'], [2 * DX, 2 * ROW, 'g2 另一支']]);
    const terminal = layout.nodes.find((n) => n.kind === 'terminal');
    expect([terminal?.x, terminal?.y]).toEqual([0, 3 * ROW]);
    expect(layout.edges.filter((e) => e.taken)).toHaveLength(3);
    expect(layout.edges.filter((e) => !e.taken).every((e) => e.d.startsWith('M '))).toBe(true);
    expect(layout.band).toEqual({ y: ROW + ROW / 2, label: '阶段一 → 阶段二' });
    expect(layout.steps).toBe(4);
    expect(layout.viewBox.w).toBeGreaterThan(3 * DX);
  });

  it('marks a stage-2 local short circuit and handles an empty trace', () => {
    const layout = layoutDecisionFlow([node('g1', 'GATE', '等待', false)], [], { node_id: 'w', outcome: 'wait', label: '观望' }, true);
    expect(layout.band?.label).toBe('阶段二已本地短路');
    expect(layoutDecisionFlow([], [], null, false)).toMatchObject({ nodes: [], edges: [], steps: 0 });
  });

  it('maps answers to sides and DTO 0..100 percentages without scaling 1 to 100', () => {
    expect([answerSide('是', true), answerSide('否', false), answerSide('中性', true), answerSide('等待', false)]).toEqual([1, -1, 0, -1]);
    expect([asPercent(0), asPercent(1), asPercent(2), asPercent(99), asPercent(100), asPercent(null), asPercent(140)]).toEqual([0, 1, 2, 99, 100, null, 100]);
  });
});

describe('agent model', () => {
  const preview = (patch: Partial<AgentContextPreview>): AgentContextPreview => ({
    symbol: 'MES', provider_symbol: 'MES=F', interval: '5m', closed_bar_count: 120, latest_closed_open_time: 600, forming_bar_open_time: 900,
    server_now_ms: 0, data_lag_seconds: 0, data_delayed: false, htf_context: [], incremental_available: false, base_run_id: null, new_closed_bars: 0,
    playbook_active: false, playbook_name: '', memory_entry_count: 0, matching_case_count: 0, fetch_notice: '', ...patch,
  });

  it('offers ⚡ incremental only with an aligned anchor and new closed bars', () => {
    expect(submitModel(preview({ incremental_available: true, new_closed_bars: 3 }))).toMatchObject({ mode: 'INCREMENTAL', label: '⚡ 增量分析 (+3 根)' });
    expect(submitModel(preview({ incremental_available: true, new_closed_bars: 3 }), true)).toMatchObject({ mode: 'FULL', incremental: false });
    expect(submitModel(preview({}))).toMatchObject({ mode: 'AUTO', label: '提交两阶段分析' });
    expect(submitModel(null).mode).toBe('AUTO');
  });

  it('numbers cached bars back from K1 and keeps the forming bar unnumbered', () => {
    const bar = (t: number) => ({ open_time: t, open: '1', high: '1', low: '1', close: '1', source: 'PUBLIC' as const });
    const s = cacheSeries([bar(900), bar(300), bar(600)], [], 600, 100);
    expect(s.seq).toEqual([{ open_time: 300, seq: 2, closed: true }, { open_time: 600, seq: 1, closed: true }, { open_time: 900, seq: 0, closed: false }]);
    expect(s.forming).toBe(true);
    expect(cacheSeries([bar(300), bar(600)], [], 600, 1).seq.map((x) => x.seq)).toEqual([-1, 1]);
  });

  it('validates SSE payloads and routes deltas to the right stage buffer', () => {
    expect(parseAgentEvent('{"seq":1}')).toBeNull();
    expect(parseAgentEvent('not json')).toBeNull();
    const e = parseAgentEvent('{"seq":4,"run_id":"r","stage":"stage2","kind":"CONTENT","delta":"ab","state":"STAGE2_RUNNING","occurred_at":""}');
    expect(e?.kind).toBe('CONTENT');
    const empty = { stage1Thinking: '', stage1Content: '', stage2Thinking: '', stage2Content: '' };
    expect(e && applyDelta(empty, e).stage2Content).toBe('ab');
    const t1 = parseAgentEvent('{"seq":5,"stage":"stage1","kind":"THINKING","delta":"x","state":"STAGE1_RUNNING"}');
    expect(t1 && applyDelta(empty, t1).stage1Thinking).toBe('x');
  });

  it('retains carried Entry/SL/TP1/TP2 lines on NO_ORDER wait runs while blocking #entry prefill', () => {
    const waitCarried = {
      symbol: 'MES', interval: '5m', window_features: { supports: ['5490'], resistances: ['5530'] },
      stage1: { support_levels: ['5495'], resistance_levels: ['5525'] },
      stage2: {
        gate_short_circuited: true,
        decision: {
          order_type: 'NO_ORDER', order_direction: 'LONG',
          entry_price: '5500', stop_loss_price: '5495', take_profit_price: '5510', take_profit_price_2: '5515',
          overlay_carried: true,
        },
      },
    } as unknown as Parameters<typeof planLevels>[0];
    expect(planLevels(waitCarried)).toEqual({
      entry: '5500', stop: '5495', tp1: '5510', tp2: '5515', supports: ['5495'], resistances: ['5525'], carried: true,
    });
    expect(planDirection(waitCarried)).toBe('LONG');
    expect(entryDraftFrom(waitCarried, false)).toBeNull();
  });

  it('reconciles GET snapshot and SSE replay without AAB duplication', () => {
    const runningDetail = {
      state: 'STAGE1_RUNNING', stage1_thinking: 'A', stage1_content: 'X', stage2_thinking: '', stage2_content: '',
    } as unknown as Parameters<typeof reconcileLive>[0];
    // Before SSE delivers its first event, GET snapshot is shown:
    expect(reconcileLive(runningDetail, null, false).stage1Thinking).toBe('A');
    // Once SSE replays from seq=1 ('A' + 'B' = 'AB'), stream buffer wins cleanly without concatenating 'A' + 'AB':
    const replayed = { stage1Thinking: 'AB', stage1Content: 'XY', stage2Thinking: '', stage2Content: '' };
    expect(reconcileLive(runningDetail, replayed, true).stage1Thinking).toBe('AB');
    // Once terminal DONE lands, persisted authoritative text replaces live unconditionally:
    const doneDetail = { ...runningDetail, state: 'DONE', stage1_thinking: 'AB', stage1_content: 'XY' } as unknown as Parameters<typeof reconcileLive>[0];
    expect(reconcileLive(doneDetail, { ...replayed, stage1Thinking: 'AAB_CORRUPT' }, true).stage1Thinking).toBe('AB');
    expect(shouldAcceptSnapshot('DONE', 'ROUTING')).toBe(false);
    expect(shouldAcceptSnapshot('CANCELLED', 'STAGE2_RUNNING')).toBe(false);
    expect(shouldAcceptSnapshot('STAGE1_RUNNING', 'DONE')).toBe(true);
    expect(shouldAcceptSnapshot(null, 'STAGE1_RUNNING')).toBe(true);
  });
});

describe('privacy masking', () => {
  it('masks all prices including 1-2 digit prices while keeping bar refs, R, percentages and unit counts', () => {
    expect(maskPrices('K3 收在 6012.25 上方，低价股入场 95、止损 90、跌破 8，盈亏比 1.5R，胜率 62%，等 2 根', true))
      .toBe('K3 收在 •••• 上方，低价股入场 ••••、止损 ••••、跌破 ••••，盈亏比 1.5R，胜率 62%，等 2 根');
    expect(maskPrices('6012.25', false)).toBe('6012.25');
  });

  it('redacts decimal strings deeply for 复制 JSON while keeping numbers', () => {
    expect(redactDeep({ entry: '6012.25', note: '入场 6012.25', seq: 3, list: ['5990'] }, true))
      .toEqual({ entry: '••••', note: '入场 ••••', seq: 3, list: ['••••'] });
  });
});

describe('data_lag_seconds countdown calibration', () => {
  const open = Date.UTC(2026, 11, 3, 14, 35) / 1000; // forming 5m bar opening 09:35 ET on the feed clock

  it('shifts the phase by the feed lag so a 10-minute delayed source counts down to its own close', () => {
    // Wall clock 09:47:00 ET; the feed is 600 s behind, so it sits at 09:37:00 → 180 s left of the 09:35 bar.
    const now = (open + 12 * 60) * 1000;
    expect(secondsUntilBarCloses(now, open, '5m', 600)).toBe(180);
    expect(secondsUntilBarCloses(now, open, '5m')).toBe(180 - 600 + 2 * 300); // unlagged: the 09:45 wall-clock bar
    expect(secondsUntilBarCloses(now, open, '5m', 0)).toBe(secondsUntilBarCloses(now, open, '5m'));
    expect(secondsUntilBarCloses(now, open, '5m', -5)).toBe(secondsUntilBarCloses(now, open, '5m'));
    expect(secondsUntilBarCloses(now, open, '5m', Number.NaN)).toBe(secondsUntilBarCloses(now, open, '5m'));
  });

  it('combines clock skew and lag: nowMs + skew − lag', () => {
    const local = (open + 10) * 1000, skew = 50_000; // server is 50 s ahead of the local clock
    expect(secondsUntilBarCloses(local + skew, open, '1m', 30)).toBe(60 - ((10 + 50 - 30) % 60));
  });
});

describe('K# bar references', () => {
  it('parses single bars and ranges with -, –, ~, 至, 到 and keeps the text verbatim', () => {
    const parts = splitBarRefs('K12 收阳，K1-K5 回踩，K44–K34 通道，K3 至 K1 与 K7~9');
    expect(parts.filter((p) => p.kind === 'ref').map((p) => p.kind === 'ref' && [p.text, p.focus.fromSeq, p.focus.toSeq])).toEqual([
      ['K12', 12, 12], ['K1-K5', 1, 5], ['K44–K34', 44, 34], ['K3 至 K1', 3, 1], ['K7~9', 7, 9],
    ]);
    expect(parts.map((p) => p.text).join('')).toBe('K12 收阳，K1-K5 回踩，K44–K34 通道，K3 至 K1 与 K7~9');
  });

  it('ignores K0, words such as OK12 or K1a, and labels ranges canonically', () => {
    expect(splitBarRefs('OK12 K0 K1a').every((p) => p.kind === 'text')).toBe(true);
    expect(focusLabel(5, 1)).toBe('K5–K1');
    expect(focusLabel(3, 3)).toBe('K3');
  });

  it('parses only after privacy masking so a chip never carries a price', () => {
    const masked = maskPrices('K2 收在 6012.25，K1-K3 区间', true);
    expect(masked).toBe('K2 收在 ••••，K1-K3 区间');
    expect(splitBarRefs(masked).filter((p) => p.kind === 'ref').map((p) => p.text)).toEqual(['K2', 'K1-K3']);
  });

  it('derives a node focus from bar_from / bar_to first, then bar_range', () => {
    expect(nodeFocus({ bar_from: 5, bar_to: 1, bar_range: 'K9' })).toEqual({ fromSeq: 5, toSeq: 1, label: 'K5–K1' });
    expect(nodeFocus({ bar_from: 4, bar_to: null, bar_range: '' })).toEqual({ fromSeq: 4, toSeq: 4, label: 'K4' });
    expect(nodeFocus({ bar_from: null, bar_to: null, bar_range: 'K1-K5' })).toEqual({ fromSeq: 1, toSeq: 5, label: 'K1–K5' });
    expect(nodeFocus({ bar_from: null, bar_to: null, bar_range: '—' })).toBeNull();
    expect(parseBarRange('依据 K3')).toEqual({ fromSeq: 3, toSeq: 3, label: 'K3' });
  });
});

const runDetail = (patch: Record<string, unknown> = {}): AgentRunDetail => ({
  id: 'r1', symbol: 'MES', interval: '5m', state: 'DONE', gate_short_circuited: true, followups: [], events: [],
  stage1_thinking: 'S1 思考', stage1_content: '{"s1":1}', stage2_thinking: '', stage2_content: '',
  stage1: { market_state: 'tight_channel', direction: 'bullish' }, stage2: { gate_short_circuited: true, decision: { order_type: 'NO_ORDER' } },
  ...patch,
} as unknown as AgentRunDetail);

describe('forceStage2 state flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1' }, setTimeout, clearTimeout });
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))); // the SSE connection stays pending
  });
  afterEach(() => { forgetRun('r1'); vi.unstubAllGlobals(); });

  it('moves a finished short-circuited run to ROUTING, keeps stage 1, clears stage 2 and opens the stream', async () => {
    mocks.getAgentRun.mockResolvedValueOnce(runDetail());
    await watchRun('r1');
    expect(getAgentEntry('r1')?.state).toBe('DONE');
    mocks.forceAgentStage2.mockResolvedValueOnce(runDetail({ stage2_thinking: 'old', stage2_content: 'old' }));
    await forceStage2('r1');
    const entry = getAgentEntry('r1');
    expect(mocks.forceAgentStage2).toHaveBeenCalledWith('r1');
    expect(entry?.state).toBe('ROUTING');
    expect(entry?.detail?.state).toBe('ROUTING');
    expect(entry?.detail?.gate_short_circuited).toBe(false);
    expect(entry?.live).toMatchObject({ stage1Thinking: 'S1 思考', stage2Thinking: '', stage2Content: '' });
    expect(entry?.streaming).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('drops a GET that was in flight before the force (it would carry the stale DONE)', async () => {
    mocks.getAgentRun.mockResolvedValueOnce(runDetail());
    await watchRun('r1');
    let late: (d: AgentRunDetail) => void = () => {};
    mocks.getAgentRun.mockReturnValueOnce(new Promise<AgentRunDetail>((resolve) => { late = resolve; }));
    const stale = watchRun('r1');
    mocks.forceAgentStage2.mockResolvedValueOnce(runDetail({ state: 'STAGE2_RUNNING' }));
    await forceStage2('r1');
    late(runDetail());
    await stale;
    expect(getAgentEntry('r1')?.state).toBe('STAGE2_RUNNING');
    // Within the same generation, terminal→running is rejected; a newer generation (another tab forced stage 2) is accepted.
    expect(shouldAcceptSnapshot('DONE', 'ROUTING', 1, 1)).toBe(false);
    expect(shouldAcceptSnapshot('DONE', 'ROUTING', 1, 2)).toBe(true);
    expect(shouldAcceptSnapshot('ROUTING', 'DONE', 2, 1)).toBe(false);
  });

  it('does nothing while the run is still running', async () => {
    mocks.getAgentRun.mockResolvedValueOnce(runDetail({ state: 'STAGE1_RUNNING' }));
    await watchRun('r1');
    await forceStage2('r1');
    expect(mocks.forceAgentStage2).not.toHaveBeenCalled();
  });

  it('builds the forced entry patch, computes clock-free start cursor, and guards K# / zen edge cases', () => {
    const prev = { events: [{ seq: 7, kind: 'DONE', text: '分析完成' }] } as unknown as AgentRunEntry;
    const patch = forcedEntry(prev, runDetail({ run_generation: 2, stage2_start_seq: 9 }), 'ROUTING');
    expect(patch.events?.at(-1)).toMatchObject({ kind: 'STAGE', text: '已请求强制深入阶段二推演' });
    expect(forceStartCursor(runDetail({ stage2_start_seq: 9 }))).toBe(8);
    expect(forceStartCursor(runDetail({}))).toBe(-1);
    // P1-2: masking before splitBarRefs ensures trailing price text in bar fields never leaks in zen mode.
    const maskedBasis = splitBarRefs(maskPrices('K1 收于 6012.25', true));
    expect(maskedBasis.map((p) => p.text).join('')).not.toContain('6012');
    expect(maskedBasis[0]).toMatchObject({ kind: 'ref', text: 'K1', focus: { fromSeq: 1, toSeq: 1 } });
    // P1-4 & R2 P2-2: refreshed / post-snapshot clauses ("刷新后的 K1", "最新收盘 K1", "刷新 K1、K2", "R+1") stay plain text.
    const chatParts = splitBarRefs('原始锚点 K1 有效。刷新后的 K1、最新收盘 K1、刷新 K1、K2 与 R+1 已跌破');
    expect(chatParts.filter((p) => p.kind === 'ref')).toEqual([{ kind: 'ref', text: 'K1', focus: { fromSeq: 1, toSeq: 1, label: 'K1' } }]);
    const base = { stage1Thinking: 'A', stage1Content: 'B', stage2Thinking: '', stage2Content: '' };
    expect(overlayLive(base, { stage1Thinking: '', stage1Content: '', stage2Thinking: 'X', stage2Content: '' }))
      .toEqual({ stage1Thinking: 'A', stage1Content: 'B', stage2Thinking: 'X', stage2Content: '' });
  });
});

describe('entryDraftFrom (#agent → #entry full fields)', () => {
  const trade = (marketState: string, direction: string) => runDetail({
    gate_short_circuited: false,
    stage1: { market_state: marketState, direction },
    stage2: { gate_short_circuited: false, decision: {
      order_type: 'LIMIT', order_direction: 'LONG', entry_price: '6012.25', stop_loss_price: '6008', take_profit_price: '6020', take_profit_price_2: '6028.5',
      risk_reward_ratio: '1.5', planned_rr_2: '3.666', entry_basis_bar: 'K1', entry_rule: '回踩 K1 下沿挂限价', invalidation_condition: 'K1 低点被跌破',
      watch_points: ['EMA20 支撑', '成交量'], overlay_carried: false,
    } },
  });

  it('hands over order type, market cycle, always-in, prices and a structured plan note', () => {
    const draft = entryDraftFrom(trade('tight_channel', 'bullish'), false);
    expect(draft).toMatchObject({
      symbol: 'MES', direction: 'LONG', entryOrder: 'LIMIT', marketCycle: 'Tight Channel', alwaysIn: 'Always In Long',
      entry: '6012.25', stop: '6008', target: '6020', source: 'MES 5m · 限价单',
    });
    expect(draft?.notes).toContain('TP2 延伸目标：6028.5');
    expect(draft?.notes).toContain('入场规则（依据 K1）：回踩 K1 下沿挂限价');
    expect(draft?.notes).toContain('失效条件：K1 低点被跌破');
    expect(draft?.notes).toContain('RR1 1.50 · RR2 3.67');
  });

  it('maps every market state and direction onto the entry vocabulary', () => {
    const cycle = (s: string) => entryDraftFrom(trade(s, 'neutral'), false)?.marketCycle;
    expect(['strong_trend', 'high_vol_spike'].map(cycle)).toEqual(['Breakout', 'Breakout']);
    expect(['normal_channel', 'broad_channel'].map(cycle)).toEqual(['Broad Channel', 'Broad Channel']);
    expect(['trending_range', 'trading_range', 'tight_congestion'].map(cycle)).toEqual(['Trading Range', 'Trading Range', 'Trading Range']);
    expect(cycle('unknown')).toBeUndefined();
    expect(['bullish', 'bearish', 'neutral'].map((d) => entryDraftFrom(trade('trading_range', d), false)?.alwaysIn))
      .toEqual(['Always In Long', 'Always In Short', 'Neutral']);
  });

  it('in privacy mode carries no price and no free-text note, but keeps the non-monetary context', () => {
    const draft = entryDraftFrom(trade('tight_channel', 'bullish'), true);
    expect(draft).toEqual({ symbol: 'MES', direction: 'LONG', entryOrder: 'LIMIT', marketCycle: 'Tight Channel', alwaysIn: 'Always In Long', source: 'MES 5m · 限价单' });
    expect(JSON.stringify(draft)).not.toMatch(/6012|6008|6020|6028/);
  });

  it('formats ratios with two decimals', () => {
    expect([fmtRatio('1.5'), fmtRatio(2), fmtRatio('3.666'), fmtRatio(null), fmtRatio('x')]).toEqual(['1.50', '2.00', '3.67', '—', '—']);
  });

  it('round-trips through the sessionStorage hand-off and drops malformed fields', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    const { peekAgentEntryDraft, setAgentEntryDraft } = await import('../statistics/shared/handoff');
    const draft = entryDraftFrom(trade('tight_channel', 'bullish'), false);
    if (!draft) throw new Error('draft expected');
    setAgentEntryDraft(draft);
    expect(peekAgentEntryDraft()).toEqual(draft);
    store.set('portfolio.agent.entry-draft', JSON.stringify({ ...draft, entryOrder: 'ICEBERG', marketCycle: 'Spike', alwaysIn: 'Maybe', entry: '6e3' }));
    const cleaned = peekAgentEntryDraft();
    expect(cleaned).not.toHaveProperty('entryOrder');
    expect(cleaned).not.toHaveProperty('marketCycle');
    expect(cleaned).not.toHaveProperty('alwaysIn');
    expect(cleaned).not.toHaveProperty('entry');
    vi.unstubAllGlobals();
  });
});
