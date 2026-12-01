import { formatMoney } from '../../../components/layout/formatMoney';
import { APIRequestError } from '../../../contracts/api';
import type { Decimal } from '../../../contracts/types';
import { mul, round, sign } from './decimal';

/** Dollar amount rounded to cents; in Zen mode the real value never leaves this function. */
export function money(value: Decimal | null | undefined, zen: boolean): string {
  if (value == null) return '—';
  return formatMoney(round(value, 2), zen);
}

/** Signed dollar amount (`+$12.00` / `−$3.10`). */
export function signedMoney(value: Decimal | null | undefined, zen: boolean): string {
  if (value == null) return '—';
  const text = money(value, zen);
  return !zen && sign(value) > 0 ? `+${text}` : text;
}

/** Unit price with up to four fraction digits (stock prices are still dollar values). */
export function price(value: Decimal | null | undefined, zen: boolean): string {
  if (value == null) return '—';
  if (zen) return formatMoney(value, true);
  const rounded = round(value, 4).replace(/(\.\d{2}\d*?)0+$/, '$1');
  return formatMoney(rounded, false);
}

/** Percentages use the API's 0–100 scale. */
export function pct(value: Decimal | null | undefined, digits = 2, signed = false): string {
  if (value == null) return '—';
  const text = round(value, digits);
  const prefix = signed && sign(value) > 0 ? '+' : '';
  return `${prefix}${text.replace('-', '−')}%`;
}

export function quantity(value: Decimal | null | undefined): string {
  if (value == null) return '—';
  const [whole = '0', fraction] = value.replace('-', '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value.startsWith('-') ? '−' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

export function tone(value: Decimal | null | undefined): string {
  if (value == null) return '';
  const s = sign(value);
  return s > 0 ? 'is-pos' : s < 0 ? 'is-neg' : '';
}

const timestampFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const timestampSecFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Timestamps are shown in exchange time (America/New_York). */
export function dateTime(ts: string): string {
  return timestampFormat.format(new Date(ts));
}
export function dayET(ts: string | Date = new Date()): string {
  return dayFormat.format(typeof ts === 'string' ? new Date(ts) : ts);
}

/** Converts a `datetime-local` value interpreted in New York time to an RFC3339 UTC instant. */
export function etLocalToUTC(local: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(local);
  if (!match) return null;
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  const h = Number(match[4]);
  const mi = Number(match[5]);
  const sec = match[6] ? Number(match[6]) : 0;
  const ms = match[7] ? Number(match[7].padEnd(3, '0')) : 0;
  let guess = Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  for (let i = 0; i < 2; i++) guess = Date.UTC(y, mo - 1, d, h, mi, sec, ms) - offsetMinutes(guess) * 60_000;
  return new Date(guess).toISOString();
}
export function utcToETLocal(ts: string): string {
  const parsed = new Date(ts);
  if (parsed.getUTCSeconds() !== 0 || parsed.getUTCMilliseconds() !== 0) {
    return timestampSecFormat.format(parsed).replace(' ', 'T');
  }
  return timestampFormat.format(parsed).replace(' ', 'T');
}
function offsetMinutes(instant: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return (asUTC - Math.floor(instant / 60_000) * 60_000) / 60_000;
}

const codeText: Partial<Record<string, string>> = {
  CONFLICT: '数据冲突',
  NOT_FOUND: '记录不存在',
  INVALID_REQUEST: '输入不合法',
  AI_UNCONFIGURED: 'AI 接口未配置',
  UPSTREAM_ERROR: '上游服务错误',
  TIMEOUT: '请求超时',
};

/** Human-readable error text; the backend message is kept verbatim for diagnosis. */
export function errorText(error: unknown): string {
  if (error instanceof APIRequestError) {
    const label = codeText[error.code];
    return label ? `${label}：${error.message}` : error.message;
  }
  if (error instanceof Error) return error.message;
  return '未知错误';
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Compact dollar label for chart markers and bars (`$25.0k`, `−$1.2M`); exact decimal scaling, masked in Zen mode. */
export function compactMoney(value: Decimal | null | undefined, zen: boolean, signed = false): string {
  if (value == null) return '—';
  if (zen) return '$••••';
  const magnitude = value.replace('-', '');
  const negative = sign(value) < 0;
  const prefix = negative ? '−' : signed && sign(value) > 0 ? '+' : '';
  const whole = magnitude.split('.')[0] ?? '0';
  if (whole.length > 6) return `${prefix}$${round(mul(magnitude, '0.000001'), 2)}M`;
  if (whole.length > 3) return `${prefix}$${round(mul(magnitude, '0.001'), 1)}k`;
  return `${prefix}$${round(magnitude, whole.length > 1 ? 0 : 2)}`;
}

/** Percentage points from a float difference (`+9.6 pp`). */
export function pp(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)} pp`;
}

/** Percent from a float (non-monetary ratios such as risk statistics). */
export function fpct(value: number | null | undefined, digits = 2, signed = false): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const prefix = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  return `${prefix}${Math.abs(value).toFixed(digits)}%`;
}

/** Unit price rounded to cents for tables; the 4-digit value goes into `title` (masked in Zen mode). */
export function price2(value: Decimal | null | undefined, zen: boolean): string {
  if (value == null) return '—';
  return formatMoney(round(value, 2), zen);
}
