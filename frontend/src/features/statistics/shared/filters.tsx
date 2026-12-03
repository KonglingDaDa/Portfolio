import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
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

/** "YYYY-MM" moved by `delta` months. */
export function shiftMonth(month: string, delta: number) {
  const [y = 1970, m = 1] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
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

/** Compact resolved range, e.g. "10/01–12/31"; spans across years keep the year on both ends. */
const shortDay = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}`;
const longDay = (d: string) => `${d.slice(0, 4)}/${shortDay(d)}`;
export function rangeSpanLabel(from: string | undefined, to: string | undefined): string | null {
  if (!from || !to) return null;
  return from.slice(0, 4) === to.slice(0, 4) ? `${shortDay(from)}–${shortDay(to)}` : `${longDay(from)}–${longDay(to)}`;
}

/** Instruments in chip order: most traded first (when usage is known), futures before others on ties. */
function orderInstruments(instruments: Instrument[] | null, usage: ReadonlyMap<string, number> | null | undefined) {
  const active = (instruments ?? []).filter((i) => i.is_active);
  const base = [...active.filter((i) => i.asset_class === 'FUTURES'), ...active.filter((i) => i.asset_class !== 'FUTURES')];
  if (!usage) return base;
  const rank = new Map(base.map((i, n) => [i.symbol, n]));
  return [...base].sort((a, b) => (usage.get(b.symbol) ?? 0) - (usage.get(a.symbol) ?? 0) || (rank.get(a.symbol) ?? 0) - (rank.get(b.symbol) ?? 0));
}

const TOP_SYMBOLS = 6;

export function IntradayFilterBar({ state, onChange, instruments, children, rangeNote, symbolUsage, overflow = 'select' }: {
  state: IntradayFilterState; onChange: (next: IntradayFilterState) => void; instruments: Instrument[] | null; children?: ReactNode;
  /** Quiet note right after the range control (the resolved from–to dates). */
  rangeNote?: ReactNode;
  /** Trades per symbol; with it the chips list the most traded symbols first. */
  symbolUsage?: ReadonlyMap<string, number> | null;
  /** Symbols beyond the chips: the legacy native select, or a compact "+N" popover menu. */
  overflow?: 'select' | 'popover';
}) {
  const { futures, others } = useMemo(() => {
    const ordered = orderInstruments(instruments, symbolUsage);
    return { futures: ordered.slice(0, TOP_SYMBOLS), others: ordered.slice(TOP_SYMBOLS) };
  }, [instruments, symbolUsage]);
  const set = (patch: Partial<IntradayFilterState>) => onChange({ ...state, ...patch });
  const otherSelected = others.some((i) => i.symbol === state.symbol);
  const pickedOther = overflow === 'popover' && otherSelected ? others.find((i) => i.symbol === state.symbol) : undefined;
  return (
    <search className="ix-filterbar" aria-label="统计筛选">
      <div className="ix-filter-group">
        <span className="ix-filter-label">区间</span>
        <Segmented<RangePreset> label="统计区间" size="sm" value={state.range} onChange={(range) => set({ range })} options={[
          { value: 'month', label: '本月' }, { value: 'quarter', label: '近 3 月' }, { value: 'year', label: '今年' }, { value: 'all', label: '全部' },
        ]} />
        {rangeNote}
      </div>
      <span className="ix-filter-sep" aria-hidden="true" />
      <fieldset className="ix-filter-group ix-filter-symbols" aria-label="品种">
        <span className="ix-filter-label">品种</span>
        <div className="ix-chips">
          <button type="button" className="ix-chip" aria-pressed={state.symbol === ''} onClick={() => set({ symbol: '' })}>全部</button>
          {futures.map((i) => <button key={i.symbol} type="button" className="ix-chip" aria-pressed={state.symbol === i.symbol}
            title={i.name} onClick={() => set({ symbol: state.symbol === i.symbol ? '' : i.symbol })}>{i.symbol}</button>)}
          {pickedOther && <button type="button" className="ix-chip" aria-pressed="true" title={pickedOther.name}
            onClick={() => set({ symbol: '' })}>{pickedOther.symbol}</button>}
          {overflow === 'popover' && others.length > 0 && <SymbolOverflow items={others} value={state.symbol} usage={symbolUsage ?? null}
            onPick={(symbol) => set({ symbol: state.symbol === symbol ? '' : symbol })} />}
        </div>
        {overflow === 'select' && others.length > 0 && <select className="ix-select ix-select-compact" aria-label="其他品种" value={otherSelected ? state.symbol : ''}
          onChange={(e) => set({ symbol: e.target.value })}>
          <option value="">其他品种…</option>
          {others.map((i) => <option key={i.symbol} value={i.symbol}>{i.symbol} · {i.name}</option>)}
        </select>}
      </fieldset>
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

/** CSS anchor positioning is newer than the Popover API; without it the menu is placed from script. */
const anchorSupported = () => typeof CSS !== 'undefined' && CSS.supports('position-area: block-end');

/**
 * "+N" overflow for the less traded symbols: a popover menu of single-choice items (menuitemradio).
 * popover="auto" gives top layer, light dismiss, Escape and focus return; arrows / Home / End move
 * between items; a keyboard open lands on the checked (or first) item, a pointer open leaves focus on the trigger.
 */
function SymbolOverflow({ items, value, usage, onPick }: {
  items: Instrument[]; value: string; usage: ReadonlyMap<string, number> | null; onPick: (symbol: string) => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const triggerId = `ix-sym-trigger-${uid}`;
  const menuId = `ix-sym-menu-${uid}`;
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const enterOnOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const menuItems = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [])];

  useEffect(() => {
    const panel = menu.current;
    if (!panel) return;
    const onToggle = (event: Event) => {
      const opened = (event as ToggleEvent).newState === 'open'; // SAFETY: popover elements dispatch ToggleEvent for `toggle`.
      setOpen(opened);
      if (!opened) { enterOnOpen.current = false; return; }
      const anchor = trigger.current;
      if (anchor && !anchorSupported()) {
        const a = anchor.getBoundingClientRect(), p = panel.getBoundingClientRect();
        const left = Math.max(8, Math.min(a.left, window.innerWidth - p.width - 8));
        const below = a.bottom + 6 + p.height <= window.innerHeight - 8;
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(below ? a.bottom + 6 : Math.max(8, a.top - p.height - 6))}px`;
      }
      if (enterOnOpen.current) {
        const list = menuItems();
        (list.find((item) => item.getAttribute('aria-checked') === 'true') ?? list[0])?.focus();
      }
      enterOnOpen.current = false;
    };
    panel.addEventListener('toggle', onToggle);
    return () => panel.removeEventListener('toggle', onToggle);
  }, []);

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') enterOnOpen.current = true;
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (open) menuItems()[0]?.focus();
    else { enterOnOpen.current = true; trigger.current?.click(); }
  };
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') { menu.current?.hidePopover(); return; }
    const list = menuItems();
    const at = Math.max(0, list.indexOf(document.activeElement as HTMLButtonElement)); // SAFETY: identity lookup only.
    const targets: Record<string, number> = {
      Home: 0, End: list.length - 1, ArrowDown: (at + 1) % list.length, ArrowUp: (at - 1 + list.length) % list.length,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    list[next]?.focus();
  };
  const pick = (symbol: string) => {
    onPick(symbol);
    menu.current?.hidePopover();
    trigger.current?.focus();
  };
  const anchorName = `--ix-sym-${uid}`;
  return <>
    <button ref={trigger} id={triggerId} type="button" className="ix-chip ix-chip-more" popoverTarget={menuId}
      aria-haspopup="menu" aria-expanded={open} aria-label={`更多品种（${items.length} 个）`} title={`更多品种：${items.map((i) => i.symbol).join(' / ')}`}
      style={{ anchorName } as CSSProperties /* SAFETY: anchor-name is newer than the bundled CSS typings */}
      onKeyDown={onTriggerKey} onPointerDown={() => { enterOnOpen.current = false; }}>+{items.length}</button>
    <div ref={menu} id={menuId} popover="auto" className="ix-sym-menu"
      style={{ positionAnchor: anchorName } as CSSProperties /* SAFETY: position-anchor is newer than the bundled CSS typings */}>
      <div role="menu" aria-labelledby={triggerId} onKeyDown={onMenuKey}>
        {items.map((i) => {
          const count = usage?.get(i.symbol) ?? 0;
          return <button key={i.symbol} type="button" role="menuitemradio" tabIndex={-1} aria-checked={value === i.symbol}
            onClick={() => pick(i.symbol)} onPointerMove={(event) => event.currentTarget.focus({ preventScroll: true })}>
            <b>{i.symbol}</b><span>{i.name}</span>{usage && <em>{count ? `${count} 笔` : '—'}</em>}
          </button>;
        })}
      </div>
    </div>
  </>;
}
