/*
 * Block-glyph helpers in the ascii.rest vocabulary (sparkline / uptime-bar /
 * progress-bar pieces by @bas3line, https://github.com/bas3line/ascii, MIT —
 * see ./LICENSE), reduced to pure functions that turn real numbers into cells.
 * Every helper returns plain strings, so callers decide colour with CSS.
 */

/** Lower eighth blocks, empty first: index n draws n/8 of a cell. */
export const RISE = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
/** Left eighth blocks for horizontal meters: index n fills n/8 of a cell. */
const FILL = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'] as const;

/**
 * A horizontal meter `width` cells wide: solid up to the ratio, an eighth-block
 * edge, and a light shade for the rest (the uptime-bar look).
 */
export function meter(ratio: number, width: number) {
  const r = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const eighths = Math.round(r * width * 8);
  const full = Math.floor(eighths / 8);
  const part = FILL[eighths % 8] ?? '';
  const used = full + (part ? 1 : 0);
  return '█'.repeat(full) + part + '░'.repeat(Math.max(0, width - used));
}

export interface RCell { top: string; base: string; under: string; tone: 'pos' | 'neg' | 'flat' }

/**
 * One column per trade: wins rise through two rows (sixteen steps up to `cap`
 * R), losses hang one row below the axis (three steps up to `floor` R).
 */
export function rColumns(values: readonly number[], cap = 3, floor = 1.5): RCell[] {
  return values.map((v) => {
    if (!Number.isFinite(v) || Math.abs(v) < 0.05) return { top: ' ', base: '▁', under: ' ', tone: 'flat' };
    if (v > 0) {
      const steps = Math.max(1, Math.min(16, Math.round((v / cap) * 16)));
      return { top: RISE[Math.max(0, steps - 8)] ?? ' ', base: RISE[Math.min(8, steps)] ?? '█', under: ' ', tone: 'pos' };
    }
    const depth = Math.abs(v) / floor;
    return { top: ' ', base: ' ', under: depth > 0.66 ? '█' : depth > 0.33 ? '▀' : '▔', tone: 'neg' };
  });
}
