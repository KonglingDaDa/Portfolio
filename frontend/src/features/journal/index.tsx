import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarRange, NotebookTabs, Table2 } from 'lucide-react';
import { api } from '../../contracts/api';
import { useAppShell } from '../../components/layout/AppShellContext';
import { InfoTip } from '../../components/ui/InfoTip';
import { DayView } from './DayView';
import { ExportButtons } from './ExportButtons';
import type { ExportTarget } from './ExportButtons';
import { todayET } from './format';
import { GalleryLightbox } from './JournalGallery';
import type { GalleryItem, GalleryState } from './JournalGallery';
import { describeError, isAbort } from './labels';
import { SheetView } from './SheetView';
import { Notice } from './ui';
import { WorkbookBar } from './WorkbookBar';
import './journal.css';

type View = 'sheet' | 'day';
const viewParam = 'jview';

function initialView(date: string): View {
  const requested = new URLSearchParams(window.location.search).get(viewParam);
  if (requested === 'sheet' || requested === 'day') return requested;
  // Arriving with a non-today date (e.g. from the statistics calendar) opens the day review directly.
  return date === todayET() ? 'sheet' : 'day';
}

function exportTarget(view: View, date: string, selected: Set<string>): ExportTarget {
  if (view === 'day') return { scope: 'DAY', tradingDay: date, label: `${date} 单日复盘` };
  if (selected.size > 0) return { scope: 'TRADES', tradeIds: [...selected], label: `已勾选 ${selected.size} 笔` };
  return { scope: 'WORKBOOK', label: '整张表格页' };
}

/** Where a `?trade=<id>` deep link lives; resolved once from the ledger so callers only pass the id. */
interface Located { id: string; workbookId: string; day: string }

interface DeepLinkArgs {
  tradeParam: string | null;
  knownBooks: readonly string[];
  activeId: string | null;
  view: View;
  date: string;
  onError: (text: string) => void;
}

/**
 * Resolves `?trade=<id>` to its workbook and trading day, switches there once, and releases the link
 * when the user leaves that day, sheet or view (so it can never pull the page back).
 */
function useTradeDeepLink({ tradeParam, knownBooks, activeId, view, date, onError }: DeepLinkArgs) {
  const { setWorkbookId, setDate, updateSearchParams } = useAppShell();
  const [resolved, setResolved] = useState<Located | null>(null);
  const applied = useRef<string | null>(null);
  // Only a resolution of the link currently in the URL counts; stale ones are ignored, not reset.
  const located = resolved && resolved.id === tradeParam ? resolved : null;

  useEffect(() => {
    if (!tradeParam) { applied.current = null; return; }
    const controller = new AbortController();
    api.getTrade(tradeParam, controller.signal).then((trade) => {
      if (!controller.signal.aborted && trade.id === tradeParam) setResolved({ id: trade.id, workbookId: trade.workbook_id, day: trade.trading_day });
    }, (reason: unknown) => {
      if (controller.signal.aborted || isAbort(reason)) return;
      onError(describeError(reason, '定位交易'));
      updateSearchParams({ trade: null, drawer: null });
    });
    return () => controller.abort();
  }, [tradeParam, updateSearchParams, onError]);

  // Switch once, as soon as the workbook list has loaded.
  const booksLoaded = knownBooks.length > 0;
  const knowsBook = located ? knownBooks.includes(located.workbookId) : false;
  useEffect(() => {
    if (!located || applied.current === located.id || !booksLoaded) return;
    applied.current = located.id;
    if (knowsBook && located.workbookId !== activeId) setWorkbookId(located.workbookId);
    if (view === 'day' && located.day !== date) setDate(located.day);
  }, [located, knowsBook, booksLoaded, activeId, view, date, setWorkbookId, setDate]);

  const clearTradeLink = useCallback(() => {
    if (new URLSearchParams(window.location.search).has('trade')) updateSearchParams({ trade: null, drawer: null });
  }, [updateSearchParams]);

  const focusTradeId = located && located.workbookId === activeId && located.day === date ? located.id : null;
  return { focusTradeId, clearTradeLink };
}

