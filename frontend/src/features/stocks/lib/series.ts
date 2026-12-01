import type { Decimal, StockEquityPoint } from '../../../contracts/types';

// Non-monetary series math for charts (returns, drawdowns, excess). Money values are never
// summed here; they stay decimal strings and are formatted through money()/compactMoney().

export const num = (value: Decimal | null | undefined): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Underwater curve (in %, ≤ 0) of a cumulative-return series given in %. */
export function drawdownFromReturns(returns: (number | null)[]): (number | null)[] {
  let peak = -Infinity;
  return returns.map((r) => {
    if (r == null) return null;
    const wealth = 1 + r / 100;
    peak = Math.max(peak, wealth);
    return peak > 0 ? (wealth / peak - 1) * 100 : null;
  });
}

/** Geometric excess return (1+Rp)/(1+Rb) − 1, in %. */
export function geometricExcess(portfolio: number | null, benchmark: number | null): number | null {
  if (portfolio == null || benchmark == null || benchmark <= -100) return null;
  return ((1 + portfolio / 100) / (1 + benchmark / 100) - 1) * 100;
}

export interface DrawdownSpan { peak: string; trough: string; depth: number; recovery: string | null }

/** Deepest drawdown window from a drawdown_pct series (peak = last 0 before the trough). */
export function maxDrawdownSpan(points: { date: string; dd: number | null }[]): DrawdownSpan | null {
  let worst: DrawdownSpan | null = null;
  let peak: string | null = null;
  for (const p of points) {
    if (p.dd == null) continue;
    if (p.dd >= 0) { peak = p.date; continue; }
    if (!worst || p.dd < worst.depth) worst = { peak: peak ?? p.date, trough: p.date, depth: p.dd, recovery: null };
  }
  if (!worst) return null;
  const after = points.find((p) => p.date > worst.trough && p.dd != null && p.dd >= 0);
  return { ...worst, recovery: after?.date ?? null };
}

export function lastValue<T>(items: T[], pick: (item: T) => number | null): number | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item === undefined) continue;
    const v = pick(item);
    if (v != null) return v;
  }
  return null;
}

/** True when the benchmark curve is mostly empty (no historical closes stored). */
export function benchmarkMissing(points: StockEquityPoint[]): boolean {
  if (points.length < 3) return false;
  const filled = points.slice(1).filter((p) => p.spy_return_pct != null || p.qqq_return_pct != null).length;
  return filled < (points.length - 1) * 0.5;
}

/** Days between two ISO dates. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}
