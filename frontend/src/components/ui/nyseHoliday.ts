const SPECIAL_CLOSURES = new Set<string>([
  '2025-01-09',
  '2018-12-05',
  '2012-10-29',
  '2012-10-30',
  '2007-01-02',
  '2004-06-11',
  '2001-09-11',
  '2001-09-12',
  '2001-09-13',
  '2001-09-14',
]);

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtUTC(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function easterSundayUTC(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const cRem = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(cRem / 4);
  const k = cRem % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function observedHolidayUTC(year: number, month1: number, day: number): string {
  const d = new Date(Date.UTC(year, month1 - 1, day));
  const wd = d.getUTCDay();
  if (wd === 6) d.setUTCDate(d.getUTCDate() - 1);
  else if (wd === 0) d.setUTCDate(d.getUTCDate() + 1);
  return fmtUTC(d);
}

/** Returns a short Chinese holiday reason when `yyyyMmDd` is a weekday NYSE full-day closure, or null if open / weekend. */
export function nyseHolidayLabel(yyyyMmDd: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return null;
  if (SPECIAL_CLOSURES.has(yyyyMmDd)) return '特别休市';
  if (month === 1 && (day === 1 || (day === 2 && wd === 1))) return '元旦休市';
  if (month === 1 && wd === 1 && day >= 15 && day <= 21) return '马丁·路德·金日休市';
  if (month === 2 && wd === 1 && day >= 15 && day <= 21) return '总统日休市';
  if (month === 5 && wd === 1 && day >= 25) return '阵亡将士纪念日休市';
  if (year >= 2022 && yyyyMmDd === observedHolidayUTC(year, 6, 19)) return '六月节休市';
  if (yyyyMmDd === observedHolidayUTC(year, 7, 4)) return '独立日休市';
  if (month === 9 && wd === 1 && day <= 7) return '劳动节休市';
  if (month === 11 && wd === 4 && day >= 22 && day <= 28) return '感恩节休市';
  if (yyyyMmDd === observedHolidayUTC(year, 12, 25)) return '圣诞节休市';
  const goodFriday = easterSundayUTC(year);
  goodFriday.setUTCDate(goodFriday.getUTCDate() - 2);
  if (yyyyMmDd === fmtUTC(goodFriday)) return '耶稣受难日休市';
  return null;
}

export function isNYSESessionDay(yyyyMmDd: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  return nyseHolidayLabel(yyyyMmDd) === null;
}
