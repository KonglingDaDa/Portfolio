import { useCallback, useEffect, useRef, useState } from 'react';
import type { DependencyList, RefObject } from 'react';
import { APIRequestError } from '../../../contracts/api';
import type { Theme } from '../../../contracts/types';

export function errorText(error: unknown): string {
  if (error instanceof APIRequestError) {
    if (error.code === 'NOT_IMPLEMENTED') return '该模块尚未就绪（501），请等待对应工作包接入。';
    return `${error.message}（${error.code} · ${error.status}）`;
  }
  return error instanceof Error ? error.message : '未知错误';
}

interface AsyncState<T> { data: T | null; error: string | null; loading: boolean }

/** Loads on dependency change, aborts stale requests, keeps the last good data while refreshing. */
export function useApi<T>(load: (signal: AbortSignal) => Promise<T>, deps: DependencyList) {
  const [state, setState] = useState<AsyncState<T>>({ data: null, error: null, loading: true });
  const [revision, setRevision] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    loader.current(controller.signal).then((data) => {
      if (!controller.signal.aborted) setState({ data, error: null, loading: false });
    }, (error: unknown) => {
      if (!controller.signal.aborted) setState((s) => ({ data: s.data, error: errorText(error), loading: false }));
    });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, revision]);
  const reload = useCallback(() => setRevision((v) => v + 1), []);
  return { ...state, reload };
}

export interface ChartColors {
  text: string; muted: string; quiet: string; border: string; surface: string; raised: string;
  accent: string; positive: string; negative: string; warning: string; violet: string; canvas: string;
  heroBg: string; heroText: string; heroMuted: string; heroPositive: string; heroNegative: string; heroWarning: string;
}

const tokenNames: Record<keyof ChartColors, string> = {
  text: '--text', muted: '--muted', quiet: '--quiet', border: '--border', surface: '--surface', raised: '--raised',
  accent: '--accent', positive: '--positive', negative: '--negative', warning: '--warning', violet: '--ix-violet', canvas: '--canvas',
  heroBg: '--hero-bg', heroText: '--hero-text', heroMuted: '--hero-muted', heroPositive: '--hero-line', heroNegative: '--hero-negative', heroWarning: '--hero-warning',
};

function readColors(element: Element): ChartColors {
  const style = getComputedStyle(element);
  const out = {} as ChartColors;
  for (const [key, name] of Object.entries(tokenNames) as [keyof ChartColors, string][]) {
    out[key] = style.getPropertyValue(name).trim() || '#888888';
  }
  return out;
}

/**
 * Canvas charts cannot consume CSS variables, so resolve the theme tokens after the
 * shell has applied data-theme (parent effects run after this child's effects).
 */
export function useThemeColors(ref: RefObject<Element | null>, theme: Theme): ChartColors | null {
  const [colors, setColors] = useState<ChartColors | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (ref.current) setColors(readColors(ref.current));
    });
    return () => cancelAnimationFrame(frame);
  }, [ref, theme]);
  return colors;
}

/** Hex/rgb token with alpha, for chart fills. */
export function alpha(color: string, opacity: number) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex?.[1]) {
    const n = Number.parseInt(hex[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
  }
  return color;
}

export function useDebounced<T>(value: T, ms = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

export function escapeHTML(value: string) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));
}
