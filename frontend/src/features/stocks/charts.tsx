import { Suspense, lazy, useMemo, useSyncExternalStore } from 'react';
import type { EChartsCoreOption } from 'echarts/core';

// ECharts (~600 kB) loads only when a stock chart first renders.
const EChartHost = lazy(() => import('./EChartHost'));

export interface Palette {
  theme: 'dark' | 'light';
  text: string; muted: string; quiet: string; border: string; surface: string; raised: string;
  accent: string; positive: string; negative: string; warning: string;
  spy: string; qqq: string; series: string[];
}

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}
const readTheme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

/**
 * Chart colors follow the global CSS tokens and update when the theme attribute flips.
 * `hero` reads the obsidian hero-card tokens (--hero-*) for the one dark focal chart.
 */
export function usePalette(hero = false): Palette {
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const dark = theme === 'dark';
    if (hero) {
      return {
        theme: 'dark',
        text: v('--hero-text'), muted: v('--hero-muted'), quiet: v('--hero-quiet'), border: v('--hero-border'), surface: v('--hero-bg'), raised: v('--hero-raised'),
        accent: v('--hero-line'), positive: v('--hero-line'), negative: v('--hero-negative'), warning: v('--hero-warning'),
        spy: v('--hero-compare'), qqq: '#e3c26b',
        series: ['#18c964', '#7c8bff', '#e3c26b', '#5fd4e6', '#ff6b5e', '#c3a5ff', '#a9b4c4'],
      };
    }
    return {
      theme,
      text: v('--text'), muted: v('--muted'), quiet: v('--quiet'), border: v('--border'), surface: v('--surface'), raised: v('--raised'),
      accent: v('--accent'), positive: v('--positive'), negative: v('--negative'), warning: v('--warning'),
      spy: dark ? '#8b9bff' : '#3d52d5',
      qqq: dark ? '#e8b65a' : '#8a5a00',
      // Allocation series: obsidian/cobalt/emerald family first, then distinct cool and warm hues.
      series: dark
        ? ['#1ed760', '#6e82ff', '#e8b65a', '#5fd4e6', '#f2645a', '#a99bff', '#c3cf7d', '#f28b98', '#a3aebf']
        : ['#11151c', '#3d52d5', '#0b9d55', '#0e7c8c', '#c62f25', '#8a5a00', '#5b47c9', '#a3263a', '#8792a6'],
    };
  }, [theme, hero]);
}

/** Shared tooltip chrome so tooltips match the active theme. */
export function tooltipBase(p: Palette) {
  return {
    backgroundColor: p.surface, borderColor: p.border, borderWidth: 1, padding: [6, 9],
    textStyle: { color: p.text, fontSize: 12 }, extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.25);',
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

export interface EChartProps { option: EChartsCoreOption; label: string; size?: 'sm' | 'md' | 'lg' }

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
