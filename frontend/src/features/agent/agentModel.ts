import type { AgentContextPreview, AgentRunDetail, AgentSubmitMode, Direction, EmaPoint, KlineBar } from '../../contracts/types';
import type { AgentPlanLevels, SequencedBar } from '../../components/charts/klineReplayModel';
import type { AgentEntryDraft } from '../statistics/shared/handoff';
import { ORDER_TYPE_LABEL, isRunning } from './agentLabels';

/* Pure derivations behind the chart agent workbench (no React, covered by Vitest). */

export interface ChartSeries { bars: KlineBar[]; ema: EmaPoint[]; seq: SequencedBar[]; forming: boolean }

/** A run's frozen snapshot: closed bars K1..Kn plus the separate forming bar (seq 0), oldest first. */
export function runSeries(detail: AgentRunDetail): ChartSeries {
  const closed = [...detail.bars].sort((a, b) => a.open_time - b.open_time);
  const all = detail.forming_bar && !closed.some((b) => b.open_time === detail.forming_bar?.open_time) ? [...closed, detail.forming_bar] : closed;
  return {
    bars: all, ema: detail.ema20,
    seq: all.map((b) => ({ open_time: b.open_time, seq: b.seq, closed: b.closed && b.seq > 0 })),
    forming: Boolean(detail.forming_bar),
  };
}

/**
 * Live cache before a run: bars after the newest closed open are forming; the closed ones are numbered back from
 * K1 = newest closed. Only the analysed window (`barCount`) carries numbers.
 */
export function cacheSeries(bars: readonly KlineBar[], ema: readonly EmaPoint[], latestClosedOpen: number | null, barCount: number): ChartSeries {
  const sorted = [...bars].sort((a, b) => a.open_time - b.open_time);
  const cut = latestClosedOpen ?? sorted.at(-1)?.open_time ?? null;
  const closed = sorted.filter((b) => cut !== null && b.open_time <= cut);
  const seq: SequencedBar[] = sorted.map((b) => {
    if (cut === null || b.open_time > cut) return { open_time: b.open_time, seq: 0, closed: false };
    const n = closed.length - closed.findIndex((c) => c.open_time === b.open_time);
    return { open_time: b.open_time, seq: n <= barCount ? n : -1, closed: true };
  });
  return { bars: sorted, ema: [...ema], seq, forming: seq.some((s) => !s.closed) };
}

/** Plan and levels drawn on the canvas; active orders and carried overlays both render Entry/SL/TP1/TP2 lines. */
export function planLevels(detail: AgentRunDetail | null): AgentPlanLevels {
  if (!detail) return {};
  const decision = detail.stage2?.decision;
  const hasLines = Boolean(decision && (decision.order_type !== 'NO_ORDER' || decision.overlay_carried));
  const supports = detail.stage1?.support_levels?.length ? detail.stage1.support_levels : detail.window_features.supports;
  const resistances = detail.stage1?.resistance_levels?.length ? detail.stage1.resistance_levels : detail.window_features.resistances;
  return {
    ...(hasLines && decision ? { entry: decision.entry_price, stop: decision.stop_loss_price, tp1: decision.take_profit_price, tp2: decision.take_profit_price_2 } : {}),
    supports, resistances, carried: Boolean(decision?.overlay_carried),
  };
}

export function planDirection(detail: AgentRunDetail | null): Direction | null {
  const decision = detail?.stage2?.decision;
  return decision && (decision.order_type !== 'NO_ORDER' || decision.overlay_carried) ? decision.order_direction : null;
}

export interface SubmitModel { mode: AgentSubmitMode; label: string; incremental: boolean; newBars: number }

/** Primary button: ⚡ incremental when the backend reports an aligned anchor, else a full two-stage run. */
export function submitModel(preview: AgentContextPreview | null, forceFull = false): SubmitModel {
  const n = preview?.new_closed_bars ?? 0;
  if (!forceFull && preview?.incremental_available && n > 0) return { mode: 'INCREMENTAL', label: `⚡ 增量分析 (+${n} 根)`, incremental: true, newBars: n };
  return { mode: forceFull ? 'FULL' : 'AUTO', label: '提交两阶段分析', incremental: false, newBars: n };
}

/** 「带入交易录入」 needs a direction, an entry and a stop; prices are omitted in privacy mode. */
export function entryDraftFrom(detail: AgentRunDetail | null, zen: boolean): AgentEntryDraft | null {
  const decision = detail?.stage2?.decision;
  if (!detail || !decision || decision.order_type === 'NO_ORDER' || !decision.order_direction) return null;
  if (!decision.entry_price || !decision.stop_loss_price) return null;
  const draft: AgentEntryDraft = {
    symbol: detail.symbol, direction: decision.order_direction,
    source: `${detail.symbol} ${detail.interval} · ${ORDER_TYPE_LABEL[decision.order_type]}`,
  };
  if (!zen) {
    draft.entry = decision.entry_price;
    draft.stop = decision.stop_loss_price;
    if (decision.take_profit_price) draft.target = decision.take_profit_price;
  }
  return draft;
}

export type StepState = 'idle' | 'active' | 'done' | 'skipped' | 'error';
export interface FlowStep { key: string; label: string; state: StepState }

/** 行情就绪 → 几何快照 → 阶段一诊断 → 阶段二决策 → 连续追问, from the run state (or the preview before a run). */
export function flowSteps(detail: AgentRunDetail | null, preview: AgentContextPreview | null): FlowStep[] {
  const labels = ['行情就绪', '几何快照', '阶段一诊断', '阶段二决策', '连续追问'];
  const states: StepState[] = ['idle', 'idle', 'idle', 'idle', 'idle'];
  if ((preview?.closed_bar_count ?? 0) > 0 || detail) states[0] = 'done';
  if (detail) {
    states[1] = detail.bars.length > 0 ? 'done' : 'active';
    switch (detail.state) {
      case 'PENDING': states[1] = 'active'; break;
      case 'STAGE1_RUNNING': states[2] = 'active'; break;
      case 'ROUTING': states[2] = 'done'; states[3] = 'active'; break;
      case 'STAGE2_RUNNING': states[2] = 'done'; states[3] = 'active'; break;
      case 'DONE':
        states[2] = 'done';
        states[3] = detail.gate_short_circuited || detail.stage2?.gate_short_circuited ? 'skipped' : 'done';
        states[4] = detail.followups.length > 0 ? 'done' : 'active';
        break;
      case 'ERROR': case 'CANCELLED': {
        const at = detail.stage1 ? 3 : 2;
        for (let i = 2; i < at; i += 1) states[i] = 'done';
        states[at] = 'error';
        break;
      }
    }
  }
  return labels.map((label, i) => ({ key: `s${i}`, label, state: states[i] ?? 'idle' }));
}

export const runActive = (detail: AgentRunDetail | null) => isRunning(detail?.state);
