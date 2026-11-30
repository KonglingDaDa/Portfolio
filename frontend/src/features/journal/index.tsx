import { useCallback, useEffect, useId, useState } from 'react';
import { CalendarRange, NotebookTabs, Table2 } from 'lucide-react';
import { useAppShell } from '../../components/layout/AppShellContext';
import { DayView } from './DayView';
import { ExportButtons } from './ExportButtons';
import type { ExportTarget } from './ExportButtons';
import { todayET } from './format';
import { SheetView } from './SheetView';
import { CloseButton, Modal, Notice } from './ui';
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

function Lightbox({ image, onClose }: { image: { src: string; title: string } | null; onClose: () => void }) {
  const titleId = useId();
  return <Modal open={image !== null} onClose={onClose} labelledBy={titleId} className="jr-lightbox">
    {image && <figure className="jr-lightbox-body">
      <figcaption className="jr-modal-head"><h1 id={titleId}>{image.title}</h1><CloseButton onClick={onClose} /></figcaption>
      <img src={image.src} alt={image.title} />
    </figure>}
  </Modal>;
}

export function JournalPage() {
  const { prefs, workbooks, workbookId, setWorkbookId, reloadWorkbooks, date, setDate } = useAppShell();
  const [view, setViewState] = useState<View>(() => initialView(date));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [zoom, setZoom] = useState<{ src: string; title: string } | null>(null);

  const visible = workbooks.filter((book) => !book.is_archived);
  const active = visible.find((book) => book.id === workbookId) ?? visible.find((book) => book.kind === 'LIVE') ?? visible[0] ?? null;

  useEffect(() => { setSelected(new Set()); }, [active?.id]);

  useEffect(() => {
    if (notice?.tone !== 'ok') return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);

  const setView = useCallback((next: View) => {
    setViewState(next);
    const url = new URL(window.location.href);
    url.searchParams.set(viewParam, next);
    window.history.replaceState(null, '', url);
  }, []);

  const openDay = useCallback((day: string) => {
    setDate(day);
    setView('day');
    window.scrollTo({ top: 0 });
  }, [setDate, setView]);

  const onZoom = useCallback((src: string, title: string) => setZoom({ src, title }), []);

  const target = exportTarget(view, date, selected);

  return <section className="jr-page" aria-labelledby="page-title">
    <header className="page-heading jr-page-heading">
      <p className="eyebrow">日内交易 / JOURNAL</p>
      <h1 id="page-title">复盘日志</h1>
      <p>多表格页汇总按单穿透复盘，按交易日 6 章节深度复盘；Ctrl+V 贴图，一键导出 Markdown / Notion。</p>
    </header>

    <div className="jr-controls">
      <WorkbookBar workbooks={workbooks} activeId={active?.id ?? null} onSelect={(id) => setWorkbookId(id)}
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

    {active && view === 'sheet' && <SheetView key={active.id} workbook={active} zen={prefs.zen_mode} defaultDay={date} selected={selected} onSelectedChange={setSelected} onOpenDay={openDay} onZoom={onZoom} />}
    {active && view === 'day' && <DayView key={`${active.id}:${date}`} workbook={active} date={date} onPickDate={setDate} zen={prefs.zen_mode} unit={prefs.unit} onZoom={onZoom} />}
    {active === null && <div className="panel empty-panel">
      <span className="empty-icon"><NotebookTabs size={22} aria-hidden="true" /></span>
      <h2>还没有可用的表格页</h2>
      <p>点击上方「新建表格页」建立实盘 / 专练 / 模拟工作表。</p>
    </div>}

    <Lightbox image={zoom} onClose={() => setZoom(null)} />
  </section>;
}
