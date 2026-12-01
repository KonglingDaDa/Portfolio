import type { Direction, Instrument } from '../../contracts/types';
import { abs, add, div, fromInt, mul, neg, parseDec, sign, sub, toFixed, ZERO } from '../statistics/shared/decimal';
import type { Dec } from '../statistics/shared/decimal';

const futuresSuffix = /^(.+)[FGHJKMNQUVXZ][0-9]{1,2}$/;

/** Mirrors the backend lookup: exact symbol first, then a delivery-month suffix on a futures root. */
export function resolveInstrument(symbol: string, instruments: readonly Instrument[]): Instrument | null {
  const s = symbol.trim().toUpperCase();
  if (!s) return null;
  const active = instruments.filter((i) => i.is_active);
  const exact = active.find((i) => i.symbol === s);
  if (exact) return exact;
  const root = futuresSuffix.exec(s)?.[1];
  if (!root) return null;
  return active.find((i) => i.symbol === root && i.asset_class === 'FUTURES')
    ?? (active.filter((i) => i.root_symbol === root && i.asset_class === 'FUTURES').length === 1
      ? active.find((i) => i.root_symbol === root && i.asset_class === 'FUTURES') ?? null : null);
}

export interface LegDraft { key: number; at: string; originalAt?: string; atEdited?: boolean; action: 'BUY' | 'SELL'; qty: string; price: string; fee: string; note: string }

export interface Preview {
  gross: string | null; fees: string | null; net: string | null; risk1R: string | null; riskPerUnit: string | null;
  stopTicks: string | null; plannedR: string | null; realizedR: string | null; openQty: string | null;
  /** Quantity closed so far (EXECUTIONS only); openQty − closeQty is the remaining position. */
  closeQty: string | null;
  avgEntry: string | null; avgExit: string | null; direction: Direction | null; flat: boolean; warnings: string[];
}

const fix = (d: Dec | null, places = 6) => (d ? toFixed(d, places) : null);
const signed = (d: Dec, dir: Direction) => (dir === 'SHORT' ? mul(d, fromInt(-1)) : d);

function riskBlock(firstPrice: Dec, firstQty: Dec, stop: Dec | null, target: Dec | null, dir: Direction, inst: Instrument, net: Dec | null) {
  const m = parseDec(inst.multiplier) ?? fromInt(1);
  const out = { risk1R: null as Dec | null, riskPerUnit: null as Dec | null, stopTicks: null as Dec | null, plannedR: null as Dec | null, realizedR: null as Dec | null, warnings: [] as string[] };
  if (!stop || sign(firstQty) <= 0) return out;
  const move = (price: Dec) => mul(mul(sub(price, firstPrice), firstQty), m);
  const risk = abs(move(stop));
  if (sign(risk) === 0) { out.warnings.push('止损价等于首仓入场价，无法计算 1R。'); return out; }
  if (sign(signed(sub(stop, firstPrice), dir)) > 0) out.warnings.push(`止损价位于首仓入场价${dir === 'LONG' ? '上方' : '下方'}，请确认方向。`);
  out.risk1R = risk;
  out.riskPerUnit = div(risk, firstQty, 6);
  const tick = parseDec(inst.tick_size);
  if (tick && sign(tick) > 0) out.stopTicks = div(abs(sub(stop, firstPrice)), tick, 1);
  if (target) out.plannedR = div(abs(move(target)), risk, 4);
  if (net) out.realizedR = div(net, risk, 4);
  return out;
}

export function quickPreview(args: {
  inst: Instrument | null; dir: Direction; qty: string; entry: string; exit: string; stop: string; target: string; fees: string;
  netPnl: string | null; manualR: string;
}): Preview {
  const base: Preview = { gross: null, fees: null, net: null, risk1R: null, riskPerUnit: null, stopTicks: null, plannedR: null, realizedR: null,
    openQty: null, closeQty: null, avgEntry: null, avgExit: null, direction: args.dir, flat: true, warnings: [] };
  const { inst } = args;
  if (!inst) return base;
  const m = parseDec(inst.multiplier) ?? fromInt(1);
  const qty = parseDec(args.qty), entry = parseDec(args.entry), exit = parseDec(args.exit);
  const fee = parseDec(args.fees) ?? (qty && entry && exit ? mul(mul(qty, fromInt(2)), parseDec(inst.default_fee_per_unit) ?? ZERO) : ZERO);
  base.fees = fix(fee, 2);
  base.openQty = fix(qty, 4);
  base.avgEntry = args.entry || null;
  base.avgExit = args.exit || null;
  let net: Dec | null = null;
  if (qty && entry && exit) {
    const gross = mul(signed(sub(mul(exit, qty), mul(entry, qty)), args.dir), m);
    base.gross = fix(gross, 2);
    net = sub(gross, fee);
  }
  if (args.netPnl !== null) net = parseDec(args.netPnl);
  base.net = fix(net, 2);
  if (qty && entry) {
    const r = riskBlock(entry, qty, parseDec(args.stop), parseDec(args.target), args.dir, inst, net);
    Object.assign(base, { risk1R: fix(r.risk1R, 2), riskPerUnit: fix(r.riskPerUnit, 2), stopTicks: fix(r.stopTicks, 1), plannedR: fix(r.plannedR, 4), realizedR: fix(r.realizedR, 4) });
    base.warnings.push(...r.warnings);
  }
  if (args.manualR.trim()) base.realizedR = fix(parseDec(args.manualR), 4);
  return base;
}

