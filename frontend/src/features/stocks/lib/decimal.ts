// Exact decimal-string arithmetic for display rounding and form helpers.
// Money never passes through JS floating point: values are BigInt-scaled.

interface Scaled { n: bigint; s: number }

const pattern = /^([+-]?)(\d*)(?:\.(\d*))?$/;

function parse(value: string): Scaled | null {
  const match = pattern.exec(value.trim());
  if (!match) return null;
  const whole = match[2] ?? '';
  const fraction = match[3] ?? '';
  if (whole === '' && fraction === '') return null;
  const digits = `${whole}${fraction}`.replace(/^0+(?=\d)/, '') || '0';
  const n = BigInt(digits);
  return { n: match[1] === '-' ? -n : n, s: fraction.length };
}

function scale(v: Scaled, s: number): bigint {
  return v.n * 10n ** BigInt(s - v.s);
}

function format(v: Scaled): string {
  const negative = v.n < 0n;
  let digits = (negative ? -v.n : v.n).toString();
  if (v.s > 0) {
    digits = digits.padStart(v.s + 1, '0');
    const whole = digits.slice(0, -v.s);
    const fraction = digits.slice(-v.s).replace(/0+$/, '');
    digits = fraction ? `${whole}.${fraction}` : whole;
  }
  return negative && digits !== '0' ? `-${digits}` : digits;
}

function need(value: string): Scaled {
  const parsed = parse(value);
  if (!parsed) throw new TypeError(`Invalid decimal: ${value}`);
  return parsed;
}

/** True for plain decimal text such as `12`, `-0.5`, `3.` is rejected. */
export function isDecimal(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim());
}

/** Normalizes user input (`+1.50`, ` 2 `) to canonical decimal text, or null. */
export function normalizeDecimal(value: string): string | null {
  const trimmed = value.trim().replace(/,/g, '');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) return null;
  return format(need(trimmed));
}

export function add(a: string, b: string): string {
  const x = need(a), y = need(b);
  const s = Math.max(x.s, y.s);
  return format({ n: scale(x, s) + scale(y, s), s });
}

export function sub(a: string, b: string): string {
  return add(a, neg(b));
}

export function mul(a: string, b: string): string {
  const x = need(a), y = need(b);
  return format({ n: x.n * y.n, s: x.s + y.s });
}

export function neg(a: string): string {
  const x = need(a);
  return format({ n: -x.n, s: x.s });
}

export function abs(a: string): string {
  const x = need(a);
  return format({ n: x.n < 0n ? -x.n : x.n, s: x.s });
}

export function compare(a: string, b: string): -1 | 0 | 1 {
  const x = need(a), y = need(b);
  const s = Math.max(x.s, y.s);
  const d = scale(x, s) - scale(y, s);
  return d === 0n ? 0 : d < 0n ? -1 : 1;
}

export function sign(a: string): -1 | 0 | 1 {
  return compare(a, '0');
}

/** Rounds half away from zero and keeps exactly `places` fraction digits. */
export function round(value: string, places: number): string {
  const x = need(value);
  let n = x.n;
  if (x.s > places) {
    const divisor = 10n ** BigInt(x.s - places);
    const negative = n < 0n;
    const magnitude = negative ? -n : n;
    let q = magnitude / divisor;
    if ((magnitude % divisor) * 2n >= divisor) q += 1n;
    n = negative ? -q : q;
  } else {
    n = scale(x, places);
  }
  const negative = n < 0n;
  let digits = (negative ? -n : n).toString();
  if (places > 0) {
    digits = digits.padStart(places + 1, '0');
    digits = `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  }
  return negative && n !== 0n ? `-${digits}` : digits;
}

export function sum(values: readonly string[]): string {
  return values.reduce((total, v) => add(total, v), '0');
}
