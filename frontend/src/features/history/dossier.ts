import type { Decimal, TradeDetail } from '../../contracts/types';
import { add, mul, parseDec, sign, sub, toFixed, toPlain, ZERO } from '../statistics/shared/decimal';
import { isoToZoned } from '../statistics/shared/time';

const checklistMarker = '<!-- entry-checklist -->';

/** Splits notes_md into the free-form note and the entry checklist written by the entry form. */
export function splitTradeNotes(md: string) {
  const at = md.indexOf(checklistMarker);
  if (at < 0) return { notes: md.trim(), tail: '', checks: [] as { label: string; done: boolean }[] };
  const tail = md.slice(at);
  const checks = [...tail.matchAll(/^- \[( |x|X)\] (.+)$/gm)].map((m) => ({ label: m[2]?.trim() ?? '', done: m[1] !== ' ' }));
  return { notes: md.slice(0, at).trim(), tail, checks };
}

export interface PositionStep { id: string; before: string; after: string; opening: boolean }

/** Position path 0→2→6→0 per fill plus the first-entry vs scale-in gross split (exact decimals). */
export function positionPath(trade: TradeDetail) {
  const legs = [...trade.executions].sort((a, b) => a.sort_order - b.sort_order || a.executed_at.localeCompare(b.executed_at));
  const openingAction = trade.direction === 'LONG' ? 'BUY' : 'SELL';
  let held = ZERO, max = ZERO, adds = -1, exits = 0;
  const steps: PositionStep[] = [];
  for (const leg of legs) {
    const qty = parseDec(leg.qty) ?? ZERO;
    const before = held;
    const opening = leg.action === openingAction;
    held = opening ? add(held, qty) : sub(held, qty);
    if (opening) adds += 1; else exits += 1;
    if (sign(sub(held, max)) > 0) max = held;
    steps.push({ id: leg.id, before: toPlain(before, 4), after: toPlain(held, 4), opening });
  }
  const first = legs.find((leg) => leg.action === openingAction);
  let firstGross: Decimal | null = null, addsGross: Decimal | null = null;
  const exit = parseDec(trade.avg_exit_price), gross = parseDec(trade.gross_pnl), m = parseDec(trade.multiplier_snapshot);
  const firstPrice = parseDec(first?.price), firstQty = parseDec(first?.qty);
  if (adds > 0 && exit && gross && m && firstPrice && firstQty) {
    const move = trade.direction === 'LONG' ? sub(exit, firstPrice) : sub(firstPrice, exit);
    const fg = mul(mul(move, firstQty), m);
    firstGross = toFixed(fg, 2);
    addsGross = toFixed(sub(gross, fg), 2);
  }
  return {
    steps, adds: Math.max(adds, 0), exits, firstQty: first ? toPlain(parseDec(first.qty) ?? ZERO, 4) : null,
    maxQty: legs.length ? toPlain(max, 4) : null, firstGross, addsGross,
  };
}

/** "YYYY-MM-DD HH:mm:ss" in New York time. */
export const etFull = (ts: string | null) => (ts ? isoToZoned(ts, 'America/New_York').replace('T', ' ') : '');
export const etDate = (ts: string | null) => etFull(ts).slice(0, 10);

/** Same New York session buckets as the backend (tradequery.Session). */
export function sessionOf(ts: string): string {
  const wall = isoToZoned(ts, 'America/New_York');
  const minute = Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16));
  if (minute < 9 * 60 + 30 || minute >= 16 * 60) return 'ETH';
  if (minute < 11 * 60) return 'OPEN';
  if (minute < 13 * 60 + 30) return 'MIDDAY';
  return 'CLOSE';
}

/** Same holding buckets as the backend (tradequery.HoldBucket). */
export function holdBucketOf(opened: string, closed: string | null): string | null {
  if (!closed) return null;
  const minutes = (Date.parse(closed) - Date.parse(opened)) / 60000;
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 5) return '<5m';
  if (minutes < 15) return '5–15m';
  if (minutes < 30) return '15–30m';
  if (minutes < 60) return '30–60m';
  return '60m+';
}
