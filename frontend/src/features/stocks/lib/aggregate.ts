import type { AssetClass, Decimal, HoldingPosition } from '../../../contracts/types';
import { add, compare, sign, sum } from './decimal';
import { num } from './series';

// Holdings rolled up per symbol across accounts (treemap, contribution bars, concentration).

export interface SymbolExposure {
  symbol: string;
  name: string;
  /** Account with the largest position (deep-link target). */
  accountId: string;
  assetClass: AssetClass | 'UNKNOWN';
  market: Decimal | null;
  cost: Decimal;
  unrealized: Decimal | null;
  dayPnl: Decimal | null;
  dayPct: number | null;
  unrealizedPct: number | null;
  weightPct: number | null;
}

export const holdingKey = (h: Pick<HoldingPosition, 'account_id' | 'symbol'>) => `${h.account_id}:${h.symbol}`;

export function exposures(holdings: HoldingPosition[], classes: Map<string, AssetClass>): SymbolExposure[] {
  const groups = new Map<string, HoldingPosition[]>();
  for (const h of holdings) {
    if (h.status !== 'OPEN') continue;
    groups.set(h.symbol, [...(groups.get(h.symbol) ?? []), h]);
  }
  return [...groups.entries()].map(([symbol, rows]): SymbolExposure => {
    const priced = rows.every((r) => r.market_value != null);
    const market = priced ? sum(rows.map((r) => r.market_value ?? '0')) : null;
    const cost = sum(rows.map((r) => r.cost_basis));
    const unrealized = priced ? sum(rows.map((r) => r.unrealized_pnl ?? '0')) : null;
    const dayKnown = rows.every((r) => r.day_pnl != null);
    const largest = [...rows].sort((a, b) => compare(b.market_value ?? b.cost_basis, a.market_value ?? a.cost_basis))[0] ?? rows[0];
    const weights = rows.map((r) => num(r.portfolio_weight_pct));
    const costN = num(cost);
    return {
      symbol,
      name: rows[0]?.name ?? symbol,
      accountId: largest?.account_id ?? '',
      assetClass: classes.get(symbol) ?? 'UNKNOWN',
      market, cost, unrealized,
      dayPnl: dayKnown ? sum(rows.map((r) => r.day_pnl ?? '0')) : null,
      dayPct: num(rows[0]?.day_change_pct ?? null),
      unrealizedPct: unrealized != null && costN && costN > 0 ? ((num(unrealized) ?? 0) / costN) * 100 : null,
      weightPct: weights.every((w) => w != null) ? weights.reduce<number>((a, w) => a + (w ?? 0), 0) : null,
    };
  }).sort((a, b) => compare(b.market ?? b.cost, a.market ?? a.cost));
}

export function totalOf(values: (Decimal | null)[]): Decimal | null {
  return values.every((v) => v != null) ? values.reduce<Decimal>((acc, v) => add(acc, v ?? '0'), '0') : null;
}

export const isPositive = (v: Decimal | null) => v != null && sign(v) > 0;
