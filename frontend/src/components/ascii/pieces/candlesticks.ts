/*
 * candlesticks: a price chart of five-minute candles, hollow when the price
 * rose and solid when it fell. The last candle forms live, then the chart steps.
 *
 * Adapted from ascii.rest's `candlesticks` piece by @bas3line
 * (https://github.com/bas3line/ascii), MIT licensed — see ../LICENSE.
 * Portfolio changes: the frame size is an option, a dotted 20-EMA runs through
 * the bars (the price-action reference line), and the axis carries no price
 * numbers — this is a standby picture, never something that could be read as
 * a real quote or a ledger amount (privacy mode scans the whole DOM).
 */
import type { Frame, Meta } from '../types';

export interface CandlesticksOptions {
  [key: string]: unknown;
  seed: number;
  /** Candles on screen, four columns each. */
  slots: number;
  /** Chart rows between the top and the time axis. */
  height: number;
}

export const meta = {
  name: 'candlesticks',
  category: 'data',
  note: 'hollow up candles, solid down ones, a dotted ema, the last one forming live',
  cols: 63,
  rows: 15,
  fps: 12,
  options: { seed: 3, slots: 14, height: 12 },
} satisfies Meta<CandlesticksOptions>;

const PERIOD = 1.6; // seconds per candle
const TICKS = 10; // price moves per candle
const EMA = 20;
const START = 100;

function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Candle { o: number; c: number; h: number; l: number }

export default function candlesticks({ seed = 3, slots = 14, height = 12 }: Partial<CandlesticksOptions> = {}): Frame {
  const SLOTS = Math.max(6, Math.min(24, Math.round(slots)));
  const H = Math.max(6, Math.min(24, Math.round(height)));
  const axis = SLOTS * 4 + 1;
  const cols = axis + 6;
  const rows = H + 2;
  const K0 = 60; // candles already traded at t = 0
  const vol = START * 0.0017;
  const hash = (k: number) => mulberry32(seed * 7919 + k * 104729)();
  const trend = (k: number) => {
    const u = k / 9, i = Math.floor(u), f = u - i, e = f * f * (3 - 2 * f);
    return (hash(i) * (1 - e) + hash(i + 1) * e - 0.5) * vol * 0.55;
  };
  // Each candle's path of prices, made in order since it opens at the last close.
  const paths: number[][] = [];
  const path = (k: number): number[] => {
    while (paths.length <= k) {
      const n = paths.length;
      const rand = mulberry32(seed * 15485863 + n * 2654435761);
      let p = paths[n - 1]?.[TICKS] ?? START;
      const out = [p];
      for (let j = 0; j < TICKS; j++) {
        const g = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
        p += g * vol + trend(n) - (p - START) * 0.006;
        out.push(p);
      }
      paths.push(out);
    }
    return paths[k] ?? [START];
  };
  const candle = (k: number, upto = TICKS): Candle => {
    const p = path(k).slice(0, upto + 1);
    return { o: p[0] ?? START, c: p[upto] ?? START, h: Math.max(...p), l: Math.min(...p) };
  };
  // EMA of closes for finished candles, cached, seeded far enough back that the line has settled.
  const emaDone: number[] = [];
  const alpha = 2 / (EMA + 1);
  const emaClosed = (k: number): number => {
    if (k <= 0) return candle(0).c;
    const known = emaDone[k];
    if (known !== undefined) return known;
    let from = k;
    while (from > 0 && emaDone[from - 1] === undefined) from--;
    let e = from > 0 ? (emaDone[from - 1] ?? START) : candle(0).c;
    for (let i = Math.max(from, 1); i <= k; i++) { e += alpha * (candle(i).c - e); emaDone[i] = e; }
    return e;
  };
  const emaAt = (k: number, lastClose: number) => emaClosed(k - 1) + alpha * (lastClose - emaClosed(k - 1));
  const clock = (k: number) => {
    const m = (9 * 60 + 30 + (k % 78) * 5) % 1440;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  };

  return (t) => {
    const live = K0 + Math.floor(t / PERIOD);
    const ticks = 1 + Math.floor(((t % PERIOD) / PERIOD) * TICKS);
    const cs: Candle[] = [];
    const emas: number[] = [];
    for (let s = 0; s < SLOTS; s++) {
      const k = live - SLOTS + 1 + s;
      const c = k === live ? candle(k, ticks) : candle(k);
      cs.push(c);
      emas.push(emaAt(k, c.c));
    }
    const hi = Math.max(...cs.map((c) => c.h), ...emas), lo = Math.min(...cs.map((c) => c.l), ...emas);
    const step = (hi - lo) / (H - 1) || 1;
    const row = (p: number) => Math.max(0, Math.min(H - 1, Math.round((hi - p) / step)));

    const g = Array.from({ length: rows }, () => new Array<string>(cols).fill(' '));
    const put = (r: number, c: number, s: string) => {
      const line = g[r];
      if (!line) return;
      for (let i = 0; i < s.length; i++) if (c + i >= 0 && c + i < cols) line[c + i] = s[i] ?? ' ';
    };
    // Axis: a tick every third row, no numbers.
    for (let r = 0; r < H; r++) put(r, axis, r % 3 === 0 ? '┤' : '│');
    // The last price as a dotted line out to the axis.
    const last = cs[SLOTS - 1] ?? { o: START, c: START, h: START, l: START };
    const lr = row(last.c);
    for (let c = SLOTS * 4 - 1; c < axis; c++) put(lr, c, '┄');
    put(lr, axis, '├ LAST');
    // The EMA first, so candle bodies draw over it.
    emas.forEach((e, s) => { for (let dx = 0; dx < 4; dx++) put(row(e), s * 4 + dx, '·'); });

    cs.forEach((c, s) => {
      const x = s * 4, up = c.c >= c.o;
      const rh = row(c.h), rl = row(c.l), rt = row(Math.max(c.o, c.c)), rb = row(Math.min(c.o, c.c));
      for (let r = rh; r <= rl; r++) put(r, x + 1, '│');
      if (!up) {
        for (let r = rt; r <= rb; r++) put(r, x, '███');
      } else if (rt === rb) {
        put(rt, x, '├' + (rh < rt ? (rl > rb ? '┼' : '┴') : rl > rb ? '┬' : '─') + '┤');
      } else {
        put(rt, x, '┌' + (rh < rt ? '┴' : '─') + '┐');
        for (let r = rt + 1; r < rb; r++) put(r, x, '│ │');
        put(rb, x, '└' + (rl > rb ? '┬' : '─') + '┘');
      }
    });

    // Time along the bottom, every fourth candle.
    put(H, 0, '─'.repeat(axis));
    put(H, axis, '┘');
    for (let s = 0; s < SLOTS; s++) {
      const k = live - SLOTS + 1 + s;
      if (k % 4) continue;
      put(H, s * 4 + 1, '┴');
      if (s) put(H + 1, s * 4 - 1, clock(k));
    }
    return g.map((l) => l.join('')).join('\n');
  };
}
