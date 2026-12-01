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

/** Chart colors follow the global CSS tokens and update when the theme attribute flips. */
export function usePalette(): Palette {
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const dark = theme === 'dark';
    return {
      theme,
      text: v('--text'), muted: v('--muted'), quiet: v('--quiet'), border: v('--border'), surface: v('--surface'), raised: v('--raised'),
      accent: v('--accent'), positive: v('--positive'), negative: v('--negative'), warning: v('--warning'),
      spy: dark ? '#8fb8f0' : '#2f5ea8',
      qqq: dark ? '#bda9f5' : '#6447b8',
      series: dark
        ? ['#6cca99', '#8fb8f0', '#e3bc72', '#bda9f5', '#ef9283', '#7fd0d6', '#c3cf7d', '#eaa7c4', '#a8b6ad']
        : ['#1e7a4e', '#2f5ea8', '#8a5a10', '#6447b8', '#a8321f', '#1d6f7a', '#5c6b16', '#9b3d6a', '#5c6a62'],
    };
  }, [theme]);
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