export function JournalPage() {
  const { prefs, workbooks, workbookId, setWorkbookId, reloadWorkbooks, date, setDate, search, updateSearchParams } = useAppShell();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const tradeParam = params.get('trade');
  const drawerParam = params.get('drawer') === '1';
  const jviewParam = params.get(viewParam);
  // ?jview is the single source of truth; the fallback only applies to links that omit it.
  const [fallbackView] = useState<View>(() => initialView(date));
  const view: View = jviewParam === 'sheet' || jviewParam === 'day' ? jviewParam : fallbackView;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [gallery, setGallery] = useState<GalleryState | null>(null);

  const visible = workbooks.filter((book) => !book.is_archived);
  const active = visible.find((book) => book.id === workbookId) ?? visible.find((book) => book.kind === 'LIVE') ?? visible[0] ?? null;
  const onLinkError = useCallback((text: string) => setNotice({ tone: 'error', text }), []);
  const { focusTradeId, clearTradeLink } = useTradeDeepLink({
    tradeParam, knownBooks: visible.map((book) => book.id), activeId: active?.id ?? null, view, date, onError: onLinkError,
  });

  useEffect(() => { setSelected(new Set()); }, [active?.id]);

  useEffect(() => {
    if (notice?.tone !== 'ok') return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const setView = useCallback((next: View) => {
    clearTradeLink();
    updateSearchParams({ [viewParam]: next });
  }, [clearTradeLink, updateSearchParams]);

  /** Leaving the linked trade's day (or sheet) releases the deep link so it cannot pull the view back. */
  const pickDate = useCallback((day: string) => {
    clearTradeLink();
    setDate(day);
  }, [clearTradeLink, setDate]);

  const openDay = useCallback((day: string) => {
    pickDate(day);
    setView('day');
    window.scrollTo({ top: 0 });
  }, [pickDate, setView]);

  const onZoom = useCallback((src: string, title: string) => setGallery({ items: [{ key: src, src, title }], index: 0 }), []);
  const onGallery = useCallback((items: GalleryItem[], index: number) => { if (items.length) setGallery({ items, index }); }, []);

  const target = exportTarget(view, date, selected);

  return <section className="jr-page" aria-labelledby="page-title">
    <header className="page-heading jr-page-heading">
      <h1 id="page-title" aria-label="复盘日志">复盘日志 <InfoTip content="多表格页汇总按单穿透复盘，按交易日 6 章节深度复盘；Ctrl+V 贴图，一键导出 Markdown / Notion。" label="复盘日志说明" /></h1>
    </header>

    <div className="jr-controls">
      <WorkbookBar workbooks={workbooks} activeId={active?.id ?? null} onSelect={(id) => { clearTradeLink(); setWorkbookId(id); }}
        onChanged={(selectId) => {
          reloadWorkbooks();
          if (selectId) setWorkbookId(selectId);
          setNotice({ tone: 'ok', text: '表格页已更新。' });
        }} />
      <div className="jr-viewbar">
        <fieldset className="jr-seg jr-seg-lg" aria-label="视图模式">
          <button type="button" aria-pressed={view === 'sheet'} onClick={() => setView('sheet')}><Table2 size={16} aria-hidden="true" />工作表汇总表格（按单）</button>
          <button type="button" aria-pressed={view === 'day'} onClick={() => setView('day')}><CalendarRange size={16} aria-hidden="true" />单日深度复盘（按天 6 章节）</button>
        </fieldset>
        <span className="jr-spacer" />
        <ExportButtons workbookId={active?.id ?? null} target={target} onResult={(tone, text) => setNotice({ tone, text })} />
      </div>
    </div>

    {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

    {active && view === 'sheet' && <SheetView key={active.id} workbook={active} zen={prefs.zen_mode} defaultDay={date} selected={selected} onSelectedChange={setSelected}
      onOpenDay={openDay} onZoom={onZoom} onGallery={onGallery} linkedTradeId={tradeParam} onLinkedTradeClosed={clearTradeLink} />}
    {active && view === 'day' && <DayView key={`${active.id}:${date}`} workbook={active} date={date} onPickDate={pickDate} zen={prefs.zen_mode} unit={prefs.unit}
      onZoom={onZoom} onGallery={onGallery} focusTradeId={focusTradeId} openDrawer={drawerParam} />}
    {active === null && <div className="panel empty-panel">
      <span className="empty-icon"><NotebookTabs size={22} aria-hidden="true" /></span>
      <h2>还没有可用的表格页</h2>
      <p>点击上方「新建表格页」建立实盘 / 专练 / 模拟工作表。</p>
    </div>}

    <GalleryLightbox gallery={gallery} onIndex={(index) => setGallery((current) => current ? { ...current, index } : current)} onClose={() => setGallery(null)} />
  </section>;
}
