import type { AgentForecastBlock, AgentRunDetail } from '../../contracts/types';
import { DIRECTION_LABEL, MARKET_STATE_LABEL, ORDER_TYPE_LABEL, asPercent } from './agentLabels';
import { agentPrice, maskPrices } from './privacy';

function Meter({ label, value }: { label: string; value: number | null | undefined }) {
  const pct = asPercent(value);
  return <div className="ag-meter"><span>{label}</span>
    <meter min={0} max={100} value={pct ?? 0} aria-label={label}>{pct ?? 0}%</meter><b>{pct === null ? '—' : `${pct}%`}</b></div>;
}

function List({ title, items, zen }: { title: string; items: readonly string[]; zen: boolean }) {
  if (items.length === 0) return null;
  return <section className="ag-list"><h4>{title}</h4><ul>{items.map((t, i) => <li key={i}>{maskPrices(t, zen)}</li>)}</ul></section>;
}

function Forecast({ title, block, zen }: { title: string; block: AgentForecastBlock | null | undefined; zen: boolean }) {
  if (!block) return null;
  const head = block.unpredictable ? '不可预测' : [block.direction && DIRECTION_LABEL[block.direction], block.top_state && MARKET_STATE_LABEL[block.top_state]].filter(Boolean).join(' · ');
  return <section className="ag-forecast"><h4>{title} <small>{head || '—'}</small></h4>
    {block.probabilities.map((p) => { const pct = asPercent(p.pct) ?? 0; return <div key={p.key} className="ag-prob">
      <span>{maskPrices(p.label, zen)}</span><i aria-hidden="true" style={{ inlineSize: `${pct}%` }} /><b>{pct}%</b></div>; })}
    {block.reasoning && <p>{maskPrices(block.reasoning, zen)}</p>}</section>;
}

/** 决策卡片: order type, direction, four price cells, R:R, confidences, basis / watch / invalidation, forecasts. */
export function DecisionTab({ detail, zen }: { detail: AgentRunDetail | null; zen: boolean }) {
  const stage2 = detail?.stage2;
  if (!stage2) {
    return <p className="ag-empty">{detail?.gate_short_circuited ? '阶段一判定等待，已本地合成观望结论。' : '两阶段分析完成后显示挂单决策。'}</p>;
  }
  const d = stage2.decision;
  const cells = [['入场', d.entry_price], ['止损', d.stop_loss_price], ['TP1', d.take_profit_price], ['TP2', d.take_profit_price_2]] as const;
  return (
    <div className="ag-decision">
      <header className="ag-decision-head">
        <span className={`ag-order is-${d.order_type.toLowerCase()}`} data-testid="agent-order-type">{ORDER_TYPE_LABEL[d.order_type]}</span>
        {d.order_direction && <span className={`ag-dir is-${d.order_direction.toLowerCase()}`}>{d.order_direction === 'LONG' ? '▲ 做多' : '▼ 做空'}</span>}
        {d.overlay_carried && <span className="ag-tag">延续上轮挂单</span>}
        <span className="ag-spacer" />
        <span className="ag-rr">RR1 <b>{d.risk_reward_ratio ?? '—'}</b> · RR2 <b>{d.planned_rr_2 ?? '—'}</b></span>
      </header>
      <dl className="ag-prices">{cells.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{agentPrice(value, zen)}</dd></div>)}</dl>
      {d.entry_rule && <p className="ag-rule"><b>入场规则</b>{d.entry_basis_bar && <> · 依据 {d.entry_basis_bar}</>}：{maskPrices(d.entry_rule, zen)}</p>}
      <div className="ag-meters">
        <Meter label="诊断置信度" value={d.diagnosis_confidence} /><Meter label="交易置信度" value={d.trade_confidence} /><Meter label="预估胜率" value={d.estimated_win_rate} />
      </div>
      {d.reasoning && <p className="ag-reason">{maskPrices(d.reasoning, zen)}</p>}
      <div className="ag-lists">
        <List title="核心依据" items={d.key_factors} zen={zen} />
        <List title="观察要点" items={d.watch_points} zen={zen} />
        <List title="失效条件" items={d.invalidation_condition ? [d.invalidation_condition] : []} zen={zen} />
        <List title="风险评估" items={d.risk_assessment ? [d.risk_assessment] : []} zen={zen} />
      </div>
      <Forecast title="下一根 K 线预期" block={stage2.next_bar_forecast} zen={zen} />
      <Forecast title="下一盘面状态演变" block={stage2.next_state_forecast} zen={zen} />
    </div>
  );
}
