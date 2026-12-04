import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Fragment } from 'react';
import { createColumnHelper, flexRender, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import type { SortingFn, SortingState } from '@tanstack/react-table';
import { ChevronDown, ChevronRight, Crosshair, Images, Layers, RotateCcw, Search, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { missingReviewParts } from '../../components/trade/review';
import { CloseOutcomePopover } from '../../components/trade/CloseOutcomePill';
import { decimalTextSign, isCloseOutcome, tallyCloseOutcomes } from '../../components/trade/closeOutcome';
import { patchReview } from '../../components/trade/review';
import { api } from '../../contracts/api';
import type { CloseOutcome, HistorySummary, PlanAdherence, Trade, TradeDetail } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { useStickyTableFit } from '../../components/ui/stickyTable';
import { DateRangePopover } from '../../components/ui/DatePopover';
import { InfoTip } from '../../components/ui/InfoTip';
import { cmp, div, fromInt, parseDec, sumDecimals, toFixed } from '../statistics/shared/decimal';
import { useInstruments } from '../statistics/shared/filters';
import { fmtETTime, fmtMoney, fmtPct, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { clearHistoryPreset, peekHistoryPreset } from '../statistics/shared/handoff';
import type { HistoryURLKey } from '../statistics/shared/handoff';
import { errorText, useDebounced } from '../statistics/shared/hooks';
import {
  adherenceLabel, commonMistakes, commonSetups, excursionLabel, holdLabel, holdOptions, marketCycles, sessionName, sessionOptions, tiltLabel,
  UNSET_FILTER, weekdayName, weekdayOptions,
} from '../statistics/shared/labels';
import { AdherenceBadge, DirectionBadge, Empty, ErrorBanner, GradeBadge, Loading, StyleBadge } from '../statistics/shared/ui';
import { BatchAIDrawer } from './BatchAIDrawer';
import { BatchDrawer } from './BatchDrawer';
import { activeFilterKeys, clearAllPatch, filterChipLabel, parseHistorySearch, toHistoryFilter } from './params';
import { TradeDetailPanel } from './TradeDetailPanel';
import '../statistics/shared/intraday.css';
import './history.css';

const PAGE = 200;
const moreKeys: readonly HistoryURLKey[] = ['setup', 'mistake', 'cycle', 'session', 'weekday', 'hold', 'tilt', 'excursion'];

/** Exact decimal comparison; missing values are handled by sortUndefined on the R column. */
const decimalSort = (key: 'net_pnl' | 'realized_r'): SortingFn<Trade> => (a, b) => {
  const x = parseDec(a.original[key]), y = parseDec(b.original[key]);
  if (x && y) return cmp(x, y);
  if (x) return 1;
  return y ? -1 : 0;
};

const sortPresets: { value: string; label: string; sorting: SortingState }[] = [
  { value: 'time-desc', label: '时间 新→旧', sorting: [{ id: 'time', desc: true }] },
  { value: 'time-asc', label: '时间 旧→新', sorting: [{ id: 'time', desc: false }] },
  { value: 'net-desc', label: '净盈亏 高→低', sorting: [{ id: 'net', desc: true }] },
  { value: 'net-asc', label: '净盈亏 低→高', sorting: [{ id: 'net', desc: false }] },
  { value: 'r-desc', label: 'R 高→低', sorting: [{ id: 'r', desc: true }] },
  { value: 'r-asc', label: 'R 低→高', sorting: [{ id: 'r', desc: false }] },
];

const col = createColumnHelper<Trade>();
const ariaSort = (sorted: false | 'asc' | 'desc') => {
  if (!sorted) return undefined;
  return sorted === 'asc' ? 'ascending' as const : 'descending' as const;
};
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function HistoryPage() {
  const { workbookId, workbooks, prefs, navigate, search, updateSearchParams } = useAppShell();
  const zen = prefs.zen_mode;
  const { state, invalid } = useMemo(() => parseHistorySearch(search), [search]);
  const [qInput, setQInput] = useState(state.q);
  const debouncedQ = useDebounced(qInput, 300);
  const [sorting, setSorting] = useState<SortingState>(sortPresets[0]?.sorting ?? []);
  const [rows, setRows] = useState<Trade[]>([]);
  const [pinned, setPinned] = useState<Trade | null>(null);
  const [total, setTotal] = useState(0);
  const [historySummary, setHistorySummary] = useState<HistorySummary | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(state.expand || null);
  const [scrollTo, setScrollTo] = useState<string | null>(state.expand || null);
  const [drawer, setDrawer] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [aiBatch, setAiBatch] = useState<Trade[]>([]);
  const instruments = useInstruments();
  const status = useRef<HTMLParagraphElement>(null);
  const tableRef = useStickyTableFit<HTMLElement>();
  // A row the user just opened: once its dossier has rendered, bring the whole dossier into view.
  const reveal = useRef<string | null>(null);

  // Legacy sessionStorage preset (older callers) → URL params, once.
  useEffect(() => {
    const preset = peekHistoryPreset();
    if (!preset) return;
    clearHistoryPreset();
    updateSearchParams({ missing_r: preset.missingR ? '1' : null, from: preset.dateFrom ?? null, to: preset.dateTo ?? null,
      sym: preset.symbol ?? null, batch: preset.batchId ?? null });
  }, [updateSearchParams]);

  const setParams = useCallback((patch: Record<string, string | null>) => {
    // Every local filter control drops the previous location, including chips and batch filters.
    updateSearchParams(Object.keys(patch).some((key) => key !== 'expand') ? { expand: null, ...patch } : patch);
  }, [updateSearchParams]);
  useEffect(() => { if (debouncedQ.trim() !== state.q) setParams({ q: debouncedQ.trim() || null }); }, [debouncedQ]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setQInput((current) => (current.trim() === state.q ? current : state.q)); }, [state.q]);

  // Keep both the request object and key stable when only the detail location changes.
  const filterSearch = useMemo(() => {
    const params = new URLSearchParams(search);
    params.delete('expand');
    return params.toString();
  }, [search]);
  const query = useMemo(() => toHistoryFilter(parseHistorySearch(filterSearch).state, workbookId, PAGE), [filterSearch, workbookId]);
  const queryKey = JSON.stringify(query);
  const previousLocation = useRef({ queryKey, expand: state.expand });

  // External navigation may change the scope and supply a new location in the same URL.
  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = { queryKey, expand: state.expand };
    const scopeChanged = previous.queryKey !== queryKey;
    const targetChanged = previous.expand !== state.expand;
    if (scopeChanged || (targetChanged && state.expand && state.expand !== expanded)) {
      setPinned((p) => (!scopeChanged && p?.id === state.expand ? p : null));
      reveal.current = null;
    }
    if (targetChanged) {
      setExpanded(state.expand || null);
      setScrollTo(state.expand && state.expand !== expanded ? state.expand : null);
    } else if (scopeChanged) {
      setExpanded(null); setScrollTo(null);
      if (state.expand) setParams({ expand: null });
    }
  }, [queryKey, state.expand]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    api.getHistory({ ...query, offset: 0 }, controller.signal).then((r) => {
      if (controller.signal.aborted) return;
      const ids = new Set(r.trades.map((t) => t.id));
      setSelected((current) => (current.size && [...current].some((id) => !ids.has(id)) ? new Set([...current].filter((id) => ids.has(id))) : current));
      setRows(r.trades); setTotal(r.total); setHistorySummary(r.history_summary); setLoading(false);
    }, (e: unknown) => { if (!controller.signal.aborted) { setError(errorText(e)); setLoading(false); } });
    return () => controller.abort();
  }, [queryKey, revision]); // eslint-disable-line react-hooks/exhaustive-deps

  // A located trade outside the loaded page is fetched by id and shown in place (marked 定位).
  useEffect(() => {
    if (!scrollTo || scrollTo !== state.expand || loading || rows.some((r) => r.id === scrollTo) || pinned?.id === scrollTo) return;
    const controller = new AbortController();
    api.getHistory({ trade_id: scrollTo, limit: 1 }, controller.signal).then((r) => {
      if (controller.signal.aborted) return;
      const found = r.trades[0];
      if (found) setPinned(found);
      else { setError(`未找到要定位的交易 ${scrollTo}，它可能已被删除。`); setScrollTo(null); }
    }, (e: unknown) => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [scrollTo, state.expand, queryKey, loading, rows, pinned?.id]);

  useEffect(() => {
    if (!scrollTo || scrollTo !== state.expand || loading) return;
    const row = document.getElementById(`trade-row-${scrollTo}`);
    if (!row) return;
    row.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    row.querySelector<HTMLButtonElement>('.ix-expand')?.focus({ preventScroll: true });
    setScrollTo(null);
  });

  async function loadMore() {
    setLoadingMore(true);
    try {
      const r = await api.getHistory({ ...query, offset: rows.length });
      setRows((prev) => [...prev, ...r.trades]); setTotal(r.total); setHistorySummary(r.history_summary);
    } catch (e) { setError(errorText(e)); } finally { setLoadingMore(false); }
  }

  const data = useMemo(() => (pinned && !rows.some((r) => r.id === pinned.id) ? [...rows, pinned] : rows), [rows, pinned]);
  const summary = useMemo(() => {
    if (historySummary) {
      const { wins, losses } = historySummary;
      const rate = wins + losses ? div(fromInt(wins * 100), fromInt(wins + losses), 2) : null;
      return { count: historySummary.trade_count, net: historySummary.net_pnl, r: historySummary.realized_r,
        winRate: rate ? toFixed(rate, 2) : null, missing: historySummary.missing_r_count, images: historySummary.screenshot_count };
    }
    const closed = rows.filter((t) => t.closed_at !== null);
    // Fallback (no server summary): the canonical close-outcome rule; 推保 stays out of the denominator.
    const { wins, losses } = tallyCloseOutcomes(closed.map((t) => ({ outcome: t.close_outcome, sign: decimalTextSign(t.net_pnl) })));
    const rate = wins + losses ? div(fromInt(wins * 100), fromInt(wins + losses), 2) : null;
    return { count: total, net: toFixed(sumDecimals(closed.map((t) => t.net_pnl)), 2),
      r: closed.some((t) => t.realized_r !== null) ? toFixed(sumDecimals(closed.map((t) => t.realized_r)), 4) : null,
      winRate: rate ? toFixed(rate, 2) : null, missing: closed.filter((t) => t.realized_r === null).length,
      images: rows.reduce((n, t) => n + t.attachment_count, 0) };
  }, [rows, total, historySummary]);

  const toggleRow = useCallback((id: string) => {
    const next = expanded === id ? null : id;
    reveal.current = next;
    setExpanded(next);
    setParams({ expand: next });
  }, [expanded, setParams]);

  /** If the freshly opened dossier runs past the bottom of the window, park its row right under the sticky header. */
  const revealDetail = useCallback((id: string) => {
    if (reveal.current !== id) return;
    reveal.current = null;
    requestAnimationFrame(() => {
      const row = document.getElementById(`trade-row-${id}`);
      const detail = row?.nextElementSibling;
      if (!row || !detail || detail.getBoundingClientRect().bottom <= window.innerHeight) return;
      row.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    });
  }, []);

  const toggleSelect = useCallback((id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const allSelected = rows.length > 0 && rows.every((t) => selected.has(t.id));

  /** Inline 平仓结果 pick on a closed row: revision-guarded PATCH, then the row and the server summary refresh. */
  const saveOutcome = useCallback(async (t: Trade, next: string) => {
    if (!isCloseOutcome(next)) { setError(`无效的平仓结果：${next}`); return; }
    try {
      const saved = await patchReview(t, { close_outcome: next as CloseOutcome });
      setRows((list) => list.map((r) => (r.id === saved.id ? saved : r)));
      setPinned((p) => (p?.id === saved.id ? saved : p));
      setRevision((v) => v + 1);
    } catch (e) { setError(errorText(e)); }
  }, []);

  const columns = useMemo(() => [
    col.display({ id: 'select', header: () => <input type="checkbox" className="ix-row-check" aria-label="勾选已加载的全部交易" checked={allSelected}
      onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((t) => t.id)))} />,
    cell: ({ row }) => <input type="checkbox" className="ix-row-check" aria-label={`勾选 ${row.original.symbol} ${row.original.trading_day}`} checked={selected.has(row.id)}
      onClick={(e) => e.stopPropagation()} onChange={() => toggleSelect(row.id)} /> }),
    col.display({ id: 'expand', header: () => <span className="ix-visually-hidden">展开</span>, cell: ({ row }) => (
      <button type="button" className="ix-expand" aria-expanded={expanded === row.id} aria-label={`${expanded === row.id ? '收起' : '展开'} ${row.original.symbol} ${row.original.trading_day} 明细`}
        onClick={(e) => { e.stopPropagation(); toggleRow(row.id); }}>
        {expanded === row.id ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}</button>) }),
    col.accessor((t) => `${t.trading_day} ${t.opened_at}`, { id: 'time', header: '交易日 · 开仓', sortingFn: 'alphanumeric',
      cell: ({ row: { original: t } }) => <span className="ix-cell-time"><b>{t.trading_day}</b><small>{weekdayName(t.weekday)} · {fmtETTime(t.opened_at)} ET</small></span> }),
    col.accessor('symbol', { header: '品种', cell: ({ row: { original: t } }) => <span className="ix-cell-sym">
      <b>{t.symbol}{t.attachment_count > 0 && <span className="ix-att-count" title={`${t.attachment_count} 张截图`}><Images size={11} aria-hidden="true" />{t.attachment_count}图</span>}
        {pinned?.id === t.id && !rows.some((r) => r.id === t.id) && <span className="ix-att-count is-pin"><Crosshair size={11} aria-hidden="true" />定位</span>}</b>
      {t.raw_symbol !== t.symbol && <small>{t.raw_symbol}</small>}</span> }),
    col.accessor('direction', { header: '方向', enableSorting: false, cell: ({ getValue }) => <DirectionBadge direction={getValue()} /> }),
    col.accessor('trade_style', { header: '风格', enableSorting: false, cell: ({ getValue }) => <StyleBadge style={getValue()} /> }),
    col.accessor((t) => t.total_qty ?? '', { id: 'qty', header: '手数', enableSorting: false, meta: { num: true }, cell: ({ row: { original: t } }) => fmtQty(t.total_qty) }),
    col.display({ id: 'prices', header: '入场 → 出场', meta: { num: true }, cell: ({ row: { original: t } }) =>
      // Stacked like the time and symbol cells: a narrow, steady column that keeps the table fitting.
      <span className="ix-cell-px"><span>{fmtPrice(t.avg_entry_price, zen)}</span><small>→ {fmtPrice(t.avg_exit_price, zen)}</small></span> }),
    col.accessor('net_pnl', { id: 'net', header: '净盈亏', sortingFn: decimalSort('net_pnl'), meta: { num: true },
      cell: ({ row: { original: t } }) => <b className={toneClass(t.net_pnl)}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</b> }),
    col.accessor((t) => t.realized_r ?? undefined, { id: 'r', header: 'R', sortingFn: decimalSort('realized_r'), sortUndefined: 'last', meta: { num: true },
      cell: ({ row: { original: t } }) => t.realized_r === null ? <span className="ix-tag ix-tag-warn">缺 R</span>
        : <b className={toneClass(t.realized_r)}>{fmtR(t.realized_r)}{t.is_manual_r && <sup title="手填 R">*</sup>}</b> }),
    col.accessor('close_outcome', { header: '平仓结果', enableSorting: false, cell: ({ row: { original: t } }) => t.closed_at
      ? <span className="ix-cell-outcome" data-testid="history-row-outcome"><CloseOutcomePopover value={t.close_outcome} variant="cell"
          label={`${t.symbol} ${t.trading_day} 平仓结果`} onChange={(next) => void saveOutcome(t, next)} /></span>
      : <span className="ix-quiet">—</span> }),
    col.accessor('grade', { header: '评级', enableSorting: false, cell: ({ getValue }) => <GradeBadge grade={getValue()} size="sm" /> }),
    col.accessor('plan_adherence', { header: '执行度', enableSorting: false, cell: ({ getValue }) => <AdherenceBadge value={getValue()} /> }),
    col.display({ id: 'tags', header: 'Setup / 错误', cell: ({ row: { original: t } }) => <span className="ix-cell-tags">
      {t.setup_tags.slice(0, 2).map((s) => <span key={s} className="ix-tag">{s}</span>)}
      {t.mistake_tags.slice(0, 1).map((s) => <span key={s} className="ix-tag ix-tag-warn">{s}</span>)}
      {t.setup_tags.length + t.mistake_tags.length > 3 && <span className="ix-quiet" title="展开查看全部标签">+{t.setup_tags.length + t.mistake_tags.length - 3}</span>}</span> }),
    col.display({ id: 'source', header: '来源', cell: ({ row: { original: t } }) => t.import_batch_id
      ? <button type="button" className="ix-tag ix-tag-btn" title="只看此批次" onClick={(e) => { e.stopPropagation(); setParams({ batch: t.import_batch_id }); }}>CSV</button>
      : <span className="ix-quiet">手工</span> }),
  ], [expanded, zen, pinned, rows, toggleRow, setParams, selected, allSelected, toggleSelect, saveOutcome]);

  const table = useReactTable({
    data, columns, state: { sorting }, onSortingChange: setSorting, getRowId: (t) => t.id,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(),
  });

  useEffect(() => {
    if (!status.current || loading) return;
    status.current.textContent = `显示 ${rows.length} 笔，共 ${total} 笔`;
  }, [rows.length, total, loading, sorting]);

  const activePreset = sortPresets.find((p) => p.sorting[0]?.id === sorting[0]?.id && p.sorting[0]?.desc === sorting[0]?.desc)?.value ?? '';
  const active = activeFilterKeys(state);
  const filtered = active.length > 0;
  const moreActive = moreKeys.filter((k) => state[k]).length;
  const colCount = table.getVisibleLeafColumns().length;
  const clearAll = () => { setQInput(''); setPinned(null); setParams(clearAllPatch()); };
  const applyFilter = (patch: Record<string, string>) => {
    setPinned(null);
    setParams({ ...patch, expand: null });
    window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };
  const select = (key: HistoryURLKey, label: string, options: readonly { value: string; label: string }[], testId?: string) => (
    <select className="ix-select ix-select-compact" aria-label={label} value={state[key]} data-testid={testId} onChange={(e) => setParams({ [key]: e.target.value || null })}>
      <option value="">{label}</option>
      {state[key] && !options.some((o) => o.value === state[key]) && <option value={state[key]}>{filterChipLabel(key, state[key]).value}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  const plainOptions = (values: readonly string[]) => values.map((v) => ({ value: v, label: v }));
  const bareRows = rows.filter((t) => t.closed_at !== null && missingReviewParts(t).length === 4);
  const selectedTrades = data.filter((t) => selected.has(t.id));

  return (
    <section className="ix-page ix-history" aria-labelledby="page-title">
      <header className="ix-head">
        <h1 id="page-title" aria-label="交易历史">交易历史 <InfoTip content={`全量交易审计台 · ${workbookId ? '当前工作表' : query.stats_only ? '全部实盘合并' : '全部工作表（含模拟/演练）'} · 展开任一行查看 38 项字段完整档案并内联快编`} label="交易历史说明" /></h1>
        <div className="ix-head-actions"><button type="button" className="ix-btn" onClick={() => setDrawer(true)}><Layers size={15} aria-hidden="true" />导入批次管理</button></div>
      </header>

      <search className="ix-filterbar ix-history-filters" aria-label="交易筛选">
        <label className="ix-search"><Search size={15} aria-hidden="true" />
          <input className="ix-input" type="search" placeholder="关键词：品种、Setup、错误标签、笔记…" value={qInput} onChange={(e) => setQInput(e.target.value)} aria-label="关键词" /></label>
        {select('sym', '全部品种', (instruments.data ?? []).map((i) => ({ value: i.symbol, label: i.symbol })))}
        {select('dir', '多空', [{ value: 'LONG', label: '做多' }, { value: 'SHORT', label: '做空' }])}
        {select('style', '风格', plainOptions(['SWING', 'SCALP']))}
        {select('grade', '评级', (['A', 'B', 'C', 'F', 'NONE'] as const).map((g) => ({ value: g, label: g === 'NONE' ? '未评级' : `${g} 级` })))}
        {select('adh', '执行度', (Object.keys(adherenceLabel) as PlanAdherence[]).map((a) => ({ value: a, label: adherenceLabel[a] })))}
        <CloseOutcomePopover mode="filter" value={state.outcome} onChange={(next) => setParams({ outcome: next || null })}
          label="平仓结果筛选" placeholder="平仓结果" data-testid="history-filter-outcome" />
        <DateRangePopover from={state.from} to={state.to} onChange={({ from, to }) => setParams({ from: from || null, to: to || null })} label="交易日期区间" placeholder="起止日期" />
        <select className="ix-select ix-select-compact" aria-label="排序方式" value={activePreset} onChange={(e) => setSorting(sortPresets.find((p) => p.value === e.target.value)?.sorting ?? [])}>
          {!activePreset && <option value="">自定义排序</option>}
          {sortPresets.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
        {workbookId === null && <button type="button" className="ix-chip" aria-pressed={state.all_wb === '1'} onClick={() => setParams({ all_wb: state.all_wb ? null : '1' })}>含模拟/演练表</button>}
        <button type="button" className="ix-chip" aria-pressed={state.missing_r === '1'} onClick={() => setParams({ missing_r: state.missing_r ? null : '1' })}>仅缺 R 单</button>
        <details className="ix-more-filters" open={moreActive > 0 || undefined}>
          <summary><SlidersHorizontal size={14} aria-hidden="true" />更多维度{moreActive > 0 && <b>{moreActive}</b>}</summary>
          <div className="ix-more-grid">
            {select('setup', 'Setup', [{ value: UNSET_FILTER, label: '未填写 Setup' }, ...plainOptions(commonSetups)])}
            {select('mistake', '错误标签', plainOptions(commonMistakes))}
            {select('cycle', '市场周期', [{ value: UNSET_FILTER, label: '未填写周期' }, ...plainOptions(marketCycles)])}
            {select('session', '美东时段', sessionOptions.map((s) => ({ value: s, label: sessionName(s) })))}
            {select('weekday', '星期', weekdayOptions.map((d) => ({ value: String(d), label: weekdayName(d) })))}
            {select('hold', '持仓时长', holdOptions.map((h) => ({ value: h, label: holdLabel[h] ?? h })))}
            {select('tilt', '纪律', Object.entries(tiltLabel).map(([value, label]) => ({ value, label })))}
            {select('excursion', 'MAE/MFE', Object.entries(excursionLabel).map(([value, label]) => ({ value, label })))}
          </div>
        </details>
      </search>

      {(filtered || invalid.length > 0) && <div className="ix-active-filters" role="group" aria-label="当前筛选">
        <span className="ix-filter-label">当前筛选</span>
        {active.map((key) => {
          const { name, value } = filterChipLabel(key, state[key]);
          return <span key={key} className="ix-filter-chip">{name}{value && <b>{value}</b>}
            <button type="button" aria-label={`移除筛选 ${name}${value ? ` ${value}` : ''}`} onClick={() => { if (key === 'q') setQInput(''); setParams({ [key]: null }); }}><X size={12} aria-hidden="true" /></button></span>;
        })}
        {invalid.length > 0 && <span className="ix-notice ix-notice-inline">已忽略无效参数：{invalid.join('、')}</span>}
        {filtered && <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={clearAll}><RotateCcw size={13} aria-hidden="true" />清空全部</button>}
      </div>}

      <dl className={`ix-history-summary${loading ? ' ix-busy' : ''}`} aria-busy={loading}>
        <div><dt>匹配笔数 <InfoTip content={`已加载 ${rows.length} 笔；${historySummary ? '以下汇总覆盖全部匹配交易。' : '服务尚未提供全量汇总，以下指标仅覆盖已加载交易。'}`} label="汇总范围说明" /></dt><dd>{summary.count}</dd></div>
        <div><dt>净盈亏{!historySummary && '（已加载）'}</dt><dd className={toneClass(summary.net)}>{fmtMoney(summary.net, zen)}</dd></div>
        <div><dt>合计 R</dt><dd className={toneClass(summary.r)}>{fmtR(summary.r)}</dd></div>
        <div><dt>胜率</dt><dd>{fmtPct(summary.winRate)}</dd></div>
        <div><dt>缺 R 单</dt><dd className={summary.missing ? 'ix-negative' : ''}>{summary.missing}</dd></div>
        <div><dt>截图</dt><dd>{summary.images} <small>张</small></dd></div>
      </dl>
      <p ref={status} role="status" className="ix-visually-hidden" />

      {error && <ErrorBanner message={`交易历史读取失败：${error}`} onRetry={() => { setError(null); setRevision((v) => v + 1); }} />}
      {loading && rows.length === 0 && <Loading label="正在读取交易…" />}
      {!loading && data.length === 0 && !error && <Empty title={filtered ? '没有符合筛选的交易' : '还没有交易记录'}
        action={filtered ? <button type="button" className="ix-btn ix-btn-sm" onClick={clearAll}>清空筛选</button>
          : <button type="button" className="ix-btn ix-btn-primary ix-btn-sm" onClick={() => navigate('entry')}>去录入第一笔交易</button>} />}

      {data.length > 0 && <div className="ix-batchbar" role="toolbar" aria-label="批量操作">
        {selected.size > 0 ? <>
          <span className="ix-batchbar-count">已选 <b>{selected.size}</b> 笔</span>
          <button type="button" className="ix-btn ix-btn-sm dz-ai-btn" onClick={() => setAiBatch(selectedTrades)} disabled={selectedTrades.length === 0}>
            <Sparkles size={13} aria-hidden="true" />批量 AI 补标</button>
          <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={() => setSelected(new Set())}><X size={13} aria-hidden="true" />清除勾选</button>
        </> : <span className="ix-quiet">勾选交易后可批量 AI 补标（只填空白字段，手写内容零覆盖）</span>}
        {bareRows.length > 0 && <button type="button" className="ix-chip" onClick={() => setSelected(new Set(bareRows.map((t) => t.id)))}
          title="无心得、无总结、无截图、无 Setup 的已平仓交易">勾选本页裸单 {bareRows.length}</button>}
      </div>}

      {data.length > 0 && <section ref={tableRef} className={`ix-table-wrap ix-history-table sticky-table${loading ? ' ix-busy' : ''}`} aria-labelledby="ix-history-cap">
        <table className="ix-table">
          <caption id="ix-history-cap" className="ix-visually-hidden">交易历史，可按列排序，展开行查看交易档案</caption>
          <thead>{table.getHeaderGroups().map((group) => <tr key={group.id}>
            {group.headers.map((h) => {
              const sorted = h.column.getIsSorted();
              const num = (h.column.columnDef.meta as { num?: boolean } | undefined)?.num; // SAFETY: meta is only ever set to { num: true } above.
              return <th key={h.id} scope="col" className={num ? 'ix-num' : undefined} aria-sort={ariaSort(sorted)}>
                {h.column.getCanSort() ? <button type="button" className="ix-sort" aria-description="可排序" onClick={h.column.getToggleSortingHandler()}>
                  {flexRender(h.column.columnDef.header, h.getContext())}<span className="ix-sort-icon" aria-hidden="true" /></button>
                  : flexRender(h.column.columnDef.header, h.getContext())}
              </th>;
            })}
          </tr>)}</thead>
          <tbody>{table.getRowModel().rows.map((row) => <Fragment key={row.id}>
            <tr id={`trade-row-${row.id}`} className={`ix-row${expanded === row.id ? ' is-open' : ''}${row.original.grade === 'F' ? ' is-f' : ''}`} onClick={() => toggleRow(row.id)}>
              {row.getVisibleCells().map((cell) => {
                const num = (cell.column.columnDef.meta as { num?: boolean } | undefined)?.num; // SAFETY: see header meta note.
                return <td key={cell.id} className={num ? 'ix-num' : undefined}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>;
              })}
            </tr>
            {expanded === row.id && <tr className="ix-detail-row"><td colSpan={colCount}>
              <TradeDetailPanel key={row.id} id={row.id} zen={zen} workbooks={workbooks} onReady={revealDetail}
                onOpenDay={(t) => navigate('journal', { date: t.trading_day, workbookId: t.workbook_id, params: { jview: 'day', trade: t.id } })}
                onEdit={(id) => navigate('entry', { params: { edit: id } })}
                onFilter={applyFilter}
                onUpdated={(t: TradeDetail) => { setRows((list) => list.map((r) => (r.id === t.id ? t : r))); setPinned((p) => (p?.id === t.id ? t : p)); setRevision((v) => v + 1); }}
                onDeleted={(id) => { setRows((r) => r.filter((t) => t.id !== id)); setPinned((p) => (p?.id === id ? null : p)); if (rows.some((t) => t.id === id)) setTotal((n) => n - 1); setExpanded(null); setScrollTo(null); setParams({ expand: null }); setRevision((v) => v + 1); }} />
            </td></tr>}
          </Fragment>)}</tbody>
        </table>
      </section>}
      {rows.length < total && <div className="ix-loadmore">
        <button type="button" className="ix-btn" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? '加载中…' : `加载更多（还有 ${total - rows.length} 笔）`}</button>
      </div>}

      <BatchAIDrawer trades={aiBatch} zen={zen} onClose={() => { setAiBatch([]); setRevision((v) => v + 1); }}
        onAdopted={(t) => { setRows((list) => list.map((r) => (r.id === t.id ? t : r))); setPinned((p) => (p?.id === t.id ? t : p)); }} />
      <BatchDrawer open={drawer} onClose={() => setDrawer(false)} onFilter={(id) => { setParams({ batch: id }); setDrawer(false); }}
        onRolledBack={(id) => { if (state.batch === id) setParams({ batch: null }); setRevision((v) => v + 1); }} />
    </section>
  );
}