/** Client preview of one position built from ordered fills (the backend remains the source of truth). */
export function legsPreview(legs: LegDraft[], inst: Instrument | null, stop: string, target: string, legTime: (leg: LegDraft) => string | null): Preview {
  const out: Preview = { gross: null, fees: null, net: null, risk1R: null, riskPerUnit: null, stopTicks: null, plannedR: null, realizedR: null,
    openQty: null, closeQty: null, avgEntry: null, avgExit: null, direction: null, flat: false, warnings: [] };
  if (!inst) return out;
  const valid = legs.flatMap((l) => {
    const at = legTime(l), qty = parseDec(l.qty), price = parseDec(l.price);
    if (!at || !qty || !price || sign(qty) <= 0) return [];
    // Both API timestamps and wall-clock conversions are UTC; pad their
    // fractional seconds so a whole-second fill sorts before a fractional one.
    const stamp = at.slice(0, 19) + (at.includes('.') ? at.slice(20, -1) : '').padEnd(9, '0');
    return [{ l, stamp, qty, price }];
  }).sort((a, b) => a.stamp.localeCompare(b.stamp));
  if (valid.length === 0) return out;
  const m = parseDec(inst.multiplier) ?? fromInt(1);
  const defaultFee = parseDec(inst.default_fee_per_unit) ?? ZERO;
  const first = valid[0];
  if (!first) return out;
  const opening = first.l.action;
  const dir: Direction = opening === 'BUY' ? 'LONG' : 'SHORT';
  let openQty = ZERO, openValue = ZERO, closeQty = ZERO, closeValue = ZERO, fees = ZERO;
  for (const [index, { l, qty, price }] of valid.entries()) {
    const explicitFee = parseDec(l.fee);
    const legFee = explicitFee ?? mul(defaultFee, qty);
    if (l.action === opening) {
      openQty = add(openQty, qty);
      openValue = add(openValue, mul(qty, price));
      fees = add(fees, legFee);
      continue;
    }
    const remaining = sub(openQty, closeQty);
    const flipped = sign(sub(qty, remaining)) > 0;
    const closed = flipped ? remaining : qty;
    closeQty = add(closeQty, closed);
    closeValue = add(closeValue, mul(closed, price));
    let closingFee = legFee;
    if (flipped) closingFee = explicitFee ? div(mul(explicitFee, closed), qty, 24 + explicitFee.s)! : mul(defaultFee, closed);
    fees = add(fees, closingFee);
    if (sign(sub(openQty, closeQty)) === 0) {
      if (flipped || index + 1 < valid.length) out.warnings.push('此处只预览第一笔；反手或归零后再开仓将另记交易。');
      break;
    }
  }
  out.direction = dir;
  out.fees = fix(fees, 2);
  out.openQty = fix(openQty, 4);
  out.closeQty = fix(closeQty, 4);
  out.avgEntry = fix(div(openValue, openQty, 6), 6);
  out.avgExit = sign(closeQty) > 0 ? fix(div(closeValue, closeQty, 6), 6) : null;
  const remaining = sub(openQty, closeQty);
  out.flat = sign(remaining) === 0;
  if (sign(remaining) > 0) out.warnings.push(`仍有 ${toFixed(remaining, 4).replace(/\.?0+$/, '')} 手未平仓，保存后为持仓中交易（不计入已平仓统计）。`);
  let net = neg(fees);
  if (sign(closeQty) > 0) {
    const cost = out.flat ? openValue : div(mul(openValue, closeQty), openQty, 24)!;
    const gross = mul(signed(sub(closeValue, cost), dir), m);
    out.gross = fix(gross, 2);
    net = sub(gross, fees);
  }
  out.net = fix(net, 2);
  const r = riskBlock(first.price, first.qty, parseDec(stop), parseDec(target), dir, inst, out.flat ? net : null);
  Object.assign(out, { risk1R: fix(r.risk1R, 2), riskPerUnit: fix(r.riskPerUnit, 2), stopTicks: fix(r.stopTicks, 1), plannedR: fix(r.plannedR, 4), realizedR: fix(r.realizedR, 4) });
  out.warnings.push(...r.warnings);
  return out;
}
