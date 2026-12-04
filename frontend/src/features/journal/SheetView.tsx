import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ImageIcon, Loader2, NotebookPen, Plus, Search } from 'lucide-react';
import { api } from '../../contracts/api';
import { useStickyTableFit } from '../../components/ui/stickyTable';
import type { CloseOutcome, HistoryResult, Trade, TradeDetail, Workbook } from '../../contracts/types';
import { etClock, money, pctText, qtyText, rText, toneClass, WEEKDAY_CN } from './format';
import type { GalleryItem } from './JournalGallery';
import { describeError, isAbort } from './labels';
import { firstLine, hasImage } from './Markdown';
import { QuickTradeDialog } from './QuickTradeDialog';
import { TradeDrawer } from './TradeDrawer';
import { DirectionPill, GradeSeal, Notice, StylePill } from './ui';
import { CloseOutcomePopover } from '../../components/trade/CloseOutcomePill';
import { isCloseOutcome } from '../../components/trade/closeOutcome';
import { patchReview } from '../../components/trade/review';

type Sort = 'OPENED_DESC' | 'OPENED_ASC' | 'NET_PNL_DESC' | 'NET_PNL_ASC';
const PAGE = 200;

/** Screenshot column: gallery size, or a marker for images embedded only in the notes. */
function PicCell({ count, inline }: { count: number; inline: boolean }) {
  if (count > 0) return <span className="jr-pic-count"><ImageIcon size={15} aria-hidden="true" />{count}<span className="jr-sr-only"> 张截图</span></span>;
  if (inline) return <ImageIcon size={16} className="jr-has-pic" aria-label="笔记内含截图" />;
  return <span className="jr-muted">—</span>;
}

interface Props {
  workbook: Workbook;
  zen: boolean;
  defaultDay: string;
  selected: Set<string>;
  onSelectedChange: (ids: Set<string>) => void;
  onOpenDay: (day: string) => void;
  onZoom: (src: string, title: string) => void;
  onGallery: (items: GalleryItem[], index: number) => void;
  /** `?trade=<id>` deep link: opens that trade's review drawer. */
  linkedTradeId: string | null;
  onLinkedTradeClosed: () => void;
}

