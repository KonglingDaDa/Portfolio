import { Suspense, lazy, useMemo, useSyncExternalStore } from 'react';
import type { EChartsCoreOption } from 'echarts/core';

// ECharts (~600 kB) loads only when a stock chart first renders.
const EChartHost = lazy(() => import('./EChartHost'));

/**
 * Semantic chart colors shared by ECharts and lightweight-charts. Canvas cannot read CSS
 * variables, so every value resolves to hex here (A8: dividend gold vs interest teal).
 */
export interface Palette {
  theme: 'dark' | 'light';
  hero: boolean;
  text: string; muted: string; quiet: string; border: string; surface: string; raised: string; sunken: string;
  accent: string; positive: string; negative: string; warning: string;
  portfolio: string; spy: string; qqq: string; dividend: string; interest: string; invested: string;
  diverge: { neg: string; mid: string; pos: string };
  mono: string;
  series: string[];
}

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
const readTheme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

export function useTheme(): 'dark' | 'light' {
  return useSyncExternalStore(subscribeTheme, readTheme);
}

/**
 * Chart colors follow the global CSS tokens and update when the theme attribute flips.
 * `hero` reads the obsidian hero-card tokens (--hero-*) for the one dark focal chart per page.
 */
export function usePalette(hero = false): Palette {
  const theme = useTheme();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const dark = theme === 'dark';
    const mono = v('--font-mono') || 'ui-monospace, monospace';
    if (hero) {
      return {
        theme: 'dark', hero: true, mono,
        text: v('--hero-text'), muted: v('--hero-muted'), quiet: v('--hero-quiet'), border: v('--hero-border'), surface: v('--hero-bg'), raised: v('--hero-raised'), sunken: v('--hero-raised'),
        accent: v('--hero-line'), positive: v('--hero-line'), negative: v('--hero-negative'), warning: v('--hero-warning'),
        portfolio: v('--hero-line'), spy: '#8490ff', qqq: '#e3c26b', dividend: '#e8b65a', interest: '#5fd4e6', invested: v('--hero-quiet'),
        diverge: { neg: '#f2645a', mid: '#1b2230', pos: '#1ed760' },
        series: ['#18c964', '#7c8bff', '#e3c26b', '#5fd4e6', '#ff6b5e', '#c3a5ff', '#a9b4c4'],
      };
    }
    return {
      theme, hero: false, mono,
      text: v('--text'), muted: v('--muted'), quiet: v('--quiet'), border: v('--border'), surface: v('--surface'), raised: v('--raised'), sunken: v('--sunken'),
      accent: v('--accent'), positive: v('--positive'), negative: v('--negative'), warning: v('--warning'),
      portfolio: v('--accent'),
      spy: dark ? '#8490ff' : '#6b7280',
      qqq: dark ? '#e3c26b' : '#8a5a00',
      dividend: dark ? '#e8b65a' : '#a16207',
      interest: dark ? '#5fd4e6' : '#0e7c8c',
      invested: v('--quiet'),
      diverge: dark ? { neg: '#f2645a', mid: '#1b2230', pos: '#1ed760' } : { neg: '#b5261e', mid: '#ece9f5', pos: '#066635' },
      series: dark
        ? ['#1ed760', '#6e82ff', '#e8b65a', '#5fd4e6', '#f2645a', '#a99bff', '#c3cf7d', '#f28b98', '#a3aebf']
        : ['#11151c', '#3d52d5', '#0b9d55', '#0e7c8c', '#c62f25', '#8a5a00', '#5b47c9', '#a3263a', '#8792a6'],
    };
  }, [theme, hero]);
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16) || 0) as [number, number, number];
}
function rgbToHex([r, g, b]: [number, number, number]) {
  return `#${[r, g, b].map((n) => Math.round(Math.min(Math.max(n, 0), 255)).toString(16).padStart(2, '0')).join('')}`;
}

/** Linear hex mix (canvas cannot evaluate color-mix). */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

/** Hex with alpha for canvas fills. */
export function alphaHex(hex: string, opacity: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.min(Math.max(opacity, 0), 1)})`;
}

/** Diverging scale for heatmaps / treemaps: red ← neutral → green, capped at ±maxAbs. */
export function divergingColor(value: number | null, maxAbs: number, p: Palette): string {
  if (value == null || !Number.isFinite(value)) return p.diverge.mid;
  const t = Math.min(Math.abs(value) / Math.max(maxAbs, 1e-9), 1);
  // Keep everyday small moves close to neutral; reserve saturation for large changes.
  return mixHex(p.diverge.mid, value >= 0 ? p.diverge.pos : p.diverge.neg, t);
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White or near-black text, whichever has the higher WCAG contrast on `background`. */
export function labelOn(background: string, p: Palette): string {
  const dark = p.theme === 'dark' || p.hero ? '#0b0f14' : (p.text.startsWith('#') ? p.text : '#12111d');
  const l = luminance(background);
  const onWhite = 1.05 / (l + 0.05);
  const onDark = (l + 0.05) / (luminance(dark) + 0.05);
  return onWhite >= onDark ? '#ffffff' : dark;
}

/** Shared high-contrast dark tooltip chrome in both themes. */
export function tooltipBase(p: Palette) {
  return {
    backgroundColor: '#0d0e18', borderColor: '#23263b', borderWidth: 1, padding: [7, 10],
    textStyle: { color: '#f3f4fa', fontSize: 12, fontFamily: p.mono }, extraCssText: 'border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.22);',
  };
}

export function axisBase(p: Palette) {
  return {
    axisLine: { lineStyle: { color: p.border } },
    axisTick: { show: false },
    axisLabel: { color: p.quiet, fontSize: 11 },
    splitLine: { lineStyle: { color: p.border, opacity: .55 } },
  };
}

export function escapeHTML(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

export type ChartEventHandler = (params: { name?: string; data?: unknown; dataIndex?: number; seriesIndex?: number; seriesName?: string }) => void;

export interface EChartProps {
  option: EChartsCoreOption;
  label: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'fill';
  /** ECharts events (`click`, …) bound with chart.on / chart.off. */
  onEvents?: Record<string, ChartEventHandler>;
}

export function chartClass(size: EChartProps['size'] = 'md') {
  return size === 'md' ? 'pf-chart' : `pf-chart pf-chart--${size}`;
}

export function EChart(props: EChartProps) {
  return (
    <Suspense fallback={<div className={chartClass(props.size)} role="status" aria-label="图表加载中" />}>
      <EChartHost {...props} />
    </Suspense>
  );
}
