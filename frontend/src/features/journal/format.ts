import { formatMoney } from '../../components/layout/formatMoney';
import type { Decimal } from '../../contracts/types';

/*
 * Exact decimal helpers. Money arrives as decimal strings; aggregations here use
 * BigInt fixed-point arithmetic so no dollar amount is ever routed through a float.
 */
const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?$/;

interface ParsedDecimal { negative: boolean; digits: bigint; scale: number }

function parseDecimal(value: Decimal): ParsedDecimal {
  const match = decimalPattern.exec(value.trim());
  if (!match) throw new TypeError(`Expected a plain decimal, got "${value}"`);
  const fraction = match[3] ?? '';
  return { negative: match[1] === '-', digits: BigInt(`${match[2] ?? '0'}${fraction}`), scale: fraction.length };
}

function scaled(value: ParsedDecimal, scale: number) {
  const magnitude = value.digits * 10n ** BigInt(scale - value.scale);
  return value.negative ? -magnitude : magnitude;
}

function render(units: bigint, scale: number): Decimal {
  const negative = units < 0n;
  const text = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = scale === 0 ? text : text.slice(0, -scale);
  const fraction = scale === 0 ? '' : `.${text.slice(-scale)}`;
  return `${negative && units !== 0n ? '-' : ''}${whole}${fraction}`;
}

export function addDecimals(values: readonly (Decimal | null | undefined)[]): Decimal {
  const parsed = values.filter((value): value is Decimal => value != null).map(parseDecimal);
  const scale = Math.max(2, ...parsed.map((value) => value.scale));
  return render(parsed.reduce((sum, value) => sum + scaled(value, scale), 0n), scale);
}

/** Round half away from zero to a fixed number of places. */
export function roundDecimal(value: Decimal, places: number): Decimal {
  const parsed = parseDecimal(value);
  if (parsed.scale <= places) return render(scaled(parsed, places), places);
  const drop = 10n ** BigInt(parsed.scale - places);
  let kept = parsed.digits / drop;
  if ((parsed.digits % drop) * 2n >= drop) kept += 1n;
  return render(parsed.negative ? -kept : kept, places);
}

