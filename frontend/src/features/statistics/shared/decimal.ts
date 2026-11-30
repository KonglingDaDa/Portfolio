// Exact decimal arithmetic for previews and display rounding.
// Money and R values arrive as plain decimal strings; never round-trip them through floats.

export interface Dec { readonly v: bigint; readonly s: number }

const pattern = /^([+-]?)(\d+)(?:\.(\d+))?$/;
const ten = (n: number) => 10n ** BigInt(n);

export function parseDec(input: string | null | undefined): Dec | null {
  if (input == null) return null;
  const m = pattern.exec(input.trim());
  if (!m) return null;
  const frac = m[3] ?? '';
  const v = BigInt(`${m[2] ?? '0'}${frac}`);
  return { v: m[1] === '-' ? -v : v, s: frac.length };
}

export const fromInt = (n: number): Dec => ({ v: BigInt(Math.trunc(n)), s: 0 });
export const ZERO: Dec = { v: 0n, s: 0 };

function at(a: Dec, s: number) { return a.v * ten(s - a.s); }
export function add(a: Dec, b: Dec): Dec { const s = Math.max(a.s, b.s); return { v: at(a, s) + at(b, s), s }; }
export function sub(a: Dec, b: Dec): Dec { const s = Math.max(a.s, b.s); return { v: at(a, s) - at(b, s), s }; }
export function mul(a: Dec, b: Dec): Dec { return { v: a.v * b.v, s: a.s + b.s }; }
export function neg(a: Dec): Dec { return { v: -a.v, s: a.s }; }
export function abs(a: Dec): Dec { return a.v < 0n ? neg(a) : a; }
export function sign(a: Dec): -1 | 0 | 1 { return a.v > 0n ? 1 : a.v < 0n ? -1 : 0; }
export function cmp(a: Dec, b: Dec): -1 | 0 | 1 { return sign(sub(a, b)); }

// Round half away from zero, matching shopspring/decimal's DivRound.
function divRound(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  const absR = r < 0n ? -r : r;
  const absD = den < 0n ? -den : den;
  if (2n * absR >= absD) return q + ((num < 0n) !== (den < 0n) ? -1n : 1n);
  return q;
}

export function div(a: Dec, b: Dec, places = 24): Dec | null {
  if (b.v === 0n) return null;
  return { v: divRound(a.v * ten(places + b.s), b.v * ten(a.s)), s: places };
}

export function round(a: Dec, places: number): Dec {
  if (a.s <= places) return { v: at(a, places), s: places };
  return { v: divRound(a.v, ten(a.s - places)), s: places };
}

/** Fixed-point text with ASCII sign, e.g. "-12.50". Negative zero prints as zero. */
export function toFixed(a: Dec, places: number): string {
  const r = round(a, places);
  const negative = r.v < 0n;
  const digits = (negative ? -r.v : r.v).toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const frac = places > 0 ? `.${digits.slice(digits.length - places)}` : '';
  return `${negative ? '-' : ''}${whole}${frac}`;
}

/** Plain decimal text without trailing zeros (keeps at least `minPlaces`). */
export function toPlain(a: Dec, maxPlaces = 8, minPlaces = 0): string {
  const text = toFixed(a, maxPlaces);
  if (!text.includes('.')) return text;
  let [whole, frac = ''] = text.split('.');
  frac = frac.replace(/0+$/, '');
  if (frac.length < minPlaces) frac = frac.padEnd(minPlaces, '0');
  whole = whole ?? '0';
  if (whole === '-0' && !/[1-9]/.test(frac)) whole = '0';
  return frac ? `${whole}.${frac}` : whole;
}

export function sumDecimals(values: readonly (string | null | undefined)[]): Dec {
  let total = ZERO;
  for (const value of values) {
    const d = parseDec(value);
    if (d) total = add(total, d);
  }
  return total;
}
