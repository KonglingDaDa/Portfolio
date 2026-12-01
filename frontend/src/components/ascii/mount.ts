/*
 * mount: plays an ascii piece in a <pre>.
 * Vendored from ascii.rest by @bas3line (https://github.com/bas3line/ascii), MIT licensed — see ./LICENSE.
 *
 * Portfolio keeps only the text path of the upstream mount(): every piece is
 * drawn as text in the <pre>'s own colour, so the art follows the theme tokens.
 * The canvas/palette renderer is left out because nothing here draws in colour.
 *
 * Play time only advances while the element is on screen and the tab is open,
 * and prefers-reduced-motion holds it still on the frame at `meta.still` (or
 * the first), exactly as upstream. Returns a stop function.
 */
import type { Env, Frame, Meta, Options, Piece } from './types';

/** The piece's option overrides and `fps` to override its frame rate. */
export type MountOptions = Options & { fps?: number };

function luminance(css: string) {
  const parts = (css.match(/[\d.]+/g) ?? []).map(Number);
  const [r = 0, g = 0, b = 0] = parts;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function mount(el: HTMLElement, piece: Piece, options: MountOptions = {}): () => void {
  const meta: Partial<Meta> = piece.meta;
  const { fps = meta.fps ?? 30, ...rest }: MountOptions = { ...meta.options, ...options };
  const frame: Frame = piece.default(rest);
  // Dark ink means a light ground: shaded pieces flip their ramp for paper.
  const env = (): Env => ({ paper: luminance(getComputedStyle(el).color) < 128 });
  const still = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let t = still?.matches ? (meta.still ?? 0) : 0;
  const draw = () => { el.textContent = frame(t, env()); };
  draw();
  if (!fps || !still) return () => undefined;

  let raf = 0;
  let last = 0;
  let seen = false;
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const dt = now - last;
    if (dt < 1000 / fps - 2) return;
    last = now;
    t += Math.min(dt, 100) / 1000;
    draw();
  };
  const run = () => {
    const go = seen && !document.hidden && !still.matches;
    if (go && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    } else if (!go && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  const io = new IntersectionObserver((entries) => {
    seen = entries[entries.length - 1]?.isIntersecting ?? false;
    run();
  });
  io.observe(el);
  document.addEventListener('visibilitychange', run);
  still.addEventListener('change', run);

  return () => {
    io.disconnect();
    cancelAnimationFrame(raf);
    raf = 0;
    document.removeEventListener('visibilitychange', run);
    still.removeEventListener('change', run);
  };
}
