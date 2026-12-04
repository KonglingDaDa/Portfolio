import type { AgentForecastBlock, AgentRunDetail, AgentStage1Diagnosis } from '../../contracts/types';
import { DIRECTION_LABEL, MARKET_STATE_LABEL, ORDER_TYPE_LABEL, asPercent } from './agentLabels';
import { fmtRatio } from './agentModel';
import { parseBarRange } from './barRefs';
import { ForceStage2Button } from './ExecutiveCard';
import { KRefText } from './KRefText';
import type { FocusBars } from './KRefText';
import { agentPrice, maskPrices } from './privacy';

function Meter({ label, value }: { label: string; value: number | null | undefined }) {
  const pct = asPercent(value);
  return <div className="ag-meter"><span>{label}</span>
    <meter min={0} max={100} value={pct ?? 0} aria-label={label}>{pct ?? 0}%</meter><b>{pct === null ? '—' : `${pct}%`}</b></div>;
}

function List({ title, items, zen, onFocus }: { title: string; items: readonly string[]; zen: boolean; onFocus: FocusBars | null }) {
  if (items.length === 0) return null;
  return <section className="ag-list"><h4>{title}</h4><ul>{items.map((t, i) => <li key={i}><KRefText text={t} zen={zen} onFocus={onFocus} /></li>)}</ul></section>;
}

function Forecast({ title, block, zen }: { title: string; block: AgentForecastBlock | null | undefined; zen: boolean }) {
  if (!block) return null;
  const head = block.unpredictable ? '不可预测' : [block.direction && DIRECTION_LABEL[block.direction], block.top_state && MARKET_STATE_LABEL[block.top_state]].filter(Boolean).join(' · ');
  return <section className="ag-forecast"><h4>{title} <small>{head || '—'}</small></h4>
    {block.probabilities.map((p) => { const pct = asPercent(p.pct) ?? 0; return <div key={p.key} className="ag-prob">
      <span>{maskPrices(p.label, zen)}</span><i aria-hidden="true" style={{ inlineSize: `${pct}%` }} /><b>{pct}%</b></div>; })}
    {block.reasoning && <p>{maskPrices(block.reasoning, zen)}</p>}</section>;
}

const FIELD_LABEL: Record<string, string> = { market_state: '盘面状态', direction: '方向', gate_result: '闸门', market_phase: '阶段', support_levels: '支撑', resistance_levels: '阻力' };

