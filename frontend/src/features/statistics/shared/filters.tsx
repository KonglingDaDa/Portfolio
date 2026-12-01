import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../../../contracts/api';
import type { AnalyticsFilter, Direction, Instrument, Unit } from '../../../contracts/types';
import { useApi } from './hooks';
import { Segmented } from './ui';

export type RangePreset = 'month' | 'quarter' | 'year' | 'all';
export interface IntradayFilterState { range: RangePreset; symbol: string; direction: Direction | '' }

const pad = (n: number) => String(n).padStart(2, '0');
function monthEnd(year: number, month: number) {
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
}

export function rangeDates(range: RangePreset, month: string): { from?: string; to?: string } {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  switch (range) {
    case 'month': return { from: `${month}-01`, to: monthEnd(y, m) };
    case 'quarter': {
      const start = new Date(Date.UTC(y, m - 3, 1));
      return { from: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-01`, to: monthEnd(y, m) };
    }
    case 'year': return { from: `${y}-01-01`, to: `${y}-12-31` };
    default: return {};
  }
}

export function rangeCaption(range: RangePreset, month: string) {
  const [y, m] = month.split('-');
  return { month: `${y} 年 ${m} 月`, quarter: `截至 ${y} 年 ${m} 月的近 3 个月`, year: `${y} 全年`, all: '全部历史' }[range];
}

export function buildFilter(state: IntradayFilterState, month: string, workbookId: string | null, unit?: Unit): AnalyticsFilter {
  const filter: AnalyticsFilter = {};
  const { from, to } = rangeDates(state.range, month);
  if (workbookId) filter.workbook_id = workbookId;
  if (from) filter.date_from = from;
  if (to) filter.date_to = to;
  if (state.symbol) filter.symbol = state.symbol;
  if (state.direction) filter.direction = state.direction;
  if (unit) filter.unit = unit;
  return filter;
}

export function useInstruments() {
  return useApi((signal) => api.listInstruments(signal), []);
}

export function useIntradayFilter(initialRange: RangePreset = 'month') {
  return useState<IntradayFilterState>({ range: initialRange, symbol: '', direction: '' });
}

export function IntradayFilterBar({ state, onChange, instruments, children }: {
  state: IntradayFilterState; onChange: (next: IntradayFilterState) => void; instruments: Instrument[] | null; children?: ReactNode;
}) {
  const { futures, others } = useMemo(() => {
    const active = (instruments ?? []).filter((i) => i.is_active);
    const ordered = [...active.filter((i) => i.asset_class === 'FUTURES'), ...active.filter((i) => i.asset_class !== 'FUTURES')];
    return { futures: ordered.slice(0, 6), others: ordered.slice(6) };
  }, [instruments]);
  const set = (patch: Partial<IntradayFilterState>) => onChange({ ...state, ...patch });
  const otherSelected = others.some((i) => i.symbol === state.symbol);
  return (
    <search className="ix-filterbar" aria-label="统计筛选">
      <div className="ix-filter-group">
        <span className="ix-filter-label">区间</span>
        <Segmented<RangePreset> label="统计区间" size="sm" value={state.range} onChange={(range) => set({ range })} options={[
          { value: 'month', label: '本月' }, { value: 'quarter', label: '近 3 月' }, { value: 'year', label: '今年' }, { value: 'all', label: '全部' },
        ]} />
      </div>
      <span className="ix-filter-sep" aria-hidden="true" />
      <div className="ix-filter-group ix-filter-symbols" role="group" aria-label="品种">
        <span className="ix-filter-label">品种</span>
        <div className="ix-chips">
          <button type="button" className="ix-chip" aria-pressed={state.symbol === ''} onClick={() => set({ symbol: '' })}>全部</button>
          {futures.map((i) => <button key={i.symbol} type="button" className="ix-chip" aria-pressed={state.symbol === i.symbol}
            title={i.name} onClick={() => set({ symbol: state.symbol === i.symbol ? '' : i.symbol })}>{i.symbol}</button>)}
        </div>
        {others.length > 0 && <select className="ix-select ix-select-compact" aria-label="其他品种" value={otherSelected ? state.symbol : ''}
          onChange={(e) => set({ symbol: e.target.value })}>
          <option value="">其他品种…</option>
          {others.map((i) => <option key={i.symbol} value={i.symbol}>{i.symbol} · {i.name}</option>)}
        </select>}
      </div>
      <span className="ix-filter-sep" aria-hidden="true" />
      <div className="ix-filter-group">
        <span className="ix-filter-label">方向</span>
        <Segmented<Direction | ''> label="多空方向" size="sm" value={state.direction} onChange={(direction) => set({ direction })} options={[
          { value: '', label: '全部' }, { value: 'LONG', label: <><ArrowUpRight size={13} aria-hidden="true" />做多</>, tone: 'positive' },
          { value: 'SHORT', label: <><ArrowDownRight size={13} aria-hidden="true" />做空</>, tone: 'negative' },
        ]} />
      </div>
      {children}
    </search>
  );
}
