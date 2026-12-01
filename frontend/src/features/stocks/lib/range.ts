import { useCallback, useMemo } from 'react';
import { todayET, useAppShell } from '../../../components/layout/AppShellContext';
import type { StockFilter } from '../../../contracts/types';

// One shared analysis window for the four stock pages, kept in the URL (`?range=3M`) so it
// survives page switches, reloads and shared links. Custom windows use `?range=FROM~TO`.

export const rangePresets = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'] as const;
export type RangePreset = typeof rangePresets[number];

export interface StockRange {
  raw: string;
  preset: RangePreset | null;
  from: string | null;
  to: string | null;
  label: string;
}

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const defaultPreset: RangePreset = 'ALL';
const presetLabels: Record<RangePreset, string> = { '1M': '近 1 月', '3M': '近 3 月', '6M': '近 6 月', YTD: '今年以来', '1Y': '近 1 年', ALL: '全部' };

function shiftMonths(day: string, months: number): string {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

export function parseRange(raw: string | null, today = todayET()): StockRange {
  const value = (raw ?? '').trim();
  const custom = /^(\d{4}-\d{2}-\d{2})?~(\d{4}-\d{2}-\d{2})?$/.exec(value);
  if (custom && (custom[1] || custom[2])) {
    const from = custom[1] && dayPattern.test(custom[1]) ? custom[1] : null;
    const to = custom[2] && dayPattern.test(custom[2]) ? custom[2] : null;
    const month = from && to && from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') ? from.slice(0, 7) : null;
    return { raw: value, preset: null, from, to, label: month ?? `${from ?? '开始'} → ${to ?? '今天'}` };
  }
  const preset = (rangePresets as readonly string[]).includes(value) ? value as RangePreset : defaultPreset;
  const from = preset === 'ALL' ? null
    : preset === 'YTD' ? `${today.slice(0, 4)}-01-01`
      : shiftMonths(today, preset === '1M' ? 1 : preset === '3M' ? 3 : preset === '6M' ? 6 : 12);
  return { raw: preset, preset, from, to: null, label: presetLabels[preset] };
}

/** Last calendar day of a `YYYY-MM` month. */
export function monthEnd(month: string): string {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function useStockRange() {
  const { search, updateSearchParams } = useAppShell();
  const raw = new URLSearchParams(search).get('range');
  const range = useMemo(() => parseRange(raw), [raw]);
  const setRange = useCallback((next: string | null) => {
    updateSearchParams({ range: next && next !== defaultPreset ? next : null }, false);
  }, [updateSearchParams]);
  const filter: Pick<StockFilter, 'date_from' | 'date_to'> = useMemo(() => ({
    ...(range.from ? { date_from: range.from } : {}),
    ...(range.to ? { date_to: range.to } : {}),
  }), [range.from, range.to]);
  return { range, setRange, filter };
}
