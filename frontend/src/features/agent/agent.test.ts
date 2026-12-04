import { describe, expect, it } from 'vitest';
import type { AgentContextPreview, AgentTraceNode } from '../../contracts/types';
import { answerSide, asPercent } from './agentLabels';
import { cacheSeries, entryDraftFrom, planDirection, planLevels, submitModel } from './agentModel';
import { applyDelta, parseAgentEvent, reconcileLive, shouldAcceptSnapshot } from './agentStore';
import { clockSkewMs, countdownAnchor, formatCountdown, newBarClosed, secondsUntilBarCloses } from './barCloseWait';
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