/** Mode 1: per-trade summary table of one workbook sheet. */
export function SheetView({ workbook, zen, defaultDay, selected, onSelectedChange, onOpenDay, onZoom, onGallery, linkedTradeId, onLinkedTradeClosed }: Props) {
  const [result, setResult] = useState<HistoryResult | null>(null);
  const [rows, setRows] = useState<Trade[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('OPENED_DESC');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const tableRef = useStickyTableFit<HTMLElement>();
  const [revision, setRevision] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  // A row the user opened wins; otherwise the ?trade deep link decides which drawer is open.
  const drawerId = openId ?? linkedTradeId;
  const closeDrawer = () => {
    if (drawerId === linkedTradeId) onLinkedTradeClosed();
    setOpenId(null);
  };

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    api.getWorkbookTrades(workbook.id, { sort, limit: PAGE, offset: 0, ...(search ? { q: search } : {}) }, controller.signal).then((data) => {
      setResult(data); setRows(data.trades); setLoading(false);
    }, (reason: unknown) => {
      if (isAbort(reason)) return;
      setError(describeError(reason, '读取工作表交易')); setLoading(false);
    });
    return () => controller.abort();
  }, [workbook.id, sort, search, revision]);

  const loadMore = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getWorkbookTrades(workbook.id, { sort, limit: PAGE, offset: rows.length, ...(search ? { q: search } : {}) });
      setRows((current) => [...current, ...data.trades]);
    } catch (reason) {
      setError(describeError(reason, '加载更多交易'));
    } finally {
      setLoading(false);
    }
  }, [workbook.id, sort, search, rows.length]);

  const allChecked = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const summary = result?.summary;
  const replaceRow = (trade: TradeDetail) => {
    setRows((current) => current.map((row) => (row.id === trade.id ? trade : row)));
    void api.getWorkbookTrades(workbook.id, { sort, limit: 1, offset: 0, ...(search ? { q: search } : {}) })
      .then((data) => setResult((prev) => (prev
        ? { ...prev, total: data.total, ...(data.summary ? { summary: data.summary } : {}) }
        : data)), () => {});
  };
  /** Inline 平仓结果 pick on a closed row: revision-guarded review PATCH; failures surface in the sheet notice. */
  const saveOutcome = async (trade: Trade, next: string) => {
    if (!isCloseOutcome(next)) { setError(`无效的平仓结果：${next}`); return; }
    try {
      replaceRow(await patchReview(trade, { close_outcome: next as CloseOutcome }));
    } catch (reason) {
      setError(describeError(reason, '保存平仓结果'));
    }
  };

  const header = useMemo(() => <tr>
    <th scope="col" className="jr-col-check">
      <input type="checkbox" aria-label="全选当前页交易" checked={allChecked} onChange={(event) => {
        const next = new Set(selected);
        for (const row of rows) { if (event.target.checked) next.add(row.id); else next.delete(row.id); }
        onSelectedChange(next);
      }} />
    </th>
    <th scope="col">日期</th><th scope="col">星期</th><th scope="col">时间</th><th scope="col">品种</th><th scope="col">方向</th><th scope="col" className="num">手数</th>
    <th scope="col">风格</th><th scope="col">Setup</th><th scope="col" className="num">净盈亏</th><th scope="col" className="num">Realized R</th>
    <th scope="col">平仓结果</th><th scope="col">评级</th><th scope="col">贴图</th><th scope="col">笔记摘要</th>
  </tr>, [allChecked, rows, selected, onSelectedChange]);

  return <section className="jr-sheet" aria-labelledby="jr-sheet-title">
    <div className="jr-sheet-head">
      <div>
        <h2 id="jr-sheet-title" className="jr-h2">{workbook.name}<span className="jr-muted"> · 汇总表（按单）</span></h2>
        {summary && <p className="jr-sheet-summary">
          <span>{result?.total ?? 0} 笔</span>
          <span className={toneClass(summary.net_pnl)}>{money(summary.net_pnl, zen, true)}</span>
          <span className={toneClass(summary.realized_r)}>{rText(summary.realized_r)}</span>
          <span>胜率 {pctText(summary.win_rate)}</span>
          {selected.size > 0 && <span className="jr-selected-count">已勾选 {selected.size} 笔 <button type="button" className="jr-link" onClick={() => onSelectedChange(new Set())}>清空</button></span>}
        </p>}
      </div>
      <div className="jr-sheet-tools">
        <label className="jr-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" aria-label="搜索品种、Setup、错误标签或笔记" placeholder="搜索品种 / Setup / 笔记…" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <select aria-label="排序" value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
          <option value="OPENED_DESC">时间 新→旧</option>
          <option value="OPENED_ASC">时间 旧→新</option>
          <option value="NET_PNL_DESC">净盈亏 高→低</option>
          <option value="NET_PNL_ASC">净盈亏 低→高</option>
        </select>
        <button type="button" className="jr-btn jr-btn-accent" onClick={() => setQuickOpen(true)}>
          <Plus size={15} aria-hidden="true" />在当前表格页记一笔
        </button>
      </div>
    </div>

    {flash && <Notice tone="ok" onDismiss={() => setFlash(null)}>{flash}</Notice>}
    {error && <Notice tone="error">{error} <button type="button" className="jr-link" onClick={() => setRevision((v) => v + 1)}>重试</button></Notice>}

    <section ref={tableRef} className="jr-table-wrap jr-table-main sticky-table" aria-labelledby="jr-sheet-title">
      <table className="jr-table jr-table-trades">
        <thead>{header}</thead>
        <tbody>
          {rows.map((row) => {
            const note = firstLine(row.notes_md);
            const inline = hasImage(row.notes_md);
            return <tr key={row.id} className={selected.has(row.id) ? 'is-selected' : undefined} onClick={(event) => {
              if ((event.target as HTMLElement).closest('input, button, a')) return;
              setOpenId(row.id);
            }}>
              <td className="jr-col-check">
                <input type="checkbox" aria-label={`勾选 ${row.trading_day} ${row.symbol}`} checked={selected.has(row.id)} onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) next.add(row.id); else next.delete(row.id);
                  onSelectedChange(next);
                }} />
              </td>
              <th scope="row" className="num">
                <button type="button" className="jr-row-open" onClick={() => setOpenId(row.id)} aria-label={`打开 ${row.trading_day} ${etClock(row.opened_at)} ${row.symbol} 单笔复盘`}>{row.trading_day}</button>
              </th>
              <td>{WEEKDAY_CN[row.weekday]}</td>
              <td className="num">{etClock(row.opened_at)}</td>
              <td className="jr-strong">{row.symbol}</td>
              <td><DirectionPill direction={row.direction} /></td>
              <td className="num">{qtyText(row.total_qty)}</td>
              <td><StylePill style={row.trade_style} /></td>
              <td className="jr-col-setup">{row.setup_tags.length ? row.setup_tags.join(' · ') : <span className="jr-muted">未填</span>}</td>
              <td className={`num jr-strong ${toneClass(row.net_pnl)}`}>{money(row.net_pnl, zen, true)}</td>
              <td className={`num ${toneClass(row.realized_r)}`}>{rText(row.realized_r)}</td>
              <td data-testid="sheet-close-outcome">{row.closed_at
                ? <CloseOutcomePopover value={row.close_outcome} variant="cell" label={`${row.trading_day} ${row.symbol} 平仓结果`}
                  onChange={(next) => void saveOutcome(row, next)} />
                : <span className="jr-muted">—</span>}</td>
              <td><GradeSeal grade={row.grade} /></td>
              <td><PicCell count={row.attachment_count} inline={inline} /></td>
              <td className="jr-col-note">{note ? <span className="jr-col-note-text" title={note}>{note}</span> : <span className="jr-muted">—</span>}</td>
            </tr>;
          })}
        </tbody>
      </table>
      {!loading && rows.length === 0 && !error && <div className="jr-empty">
        <NotebookPen size={22} aria-hidden="true" />
        <p>{search ? '没有匹配的交易。' : '这张表格页还没有交易。点「在当前表格页记一笔」或去「交易录入」导入 CSV。'}</p>
      </div>}
    </section>
    <div className="jr-table-foot">
      {loading && <span className="jr-muted jr-inline"><Loader2 className="jr-spin" size={15} aria-hidden="true" />读取中…</span>}
      {result && rows.length < result.total && !loading && <button type="button" className="jr-btn" onClick={() => void loadMore()}>加载更多（{rows.length}/{result.total}）</button>}
      <span className="jr-spacer" />
      <button type="button" className="jr-btn jr-btn-ghost" onClick={() => onOpenDay(defaultDay)}>
        打开 {defaultDay} 单日深度复盘 <ArrowUpRight size={15} aria-hidden="true" />
      </button>
    </div>

    {drawerId && <TradeDrawer key={drawerId} tradeId={drawerId} zen={zen} onClose={closeDrawer} onSaved={replaceRow}
      onOpenDay={(day) => { closeDrawer(); onOpenDay(day); }} onZoom={onZoom} onGallery={onGallery} />}
    {quickOpen && <QuickTradeDialog key={defaultDay} zen={zen} workbookId={workbook.id} workbookName={workbook.name} defaultDay={defaultDay}
      onClose={() => setQuickOpen(false)} onGallery={onGallery}
      onCreated={(trades) => {
        setQuickOpen(false);
        setFlash(`已记入 ${trades.length} 笔：${trades.map((trade) => `${trade.trading_day} ${trade.symbol}`).join('、')}`);
        setRevision((v) => v + 1);
      }} />}
  </section>;
}
