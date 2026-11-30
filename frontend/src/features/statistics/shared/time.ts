// Wall-clock <-> instant conversion for an IANA zone without a date library.

const wallPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function zoneParts(zone: string, date: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

function offsetMs(zone: string, instant: number) {
  const p = zoneParts(zone, new Date(instant));
  const asUTC = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return asUTC - Math.floor(instant / 1000) * 1000;
}

/** "2026-11-26T09:30[:15]" interpreted in `zone` → RFC3339 UTC string, or null if malformed. */
export function zonedToISO(local: string, zone: string): string | null {
  const m = wallPattern.exec(local);
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? '0'));
  let guess = wall - offsetMs(zone, wall);
  guess = wall - offsetMs(zone, guess);
  const date = new Date(guess);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** RFC3339 instant → "YYYY-MM-DDTHH:mm:ss" wall clock in `zone`. */
export function isoToZoned(iso: string, zone: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const p = zoneParts(zone, date);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`;
}

/** CME-style trading day: futures opened at/after 18:00 ET belong to the next session. */
export function tradingDayOf(iso: string | null, futures: boolean): string | null {
  if (!iso) return null;
  const wall = isoToZoned(iso, 'America/New_York');
  if (!wall) return null;
  const day = wall.slice(0, 10);
  if (!futures || Number(wall.slice(11, 13)) < 18) return day;
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export const timeZones = [
  { value: 'America/New_York', label: '美东 ET（America/New_York）' },
  { value: 'America/Chicago', label: '美中 CT（America/Chicago）' },
  { value: 'Asia/Shanghai', label: '北京时间（Asia/Shanghai）' },
  { value: 'UTC', label: 'UTC' },
] as const;
