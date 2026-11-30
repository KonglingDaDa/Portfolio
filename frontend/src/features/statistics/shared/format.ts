import { formatMoney } from '../../../components/layout/AppShellContext';
import type { Decimal, Unit } from '../../../contracts/types';
import { abs, div, parseDec, round, sign, sub, toFixed, toPlain } from './decimal';

export const MINUS = '−';
export type Tone = 'positive' | 'negative' | 'neutral';

export function tone(value: Decimal | null | undefined): Tone {
  const d = parseDec(value);
  if (!d) return 'neutral';
  const s = sign(round(d, 6));
  return s > 0 ? 'positive' : s < 0 ? 'negative' : 'neutral';
}
export const toneClass = (value: Decimal | null | undefined) => `ix-${tone(value)}`;

function signed(value: Decimal | null | undefined, places: number, suffix = '', plus = true): string {
  const d = parseDec(value);
  if (!d) return '—';
  const text = toFixed(abs(d), places);
  const s = sign(round(d, places));
  return `${s < 0 ? MINUS : s > 0 && plus ? '+' : ''}${text}${suffix}`;
}

/** R multiple, e.g. "+1.75R". Never secret, so it is visible in Zen mode. */
export const fmtR = (value: Decimal | null | undefined, places = 2) => signed(value, places, 'R');

/** Signed dollars rounded to cents, routed through the shell's privacy-aware formatter. */
export function fmtMoney(value: Decimal | null | undefined, zen: boolean, plus = true): string {
  const d = parseDec(value);
  if (!d) return '—';
  const text = formatMoney(toFixed(round(d, 2), 2), zen);
  return plus && !zen && sign(round(d, 2)) > 0 ? `+${text}` : text;
}

export const fmtUnit = (value: Decimal | null | undefined, unit: Unit, zen: boolean) =>
  unit === 'R' ? fmtR(value) : fmtMoney(value, zen);

/** Short dollars for dense cells: "+$4.21k" / "−$903". Zen-safe. */
export function fmtMoneyCompact(value: Decimal | null | undefined, zen: boolean): string {
  const d = parseDec(value);
  if (!d) return '—';
  if (zen) return '$••••';
  const s = sign(round(d, 0));
  const a = abs(d);
  const thousand = parseDec('1000');
  const big = thousand && sign(sub(a, thousand)) >= 0;
  const body = big && thousand ? `${toFixed(div(a, thousand, 4) ?? a, 2)}k` : toFixed(a, 0);
  return `${s < 0 ? MINUS : s > 0 ? '+' : ''}$${body}`;
}
export const fmtUnitCompact = (value: Decimal | null | undefined, unit: Unit, zen: boolean) =>
  unit === 'R' ? fmtR(value) : fmtMoneyCompact(value, zen);

export function fmtPct(value: Decimal | null | undefined, places = 1) {
  const d = parseDec(value);
  return d ? `${toFixed(d, places)}%` : '—';
}
export function fmtRatio(value: Decimal | null | undefined, places = 2) {
  const d = parseDec(value);
  return d ? toFixed(d, places).replace('-', MINUS) : '—';
}
export function fmtPrice(value: Decimal | null | undefined, zen = false) {
  const d = parseDec(value);
  return d ? (zen ? '$••••' : toPlain(d, 6, 2).replace('-', MINUS)) : '—';
}
export function fmtQty(value: Decimal | null | undefined) {
  const d = parseDec(value);
  return d ? toPlain(d, 4) : '—';
}

/** Chart coordinates only. Display text must use the string formatters above. */
export function num(value: Decimal | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const etParts = (ts: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'America/New_York', hour12: false, ...options,
}).format(new Date(ts));
export const fmtETTime = (ts: string | null | undefined) => ts ? etParts(ts, { hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtETDateTime = (ts: string | null | undefined) => ts ? etParts(ts, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

export function holdMinutes(opened: string, closed: string | null) {
  if (!closed) return '持仓中';
  const minutes = (new Date(closed).getTime() - new Date(opened).getTime()) / 60000;
  if (!Number.isFinite(minutes)) return '—';
  return minutes >= 60 ? `${(minutes / 60).toFixed(1)} 小时` : `${minutes.toFixed(1)} 分钟`;
}

export const weekdayLabel = (day: string) => ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][new Date(`${day}T00:00:00Z`).getUTCDay()] ?? '';
