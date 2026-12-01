import type { Decimal } from '../../contracts/types';

// Inline, engine-free row graphic (D1): a 6px stop / cost / price / target ruler.
// It exposes percentages only, so Zen mode never leaks a price.

const n = (value: Decimal | null | undefined) => (value == null ? null : Number(value));
const signedPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;

export interface RulerInput { stop: Decimal | null; avg: Decimal | null; price: Decimal | null; target: Decimal | null }

/** Distance figures shared by the ruler label and the plan card (percent of the current price). */
export function rulerDistances({ stop, avg, price, target }: RulerInput) {
  const p = n(price), s = n(stop), t = n(target), a = n(avg);
  if (p == null || p <= 0) return { stopPct: null, targetPct: null, costPct: null };
  return {
    stopPct: s != null ? ((s - p) / p) * 100 : null,
    targetPct: t != null ? ((t - p) / p) * 100 : null,
    costPct: a != null && a > 0 ? ((p - a) / a) * 100 : null,
  };
}

export function StockPriceRuler({ input, compact = false, symbol, alertPct, onSetPlan }: {
  input: RulerInput;
  compact?: boolean;
  symbol: string;
  /** Distance (in %) at which the stop end turns into a warning. */
  alertPct?: number;
  onSetPlan?: () => void;
}) {
  const p = n(input.price), s = n(input.stop), t = n(input.target), a = n(input.avg);
  const { stopPct, targetPct, costPct } = rulerDistances(input);
  const hasPlan = s != null || t != null;
  if (p == null) return <span className="pf-muted">—</span>;
  const values = [p, s, t, a].filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  const lo = Math.min(...values) * 0.98, hi = Math.max(...values) * 1.02;
  const at = (v: number) => `${Math.min(Math.max(((v - lo) / Math.max(hi - lo, 1e-9)) * 100, 0), 100).toFixed(2)}%`;
  const near = alertPct != null && stopPct != null && Math.abs(stopPct) <= alertPct;
  const parts = [`${symbol} 价格标尺`];
  if (stopPct != null) parts.push(`距止损 ${signedPct(stopPct)}`);
  if (targetPct != null) parts.push(`距目标 ${signedPct(targetPct)}`);
  if (costPct != null) parts.push(`相对均价 ${signedPct(costPct)}`);
  if (!hasPlan) parts.push('未设止损与目标');

  return (
    <div className={`pf-ruler${compact ? ' pf-ruler--compact' : ''}${hasPlan ? '' : ' is-unplanned'}`}>
      <span className={`pf-ruler-end is-neg${near ? ' is-alert' : ''}`}>{stopPct != null ? signedPct(stopPct) : '—'}</span>
      <span className="pf-ruler-track" role="img" aria-label={parts.join('，')}>
        {s != null && <i className="pf-ruler-zone is-stop" style={{ insetInlineEnd: `calc(100% - ${at(s)})` }} />}
        {t != null && <i className="pf-ruler-zone is-target" style={{ insetInlineStart: at(t) }} />}
        {s != null && <i className="pf-ruler-tick is-stop" style={{ insetInlineStart: at(s) }} />}
        {t != null && <i className="pf-ruler-tick is-target" style={{ insetInlineStart: at(t) }} />}
        {a != null && <i className="pf-ruler-avg" style={{ insetInlineStart: at(a) }} />}
        <i className="pf-ruler-now" style={{ insetInlineStart: at(p) }} />
      </span>
      {hasPlan || !onSetPlan
        ? <span className="pf-ruler-end is-pos">{targetPct != null ? signedPct(targetPct) : '—'}</span>
        : <button type="button" className="pf-ruler-set" onClick={(e) => { e.stopPropagation(); onSetPlan(); }} aria-label={`为 ${symbol} 设计划`}>设计划</button>}
    </div>
  );
}
