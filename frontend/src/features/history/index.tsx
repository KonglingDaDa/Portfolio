import { useEffect, useMemo, useRef, useState } from 'react';
import { Fragment } from 'react';
import { createColumnHelper, flexRender, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import type { SortingFn, SortingState } from '@tanstack/react-table';
import { ChevronDown, ChevronRight, Layers, RotateCcw, Search, X } from 'lucide-react';
import { api } from '../../contracts/api';
import type { Direction, Grade, HistoryFilter, PlanAdherence, Trade, TradeStyle } from '../../contracts/types';
import { useAppShell } from '../../components/layout/AppShellContext';
import { cmp, div, fromInt, parseDec, sumDecimals, toFixed } from '../statistics/shared/decimal';
import { useInstruments } from '../statistics/shared/filters';
import { fmtETTime, fmtMoney, fmtPct, fmtPrice, fmtQty, fmtR, toneClass } from '../statistics/shared/format';
import { clearHistoryPreset, peekHistoryPreset, setEditTrade } from '../statistics/shared/handoff';
import { errorText, useDebounced } from '../statistics/shared/hooks';
import { adherenceLabel } from '../statistics/shared/labels';
import { AdherenceBadge, DirectionBadge, Empty, ErrorBanner, GradeBadge, Loading, PageHead, StyleBadge } from '../statistics/shared/ui';
import { BatchDrawer } from './BatchDrawer';
import { TradeDetailPanel } from './TradeDetailPanel';
import '../statistics/shared/intraday.css';
import './history.css';

interface Filters {
  q: string; symbol: string; direction: Direction | ''; style: TradeStyle | ''; grade: Grade | ''; adherence: PlanAdherence | '';
  from: string; to: string; missingR: boolean; batchId: string;
}
const emptyFilters: Filters = { q: '', symbol: '', direction: '', style: '', grade: '', adherence: '', from: '', to: '', missingR: false, batchId: '' };
const PAGE = 200;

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

export function HistoryPage() {
  const { workbookId, prefs, navigate } = useAppShell();
  const zen = prefs.zen_mode;
  const [filters, setFilters] = useState<Filters>(() => {
    const p = peekHistoryPreset();
    return p ? { ...emptyFilters, missingR: p.missingR ?? false, from: p.dateFrom ?? '', to: p.dateTo ?? '', symbol: p.symbol ?? '', batchId: p.batchId ?? '' } : emptyFilters;
  });
  useEffect(() => { clearHistoryPreset(); }, []);
  const q = useDebounced(filters.q, 300);
  const [sorting, setSorting] = useState<SortingState>(sortPresets[0]?.sorting ?? []);
  const [rows, setRows] = useState<Trade[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const instruments = useInstruments();
  const status = useRef<HTMLParagraphElement>(null);

  const query = useMemo(() => {
    const f: HistoryFilter = { limit: PAGE };
    if (workbookId) f.workbook_id = workbookId;
    if (q.trim()) f.q = q.trim();
    if (filters.symbol) f.symbol = filters.symbol;
    if (filters.direction) f.direction = filters.direction;
    if (filters.style) f.trade_style = filters.style;
    if (filters.grade) f.grade = filters.grade;
    if (filters.adherence) f.plan_adherence = filters.adherence;
    if (filters.from) f.date_from = filters.from;
    if (filters.to) f.date_to = filters.to;
    if (filters.batchId) f.import_batch_id = filters.batchId;
    return f;
  }, [workbookId, q, filters.symbol, filters.direction, filters.style, filters.grade, filters.adherence, filters.from, filters.to, filters.batchId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    api.getHistory({ ...query, offset: 0 }, controller.signal).then((r) => {
      setRows(r.trades); setTotal(r.total); setLoading(false);
    }, (e: unknown) => { if (!controller.signal.aborted) { setError(errorText(e)); setLoading(false); } });
    return () => controller.abort();
  }, [query, revision]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const r = await api.getHistory({ ...query, offset: rows.length });
      setRows((prev) => [...prev, ...r.trades]); setTotal(r.total);
    } catch (e) { setError(errorText(e)); } finally { setLoadingMore(false); }
  }

  const visible = useMemo(() => (filters.missingR ? rows.filter((t) => t.realized_r === null && t.closed_at !== null) : rows), [rows, filters.missingR]);
  const summary = useMemo(() => {
    const closed = visible.filter((t) => t.closed_at !== null);
    const wins = closed.filter((t) => (parseDec(t.net_pnl)?.v ?? 0n) > 0n).length;
    const losses = closed.filter((t) => (parseDec(t.net_pnl)?.v ?? 0n) < 0n).length;
    const rate = wins + losses ? div(fromInt(wins * 100), fromInt(wins + losses), 2) : null;
    return { net: toFixed(sumDecimals(closed.map((t) => t.net_pnl)), 2), r: toFixed(sumDecimals(closed.map((t) => t.realized_r)), 4),
      winRate: rate ? toFixed(rate, 2) : null, missing: closed.filter((t) => t.realized_r === null).length };
  }, [visible]);

  const columns = useMemo(() => [
    col.display({ id: 'expand', header: () => <span className="ix-visually-hidden">展开</span>, cell: ({ row }) => (
      <button type="button" className="ix-expand" aria-expanded={expanded === row.id} aria-label={`${expanded === row.id ? '收起' : '展开'} ${row.original.symbol} ${row.original.trading_day} 明细`}
        onClick={(e) => { e.stopPropagation(); setExpanded(expanded === row.id ? null : row.id); }}>
        {expanded === row.id ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}</button>) }),
    col.accessor((t) => `${t.trading_day} ${t.opened_at}`, { id: 'time', header: '交易日 · 开仓', sortingFn: 'alphanumeric',
      cell: ({ row: { original: t } }) => <span className="ix-cell-time"><b>{t.trading_day}</b><small>{fmtETTime(t.opened_at)} ET</small></span> }),
    col.accessor('symbol', { header: '品种', cell: ({ row: { original: t } }) => <span className="ix-cell-sym"><b>{t.symbol}</b>{t.raw_symbol !== t.symbol && <small>{t.raw_symbol}</small>}</span> }),
    col.accessor('direction', { header: '方向', enableSorting: false, cell: ({ getValue }) => <DirectionBadge direction={getValue()} /> }),
    col.accessor('trade_style', { header: '风格', enableSorting: false, cell: ({ getValue }) => <StyleBadge style={getValue()} /> }),
    col.accessor((t) => t.total_qty ?? '', { id: 'qty', header: '手数', enableSorting: false, meta: { num: true }, cell: ({ row: { original: t } }) => fmtQty(t.total_qty) }),
    col.display({ id: 'prices', header: '入场 → 出场', meta: { num: true }, cell: ({ row: { original: t } }) => <span className="ix-muted-strong">{fmtPrice(t.avg_entry_price, zen)} → {fmtPrice(t.avg_exit_price, zen)}</span> }),
    col.accessor('net_pnl', { id: 'net', header: '净盈亏', sortingFn: decimalSort('net_pnl'), meta: { num: true },
      cell: ({ row: { original: t } }) => <b className={toneClass(t.net_pnl)}>{t.closed_at ? fmtMoney(t.net_pnl, zen) : '持仓中'}</b> }),
    col.accessor((t) => t.realized_r ?? undefined, { id: 'r', header: 'R', sortingFn: decimalSort('realized_r'), sortUndefined: 'last', meta: { num: true },
      cell: ({ row: { original: t } }) => t.realized_r === null ? <span className="ix-tag ix-tag-warn">缺 R</span>
        : <b className={toneClass(t.realized_r)}>{fmtR(t.realized_r)}{t.is_manual_r && <sup title="手填 R">*</sup>}</b> }),
    col.accessor('grade', { header: '评级', enableSorting: false, cell: ({ getValue }) => <GradeBadge grade={getValue()} size="sm" /> }),
    col.accessor('plan_adherence', { header: '执行度', enableSorting: false, cell: ({ getValue }) => <AdherenceBadge value={getValue()} /> }),
    col.display({ id: 'tags', header: 'Setup / 错误', cell: ({ row: { original: t } }) => <span className="ix-cell-tags">
      {t.setup_tags.slice(0, 2).map((s) => <span key={s} className="ix-tag">{s}</span>)}
      {t.mistake_tags.slice(0, 1).map((s) => <span key={s} className="ix-tag ix-tag-warn">{s}</span>)}
      {t.setup_tags.length + t.mistake_tags.length > 3 && <span className="ix-quiet">+{t.setup_tags.length + t.mistake_tags.length - 3}</span>}</span> }),
    col.display({ id: 'source', header: '来源', cell: ({ row: { original: t } }) => t.import_batch_id
      ? <button type="button" className="ix-tag ix-tag-btn" title="只看此批次" onClick={(e) => { e.stopPropagation(); setFilters((f) => ({ ...f, batchId: t.import_batch_id ?? '' })); }}>CSV</button>
      : <span className="ix-quiet">手工</span> }),
  ], [expanded, zen]);

  const table = useReactTable({
    data: visible, columns, state: { sorting }, onSortingChange: setSorting, getRowId: (t) => t.id,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(),
  });

  useEffect(() => {
    if (!status.current || loading) return;
    status.current.textContent = `显示 ${visible.length} 笔，共 ${total} 笔`;
  }, [visible.length, total, loading, sorting]);

  const set = <K extends keyof Filters>(key: K, value: Filters[K]) => setFilters((f) => ({ ...f, [key]: value }));
  const activePreset = sortPresets.find((p) => p.sorting[0]?.id === sorting[0]?.id && p.sorting[0]?.desc === sorting[0]?.desc)?.value ?? '';
  const filtered = JSON.stringify(filters) !== JSON.stringify(emptyFilters);
  const colCount = table.getVisibleLeafColumns().length;

  return (
    <section className="ix-page ix-history" aria-labelledby="page-title">
      <PageHead eyebrow="日内交易 / HISTORY" title="交易历史"
        description={`全量交易审计台 · ${workbookId ? '当前工作表' : '全部工作表（含模拟/演练）'} · 点击行展开原始成交腿`}
        actions={<button type="button" className="ix-btn" onClick={() => setDrawer(true)}><Layers size={15} aria-hidden="true" />导入批次管理</button>} />

      <search className="ix-filterbar ix-history-filters" aria-label="交易筛选">
        <label className="ix-search"><Search size={15} aria-hidden="true" />
          <input className="ix-input" type="search" placeholder="关键词：品种、Setup、错误标签、笔记…" value={filters.q} onChange={(e) => set('q', e.target.value)} aria-label="关键词" /></label>
        <select className="ix-select ix-select-compact" aria-label="品种" value={filters.symbol} onChange={(e) => set('symbol', e.target.value)}>
          <option value="">全部品种</option>
          {(instruments.data ?? []).map((i) => <option key={i.symbol} value={i.symbol}>{i.symbol}</option>)}
        </select>
        <select className="ix-select ix-select-compact" aria-label="方向" value={filters.direction} onChange={(e) => set('direction', e.target.value as Direction | '')}>
          <option value="">多空</option><option value="LONG">做多</option><option value="SHORT">做空</option></select>
        <select className="ix-select ix-select-compact" aria-label="风格" value={filters.style} onChange={(e) => set('style', e.target.value as TradeStyle | '')}>
          <option value="">风格</option><option value="SWING">SWING</option><option value="SCALP">SCALP</option></select>
        <select className="ix-select ix-select-compact" aria-label="评级" value={filters.grade} onChange={(e) => set('grade', e.target.value as Grade | '')}>
          <option value="">评级</option>{(['A', 'B', 'C', 'F', 'NONE'] as const).map((g) => <option key={g} value={g}>{g === 'NONE' ? '未评级' : `${g} 级`}</option>)}</select>
        <select className="ix-select ix-select-compact" aria-label="执行度" value={filters.adherence} onChange={(e) => set('adherence', e.target.value as PlanAdherence | '')}>
          <option value="">执行度</option>{(Object.keys(adherenceLabel) as PlanAdherence[]).map((a) => <option key={a} value={a}>{adherenceLabel[a]}</option>)}</select>
        <span className="ix-daterange">
          <input className="ix-input" type="date" aria-label="开始日期" value={filters.from} max={filters.to || undefined} onChange={(e) => set('from', e.target.value)} />
          <span aria-hidden="true">–</span>
          <input className="ix-input" type="date" aria-label="结束日期" value={filters.to} min={filters.from || undefined} onChange={(e) => set('to', e.target.value)} /></span>
        <select className="ix-select ix-select-compact" aria-label="排序方式" value={activePreset} onChange={(e) => setSorting(sortPresets.find((p) => p.value === e.target.value)?.sorting ?? [])}>
          {!activePreset && <option value="">自定义排序</option>}
          {sortPresets.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
        <button type="button" className="ix-chip" aria-pressed={filters.missingR} onClick={() => set('missingR', !filters.missingR)}>仅缺 R 单</button>
        {filters.batchId && <button type="button" className="ix-chip" aria-pressed="true" onClick={() => set('batchId', '')} title="清除批次筛选">
          批次 {filters.batchId.slice(-6)} <X size={12} aria-hidden="true" /></button>}
        {filtered && <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={() => setFilters(emptyFilters)}><RotateCcw size={13} aria-hidden="true" />重置</button>}
      </search>

      <dl className="ix-history-summary">
        <div><dt>显示 / 总数</dt><dd>{visible.length} <small>/ {total}</small></dd></div>
        <div><dt>净盈亏（已加载）</dt><dd className={toneClass(summary.net)}>{fmtMoney(summary.net, zen)}</dd></div>
        <div><dt>合计 R</dt><dd className={toneClass(summary.r)}>{fmtR(summary.r)}</dd></div>
        <div><dt>胜率</dt><dd>{fmtPct(summary.winRate)}</dd></div>
        <div><dt>缺 R 单</dt><dd className={summary.missing ? 'ix-negative' : ''}>{summary.missing}</dd></div>
      </dl>
      <p ref={status} role="status" className="ix-visually-hidden" />

      {error && <ErrorBanner message={`交易历史读取失败：${error}`} onRetry={() => setRevision((v) => v + 1)} />}
      {loading && rows.length === 0 && <Loading label="正在读取交易…" />}
      {!loading && visible.length === 0 && !error && <Empty title={filtered ? '没有符合筛选的交易' : '还没有交易记录'}
        action={filtered ? <button type="button" className="ix-btn ix-btn-sm" onClick={() => setFilters(emptyFilters)}>清空筛选</button>
          : <button type="button" className="ix-btn ix-btn-primary ix-btn-sm" onClick={() => navigate('entry')}>去录入第一笔交易</button>}>
        {filters.missingR ? '已加载的交易里没有缺 R 单。' : undefined}</Empty>}

      {visible.length > 0 && <section className={`ix-table-wrap ix-history-table${loading ? ' ix-busy' : ''}`} aria-labelledby="ix-history-cap">
        <table className="ix-table">
          <caption id="ix-history-cap" className="ix-visually-hidden">交易历史，可按列排序，点击行展开成交明细</caption>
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
            <tr className={`ix-row${expanded === row.id ? ' is-open' : ''}${row.original.grade === 'F' ? ' is-f' : ''}`} onClick={() => setExpanded(expanded === row.id ? null : row.id)}>
              {row.getVisibleCells().map((cell) => {
                const num = (cell.column.columnDef.meta as { num?: boolean } | undefined)?.num; // SAFETY: see header meta note.
                return <td key={cell.id} className={num ? 'ix-num' : undefined}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>;
              })}
            </tr>
            {expanded === row.id && <tr className="ix-detail-row"><td colSpan={colCount}>
              <TradeDetailPanel key={row.id} id={row.id} zen={zen} onOpenDay={(day) => navigate('journal', { date: day, workbookId: row.original.workbook_id })}
                onEdit={(id) => { setEditTrade(id); navigate('entry'); }}
                onDeleted={(id) => { setRows((r) => r.filter((t) => t.id !== id)); setTotal((n) => n - 1); setExpanded((current) => current === id ? null : current); }} />
            </td></tr>}
          </Fragment>)}</tbody>
        </table>
      </section>}
      {rows.length < total && <div className="ix-loadmore">
        <button type="button" className="ix-btn" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? '加载中…' : `加载更多（还有 ${total - rows.length} 笔）`}</button>
        {filters.missingR && <span className="ix-quiet">「仅缺 R」只在已加载的交易里筛选。</span>}
      </div>}

      <BatchDrawer open={drawer} onClose={() => setDrawer(false)} onFilter={(id) => { set('batchId', id); setDrawer(false); }}
        onRolledBack={(id) => { if (filters.batchId === id) set('batchId', ''); setRevision((v) => v + 1); }} />
    </section>
  );
}