/** Round, then strip trailing fraction zeros down to `minPlaces`. */
export function trimDecimal(value: Decimal, maxPlaces: number, minPlaces = 0): Decimal {
  const rounded = roundDecimal(value, maxPlaces);
  if (!rounded.includes('.')) return rounded;
  let [whole = '0', fraction = ''] = rounded.split('.');
  while (fraction.length > minPlaces && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  return fraction ? `${whole}.${fraction}` : whole;
}

export function decimalSign(value: Decimal | null | undefined): -1 | 0 | 1 {
  if (value == null) return 0;
  const parsed = parseDecimal(value);
  if (parsed.digits === 0n) return 0;
  return parsed.negative ? -1 : 1;
}

export function compareDecimals(a: Decimal, b: Decimal) {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const scale = Math.max(left.scale, right.scale);
  const diff = scaled(left, scale) - scaled(right, scale);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
}

export function negateDecimal(value: Decimal): Decimal {
  return value.startsWith('-') ? value.slice(1) : `-${value}`;
}

export function subtractDecimals(a: Decimal, b: Decimal): Decimal { return addDecimals([a, negateDecimal(b)]); }

export function multiplyDecimals(values: readonly Decimal[]): Decimal {
  let units = 1n;
  let scale = 0;
  for (const value of values) {
    const parsed = parseDecimal(value);
    units *= parsed.negative ? -parsed.digits : parsed.digits;
    scale += parsed.scale;
  }
  return render(units, scale);
}

export function isDecimalText(value: string) { return decimalPattern.test(value.trim()); }

export function toneClass(value: Decimal | null | undefined) {
  const sign = decimalSign(value);
  return sign > 0 ? 'is-pos' : sign < 0 ? 'is-neg' : 'is-flat';
}

function group(whole: string) { return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

/** Money text, always via formatMoney so Zen mode never reaches the DOM with a real amount. */
export function money(value: Decimal | null | undefined, zen: boolean, signed = false): string {
  if (value == null) return '—';
  if (zen) return formatMoney(value, true);
  const text = formatMoney(roundDecimal(value, 2), false);
  return signed && decimalSign(value) > 0 ? `+${text}` : text;
}

/** R multiples are risk units, not dollar amounts. */
export function rText(value: Decimal | null | undefined, places = 2): string {
  if (value == null) return '—';
  const sign = decimalSign(value);
  const body = trimDecimal(value.replace(/^-/, ''), places, Math.min(places, 2));
  return `${sign > 0 ? '+' : sign < 0 ? '−' : ''}${body}R`;
}

export function pctText(value: Decimal | null | undefined, places = 1): string {
  if (value == null) return '—';
  return `${trimDecimal(value, places)}%`;
}

export function numText(value: Decimal | null | undefined, places = 2): string {
  if (value == null) return '—';
  const text = trimDecimal(value, places);
  const negative = text.startsWith('-');
  const [whole = '0', fraction] = text.replace(/^-/, '').split('.');
  return `${negative ? '−' : ''}${group(whole)}${fraction ? `.${fraction}` : ''}`;
}

export function qtyText(value: Decimal | null | undefined, places = 4): string {
  return value == null ? '—' : `${numText(value, places)} 手`;
}

/** Only for visual proportions (bar heights). Never rendered as text. */
export function magnitude(value: Decimal | null | undefined) {
  if (value == null) return 0;
  return Math.abs(Number.parseFloat(value)) || 0;
}

/* ---------- Eastern-time calendar helpers ---------- */

export const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const zone = 'America/New_York';
const wallFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function wall(date: Date) {
  const parts = wallFormat.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute'), second: pick('second') };
}

const pad = (value: number) => String(value).padStart(2, '0');

export function todayET() {
  const now = wall(new Date());
  return `${now.year}-${pad(now.month)}-${pad(now.day)}`;
}

export function etClock(timestamp: string | null | undefined) {
  if (!timestamp) return '—';
  const at = new Date(timestamp);
  if (!Number.isFinite(at.getTime())) return '—';
  const value = wall(at);
  return `${pad(value.hour)}:${pad(value.minute)}`;
}

export function etClockSeconds(timestamp: string) {
  const value = wall(new Date(timestamp));
  return `${pad(value.hour)}:${pad(value.minute)}:${pad(value.second)}`;
}

/** Converts an Eastern wall-clock date/time to an RFC3339 UTC instant (DST-aware). */
export function easternToISO(day: string, clock: string) {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const [hour = 0, minute = 0] = clock.split(':').map(Number);
  const target = Date.UTC(year, month - 1, date, hour, minute);
  let guess = target;
  for (let pass = 0; pass < 3; pass += 1) {
    const seen = wall(new Date(guess));
    const seenUTC = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    if (seenUTC === target) break;
    guess += target - seenUTC;
  }
  return new Date(guess).toISOString();
}

export function minutesBetween(from: string, to: string | null) {
  if (!to) return null;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Number.isFinite(ms) && ms >= 0 ? ms / 60000 : null;
}

export function durationText(minutes: number | null) {
  if (minutes == null) return '—';
  if (minutes < 1) return `${Math.round(minutes * 60)} 秒`;
  if (minutes < 120) return `${minutes.toFixed(1)} 分钟`;
  return `${(minutes / 60).toFixed(1)} 小时`;
}

function parseDay(day: string) {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function formatDay(date: Date) { return date.toISOString().slice(0, 10); }

export function shiftDay(day: string, delta: number) {
  const date = parseDay(day);
  date.setUTCDate(date.getUTCDate() + delta);
  return formatDay(date);
}

export function weekdayOf(day: string) { return parseDay(day).getUTCDay(); }

export function mondayOf(day: string) { return shiftDay(day, -((weekdayOf(day) + 6) % 7)); }

/** Monday-first weeks (Mon–Fri shown) covering the month of `day`. */
export function monthWeeks(day: string) {
  const first = `${day.slice(0, 7)}-01`;
  const weeks: string[][] = [];
  let monday = mondayOf(first);
  while (monday.slice(0, 7) <= day.slice(0, 7)) {
    const week = Array.from({ length: 5 }, (_, index) => shiftDay(monday, index));
    if (week.some((entry) => entry.slice(0, 7) === day.slice(0, 7))) weeks.push(week);
    monday = shiftDay(monday, 7);
  }
  return weeks;
}

export function dayTitle(day: string) {
  const date = parseDay(day);
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 · ${WEEKDAY_CN[date.getUTCDay()]}`;
}