/** 阶段一市场结构诊断: context, patterns, signals, transition risk, incremental delta and the bar-by-bar readout. */
function Structure({ s1, zen, onFocus }: { s1: AgentStage1Diagnosis; zen: boolean; onFocus: FocusBars | null }) {
  const delta = s1.incremental_delta;
  return (
    <section className="ag-structure" aria-label="阶段一市场结构诊断" data-testid="agent-structure">
      <header className="ag-decision-head">
        <h3 className="ag-section-title">阶段一 · 市场结构</h3>
        <span className="ag-tag">{MARKET_STATE_LABEL[s1.market_state]}</span>
        <span className={`ag-tag is-${s1.direction}`}>{DIRECTION_LABEL[s1.direction]}</span>
        <span className="ag-tag">{s1.market_phase === 'transitioning' ? '转换中' : '稳定'}</span>
        <span className={`ag-tag${s1.gate_result === 'wait' ? ' is-warn' : ''}`}>闸门 {s1.gate_result === 'wait' ? '等待' : '通过'}</span>
      </header>
      {s1.context_summary && <p className="ag-reason"><KRefText text={s1.context_summary} zen={zen} onFocus={onFocus} /></p>}
      {s1.detected_patterns.length > 0 && <ul className="ag-chips" aria-label="识别形态">{s1.detected_patterns.map((p, i) => <li key={i} className="ag-tag">{maskPrices(p, zen)}</li>)}</ul>}
      <div className="ag-lists">
        <List title="关键信号" items={s1.key_signals} zen={zen} onFocus={onFocus} />
        <List title="状态转换风险" items={s1.transition_risk ? [s1.transition_risk] : []} zen={zen} onFocus={onFocus} />
      </div>
      {delta && <p className="ag-delta"><b>增量变化 +{delta.new_closed_bars} 根</b>
        {delta.changed_fields.length > 0 && <> · 变动：{delta.changed_fields.map((f) => FIELD_LABEL[f] ?? f).join('、')}</>}
        {delta.summary && <>：<KRefText text={delta.summary} zen={zen} onFocus={onFocus} /></>}</p>}
      {s1.bar_by_bar_summary.length > 0 && <div className="ag-table-wrap">
        <table className="ag-table ag-bars-table" data-testid="agent-bar-by-bar">
          <caption className="ag-sr">逐棒结构解读，点击棒号在左侧 K 线图定位</caption>
          <thead><tr><th scope="col">棒</th><th scope="col">角色</th><th scope="col">类型</th><th scope="col">结构影响</th><th scope="col">跟进</th><th scope="col">理由</th></tr></thead>
          <tbody>{s1.bar_by_bar_summary.map((b, i) => {
            const focus = parseBarRange(b.bar);
            return <tr key={`${b.bar}-${i}`}>
              <td className="ag-mono">{focus && onFocus
                ? <button type="button" className="ag-kref" onClick={() => onFocus(focus)} aria-label={`在 K 线图上定位 ${focus.label}`}>{b.bar}</button> : b.bar}</td>
              <td>{maskPrices(b.role, zen)}</td><td>{maskPrices(b.bar_type, zen)}</td><td>{maskPrices(b.context_effect, zen)}</td>
              <td>{maskPrices(b.follow_through, zen)}</td><td className="ag-reason-cell"><KRefText text={b.reason} zen={zen} onFocus={onFocus} /></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
  );
}

interface Props {
  detail: AgentRunDetail | null; zen: boolean; onFocus: FocusBars | null;
  /** 「强制深入阶段二推演」 when the run short-circuited (null hides it). */
  onForce: (() => void) | null; forcing: boolean;
}

/** 结构与预测: stage-1 structure + bar-by-bar readout, then the full stage-2 decision card and forecasts. */
export function DecisionTab({ detail, zen, onFocus, onForce, forcing }: Props) {
  const s1 = detail?.stage1 ?? null;
  const stage2 = detail?.stage2;
  if (!s1 && !stage2) return <p className="ag-empty">分析完成后显示阶段一市场结构诊断与阶段二挂单决策。</p>;
  const d = stage2?.decision;
  const cells = d ? [['入场', d.entry_price], ['止损', d.stop_loss_price], ['TP1', d.take_profit_price], ['TP2', d.take_profit_price_2]] as const : [];
  return (
    <div className="ag-decision">
      {s1 && <Structure s1={s1} zen={zen} onFocus={onFocus} />}
      {!d && <p className="ag-empty">{detail?.gate_short_circuited ? '阶段一判定等待，已本地合成观望结论。' : '阶段二决策生成中…'}</p>}
      {d && stage2 && <section className="ag-plan" aria-label="阶段二决策">
        <header className="ag-decision-head">
          <h3 className="ag-section-title">阶段二 · 决策</h3>
          <span className={`ag-order is-${d.order_type.toLowerCase()}`} data-testid="agent-order-type">{ORDER_TYPE_LABEL[d.order_type]}</span>
          {d.order_direction && <span className={`ag-dir is-${d.order_direction.toLowerCase()}`}>{d.order_direction === 'LONG' ? '▲ 做多' : '▼ 做空'}</span>}
          {d.overlay_carried && <span className="ag-tag">延续上轮挂单</span>}
          <span className="ag-spacer" />
          <span className="ag-rr">RR1 <b>{fmtRatio(d.risk_reward_ratio)}</b> · RR2 <b>{fmtRatio(d.planned_rr_2)}</b></span>
        </header>
        <dl className="ag-prices">{cells.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{agentPrice(value, zen)}</dd></div>)}</dl>
        {d.entry_rule && <p className="ag-rule"><b>入场规则</b>{d.entry_basis_bar && <> · 依据 <KRefText text={d.entry_basis_bar} zen={zen} onFocus={onFocus} /></>}：
          <KRefText text={d.entry_rule} zen={zen} onFocus={onFocus} /></p>}
        {onForce && <div className="ag-exec-actions"><ForceStage2Button onForce={onForce} forcing={forcing} /></div>}
        <div className="ag-meters">
          <Meter label="诊断置信度" value={d.diagnosis_confidence} /><Meter label="交易置信度" value={d.trade_confidence} /><Meter label="预估胜率" value={d.estimated_win_rate} />
        </div>
        {d.reasoning && <p className="ag-reason"><KRefText text={d.reasoning} zen={zen} onFocus={onFocus} /></p>}
        <div className="ag-lists">
          <List title="核心依据" items={d.key_factors} zen={zen} onFocus={onFocus} />
          <List title="观察要点" items={d.watch_points} zen={zen} onFocus={onFocus} />
          <List title="失效条件" items={d.invalidation_condition ? [d.invalidation_condition] : []} zen={zen} onFocus={onFocus} />
          <List title="风险评估" items={d.risk_assessment ? [d.risk_assessment] : []} zen={zen} onFocus={onFocus} />
        </div>
        <Forecast title="下一根 K 线预期" block={stage2.next_bar_forecast} zen={zen} />
        <Forecast title="下一盘面状态演变" block={stage2.next_state_forecast} zen={zen} />
      </section>}
    </div>
  );
}
