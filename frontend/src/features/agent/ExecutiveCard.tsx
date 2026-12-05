import { ArrowRight, Loader2, Zap } from 'lucide-react';
import type { AgentRunDetail } from '../../contracts/types';
import { DIRECTION_LABEL, MARKET_STATE_LABEL, ORDER_TYPE_LABEL } from './agentLabels';
import { fmtRatio } from './agentModel';
import { KRefText } from './KRefText';
import type { FocusBars } from './KRefText';
import { agentPrice } from './privacy';

/** Whether 「强制深入阶段二推演」 applies: a finished stage-1 short circuit outside the demo replay. */
export const canForceStage2 = (detail: AgentRunDetail | null, demo: boolean) =>
  Boolean(detail && detail.gate_short_circuited && detail.state === 'DONE' && !demo);

interface ForceProps { onForce: () => void; forcing: boolean }

export function ForceStage2Button({ onForce, forcing }: ForceProps) {
  return (
    <button type="button" className="ag-btn is-force" onClick={onForce} disabled={forcing} data-testid="agent-force-stage2-btn"
      title="阶段一判定等待、阶段二被本地短路；在本次快照上直接调用模型补跑阶段二">
      {forcing ? <Loader2 size={14} className="ag-spin" aria-hidden="true" /> : <Zap size={14} aria-hidden="true" />}强制深入阶段二推演
    </button>
  );
}

interface Props extends Partial<ForceProps> {
  detail: AgentRunDetail; zen: boolean; demo: boolean;
  onFocus: FocusBars | null; onPrefill: (() => void) | null;
}

/** Stage-1 read in two quiet tags (market state, bias): the conclusion's context, said once. */
function Stage1Tags({ detail }: { detail: AgentRunDetail }) {
  const s1 = detail.stage1;
  if (!s1) return null;
  return <>
    <span className="ag-tag" title="阶段一 · 盘面状态">{MARKET_STATE_LABEL[s1.market_state]}</span>
    <span className={`ag-tag is-${s1.direction}`} title="阶段一 · 方向">{DIRECTION_LABEL[s1.direction]}</span>
  </>;
}

/** Stage-1 risk warning as one quiet line under the decision head. */
function Stage1Risk({ detail, zen, onFocus }: { detail: AgentRunDetail; zen: boolean; onFocus: FocusBars | null }) {
  const risk = detail.stage1?.risk_warning;
  return risk ? <p className="ag-exec-risk"><b>风险</b><span><KRefText text={risk} zen={zen} onFocus={onFocus} /></span></p> : null;
}

/** 核心决策与行动: what to do now (order, side, four prices, rule, watch / invalidation) and the two actions. Flat, no frame. */
export function ExecutiveCard({ detail, zen, demo, onFocus, onPrefill, onForce, forcing = false }: Props) {
  const d = detail.stage2?.decision;
  const s1 = detail.stage1;
  const force = canForceStage2(detail, demo) && onForce;
  if (!d) {
    if (!s1) return null;
    return (
      <section className="ag-exec is-pending" aria-label="核心决策与行动" data-testid="agent-exec-card">
        <header className="ag-decision-head"><Stage1Tags detail={detail} /></header>
        <Stage1Risk detail={detail} zen={zen} onFocus={onFocus} />
        <p className="ag-quiet">阶段二决策生成中…</p>
      </section>
    );
  }
  const cells = [['入场', d.entry_price, 'entry'], ['止损', d.stop_loss_price, 'stop'], ['TP1', d.take_profit_price, 'tp'], ['TP2', d.take_profit_price_2, 'tp']] as const;
  return (
    <section className="ag-exec" aria-label="核心决策与行动" data-testid="agent-exec-card">
      <header className="ag-decision-head">
        <span className={`ag-order is-${d.order_type.toLowerCase()}`}>{ORDER_TYPE_LABEL[d.order_type]}</span>
        {d.order_direction && <span className={`ag-dir is-${d.order_direction.toLowerCase()}`}>{d.order_direction === 'LONG' ? '做多' : '做空'}</span>}
        {d.overlay_carried && <span className="ag-tag">延续上轮挂单</span>}
        <Stage1Tags detail={detail} />
        <span className="ag-spacer" />
        {(d.risk_reward_ratio != null || d.planned_rr_2 != null) && <span className="ag-rr">RR1 <b>{fmtRatio(d.risk_reward_ratio)}</b> · RR2 <b>{fmtRatio(d.planned_rr_2)}</b></span>}
      </header>
      <Stage1Risk detail={detail} zen={zen} onFocus={onFocus} />
      {(d.order_type !== 'NO_ORDER' || d.overlay_carried) && <dl className="ag-prices is-compact">
        {cells.map(([label, value, tone]) => <div key={label} className={`is-${tone}`}><dt>{label}</dt><dd>{agentPrice(value, zen)}</dd></div>)}
      </dl>}
      {d.entry_rule && <p className="ag-rule"><b>入场规则</b>
        {d.entry_basis_bar && <> · 依据 <KRefText text={d.entry_basis_bar} zen={zen} onFocus={onFocus} labelPrefix="在 K 线图上定位依据棒" /></>}
        ：<KRefText text={d.entry_rule} zen={zen} onFocus={onFocus} /></p>}
      {(d.watch_points.length > 0 || d.invalidation_condition) && <div className="ag-exec-lists">
        {d.watch_points.length > 0 && <section><h3>观察要点</h3><ul>{d.watch_points.slice(0, 4).map((t, i) =>
          <li key={i}><KRefText text={t} zen={zen} onFocus={onFocus} /></li>)}</ul></section>}
        {d.invalidation_condition && <section><h3>失效条件</h3><p><KRefText text={d.invalidation_condition} zen={zen} onFocus={onFocus} /></p></section>}
      </div>}
      {(force || onPrefill) && <div className="ag-exec-actions">
        {force && <ForceStage2Button onForce={onForce} forcing={forcing} />}
        {onPrefill && <button type="button" className="ag-btn is-primary" onClick={onPrefill} data-testid="agent-exec-prefill"
          title="把方向、价位、入场方式与盘面背景带入「交易录入」；不会自动保存">带入交易录入<ArrowRight size={14} aria-hidden="true" /></button>}
      </div>}
    </section>
  );
}
