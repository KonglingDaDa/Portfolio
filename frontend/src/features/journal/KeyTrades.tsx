import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, BookOpenText, Check, ChevronDown, ChevronRight, ChevronUp, CloudDownload, ExternalLink, ImageIcon, ImagePlus, Languages, Loader2, Maximize2, Plus,
  ShieldAlert, Sparkles, Star, Trash2,
} from 'lucide-react';
import { AsciiStandby } from '../../components/ascii/AsciiStandby';
import { useAppShell } from '../../components/layout/AppShellContext';
import { TradeAIDraftCard } from '../../components/trade/TradeAIDraftCard';
import { TradeReviewNotes } from '../../components/trade/TradeReviewNotes';
import { api, attachmentURL } from '../../contracts/api';
import type { RedLineResult, ReferenceReview, TradeAIDraft, TradeDetail, TradeReviewPatch } from '../../contracts/types';
import { addDecimals, decimalSign, durationText, etClock, minutesBetween, money, numText, rText, toneClass } from './format';
import { AttachmentStrip, attachmentItems, draftsOf } from './JournalGallery';
import { describeError } from './labels';
import { IMAGE_ACCEPT, pastedImage, useAttachmentUpload } from './paste';
import { ExecutionsTable, ScaleInWarning, TradeMetricsGrid } from './TradeMetrics';
import { positionStory } from './tradeMath';
import { AdherencePill, CloseButton, DirectionPill, GradeSeal, Modal, Notice, StylePill } from './ui';
import { CloseOutcomePill } from '../../components/trade/CloseOutcomePill';
import { tallyCloseOutcomes } from '../../components/trade/closeOutcome';

interface ChartSlotProps {
  label: string;
  attachmentId: string | null;
  onChange: (id: string | null) => void;
  onZoom: () => void;
  compact?: boolean;
}

/** Image slot: click to upload, focus + Ctrl+V to paste, click image for the lightbox. */
function ChartSlot({ label, attachmentId, onChange, onZoom, compact = false }: ChartSlotProps) {
  const { upload, busy, error, clearError } = useAttachmentUpload();
  const input = useRef<HTMLInputElement>(null);
  async function attach(file: File) {
    const attachment = await upload(file);
    if (attachment) onChange(attachment.id);
  }
  return <div className={`jr-chart-slot${compact ? ' is-compact' : ''}`} onPaste={(event) => {
    const file = pastedImage(event);
    if (file) { event.preventDefault(); void attach(file); }
  }}>
    {attachmentId
      ? <>
        <button type="button" className="jr-chart-img" onClick={onZoom} aria-label={`放大查看 ${label}`}>
          <img src={attachmentURL(attachmentId)} alt={label} loading="lazy" decoding="async" />
          <span className="jr-zoom-hint"><Maximize2 size={14} aria-hidden="true" />点击放大</span>
        </button>
        <div className="jr-chart-actions">
          <button type="button" className="jr-chip-btn" onClick={() => input.current?.click()} disabled={busy}><ImagePlus size={14} aria-hidden="true" />替换</button>
          <button type="button" className="jr-chip-btn" onClick={() => onChange(null)}><Trash2 size={14} aria-hidden="true" />移除</button>
        </div>
      </>
      : <button type="button" className="jr-dropzone jr-dropzone-ascii" onClick={() => input.current?.click()} disabled={busy}>
        {busy ? <span className="jr-dropzone-text"><Loader2 className="jr-spin" size={18} aria-hidden="true" />上传中…</span> : <>
          <AsciiStandby decorative caption="ASCII · 5M PA FEED STANDBY · NO CHART" />
          <span className="jr-dropzone-text"><ImagePlus size={18} aria-hidden="true" />点击上传，或选中此框后 Ctrl+V / ⌘V 粘贴{label}</span>
        </>}
      </button>}
    <input ref={input} type="file" accept={IMAGE_ACCEPT} hidden
      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void attach(file); }} />
    {error && <Notice tone="error" onDismiss={clearError}>{error}</Notice>}
  </div>;
}

type Lang = 'zh' | 'en' | 'both';
type Pane = 'my' | 'ref';

function paragraphs(text: string) { return text.split(/\n\s*\n/).map((entry) => entry.trim()).filter(Boolean); }

/**
 * Reference review reader: 60% chart (My Review ⇄ External Review in the same window), 40% bilingual
 * pane with public-page fetch and AI translation.
 */
function BilingualReader({ open, onClose, reference, onChange, day, onZoomChart, initialPane }: {
  open: boolean; onClose: () => void; reference: ReferenceReview; onChange: (next: ReferenceReview) => void; day: string;
  onZoomChart: (which: Pane) => void; initialPane: Pane;
}) {
  const titleId = useId();
  const [lang, setLang] = useState<Lang>('both');
  const [pane, setPane] = useState<Pane>(initialPane);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [url, setUrl] = useState(reference.ref_source_url);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const hasText = Boolean(reference.ref_english_text.trim() || reference.ref_chinese_translation.trim());

  useEffect(() => {
    if (!open) return;
    setEditing(!hasText); setError(null); setInfo(null); setPane(initialPane); setUrl(reference.ref_source_url);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function translate() {
    if (!reference.ref_english_text.trim()) { setError('请先粘贴或拉取英文原文。'); return; }
    setBusy(true); setError(null);
    try {
      const result = await api.translate({ english_text: reference.ref_english_text, ...(reference.ref_source_title ? { source_title: reference.ref_source_title } : {}) });
      onChange({ ...reference, ref_chinese_translation: result.chinese_translation });
      setEditing(false); setLang('both');
    } catch (reason) {
      setError(describeError(reason, 'AI 翻译'));
    } finally {
      setBusy(false);
    }
  }

  async function fetchPage() {
    const target = url.trim();
    if (!/^https?:\/\//i.test(target)) { setError('请输入以 http(s):// 开头的公开参考页地址。'); return; }
    setFetching(true); setError(null); setInfo(null);
    try {
      const result = await api.fetchExternalReference({ url: target, trading_day: day });
      if (result.requires_paste || !result.item) {
        onChange({ ...reference, ref_source_url: target });
        setEditing(true);
        setInfo(`该页面需要登录或受付费墙保护，无法自动拉取${result.detail ? `（${result.detail}）` : ''}。请在原网页复制英文原文，粘贴到下方「英文原文」。`);
        return;
      }
      const item = result.item;
      onChange({ ...reference, ref_source_url: item.url || target, ref_source_title: item.title || reference.ref_source_title, ref_english_text: item.content });
      setEditing(false); setLang('en');
      setInfo(`已拉取「${item.title || item.source}」${item.published_at ? `（发布于 ${item.published_at.slice(0, 10)}）` : ''}；可点「AI 自动中文翻译」生成对照。`);
    } catch (reason) {
      setError(describeError(reason, '拉取参考页'));
    } finally {
      setFetching(false);
    }
  }

  const en = paragraphs(reference.ref_english_text);
  const zh = paragraphs(reference.ref_chinese_translation);
  const rows = Math.max(en.length, zh.length);

  return <Modal open={open} onClose={onClose} labelledBy={titleId} className="jr-reader">
    <div className="jr-reader-body">
      <header className="jr-modal-head">
        <div><h1 id={titleId}>{reference.ref_source_title || '外部参考复盘（BTC / 盘后标注）'}</h1><p className="jr-modal-sub">{day} · 我的主图与外部参考同窗对照</p></div>
        <div className="jr-inline">
          <fieldset className="jr-seg jr-seg-sm" aria-label="左侧图表">
            <button type="button" aria-pressed={pane === 'my'} onClick={() => setPane('my')}>My Review 我的主图</button>
            <button type="button" aria-pressed={pane === 'ref'} onClick={() => setPane('ref')}>External Review 外部参考图</button>
          </fieldset>
          {reference.ref_source_url && /^https?:\/\//i.test(reference.ref_source_url) && <a className="jr-chip-btn" href={reference.ref_source_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" />官网原文</a>}
          <CloseButton onClick={onClose} />
        </div>
      </header>
      <div className="jr-reader-split">
        <div className="jr-reader-chart">
          {pane === 'my'
            ? <ChartSlot key="my" label="My Review 复盘主图" attachmentId={reference.my_chart_attachment_id} onChange={(id) => onChange({ ...reference, my_chart_attachment_id: id })}
              onZoom={() => onZoomChart('my')} />
            : <ChartSlot key="ref" label="参考复盘图" attachmentId={reference.ref_chart_attachment_id} onChange={(id) => onChange({ ...reference, ref_chart_attachment_id: id })}
              onZoom={() => onZoomChart('ref')} />}
        </div>
        <div className="jr-reader-text">
          <form className="jr-reader-fetch" onSubmit={(event) => { event.preventDefault(); void fetchPage(); }}>
            <input type="url" aria-label="公开参考页地址" placeholder="粘贴公开参考页 URL（如 BTC 盘后复盘）" value={url} onChange={(event) => setUrl(event.target.value)} />
            <button type="submit" className="jr-btn" disabled={fetching}>
              {fetching ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <CloudDownload size={15} aria-hidden="true" />}拉取</button>
          </form>
          <div className="jr-reader-tools">
            <fieldset className="jr-seg jr-seg-sm" aria-label="阅读语言">
              {([['zh', '中文'], ['en', 'English'], ['both', '双语并排']] as const).map(([key, text]) =>
                <button key={key} type="button" aria-pressed={lang === key && !editing} onClick={() => { setLang(key); setEditing(false); }}>{text}</button>)}
              <button type="button" aria-pressed={editing} onClick={() => setEditing(true)}>编辑原文</button>
            </fieldset>
            <button type="button" className="jr-btn jr-btn-accent" disabled={busy} onClick={() => void translate()}>
              {busy ? <Loader2 className="jr-spin" size={15} aria-hidden="true" /> : <Languages size={15} aria-hidden="true" />}AI 自动中文翻译
            </button>
          </div>
          {info && <Notice tone="info" onDismiss={() => setInfo(null)}>{info}</Notice>}
          {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}
          {editing
            ? <div className="jr-reader-edit">
              <label className="jr-field"><span className="jr-field-label">标题</span><input value={reference.ref_source_title} onChange={(event) => onChange({ ...reference, ref_source_title: event.target.value })} placeholder="Brooks Trading Course · Emini 11-25" /></label>
              <label className="jr-field"><span className="jr-field-label">原文链接</span><input type="url" value={reference.ref_source_url} onChange={(event) => onChange({ ...reference, ref_source_url: event.target.value })} placeholder="https://" /></label>
              <label className="jr-field"><span className="jr-field-label">英文原文（粘贴）</span><textarea className="jr-textarea" rows={8} value={reference.ref_english_text} onChange={(event) => onChange({ ...reference, ref_english_text: event.target.value })} /></label>
              <label className="jr-field"><span className="jr-field-label">中文译文（可手改）</span><textarea className="jr-textarea" rows={8} value={reference.ref_chinese_translation} onChange={(event) => onChange({ ...reference, ref_chinese_translation: event.target.value })} /></label>
            </div>
            : <div className={`jr-reader-read is-${lang}`}>
              {rows === 0 && <p className="jr-muted">还没有解说文本。粘贴参考页地址点「拉取」，或点「编辑原文」粘贴英文后用 AI 翻译。</p>}
              {lang === 'both'
                ? Array.from({ length: rows }, (_, index) => <div key={index} className="jr-bi-row"><p lang="zh-CN">{zh[index] ?? ''}</p><p lang="en">{en[index] ?? ''}</p></div>)
                : (lang === 'zh' ? zh : en).map((text, index) => <p key={index} lang={lang === 'zh' ? 'zh-CN' : 'en'}>{text}</p>)}
            </div>}
        </div>
      </div>
    </div>
  </Modal>;
}

/** The day's two reference charts. Zooming opens the day gallery (charts + every trade screenshot). */
export function ReferenceCharts({ reference, onChange, day, onZoomChart }: {
  reference: ReferenceReview; onChange: (next: ReferenceReview) => void; day: string; onZoomChart: (which: 'my' | 'ref') => void;
}) {
  const [readerOpen, setReaderOpen] = useState(false);
  const [readerPane, setReaderPane] = useState<Pane>('ref');
  const hasExternal = Boolean(reference.ref_chart_attachment_id || reference.ref_english_text.trim() || reference.ref_chinese_translation.trim());
  return <div className="jr-charts">
    <figure className="jr-chart-card">
      <figcaption><strong>My Review</strong><span className="jr-muted">我的复盘主图</span>
        <button type="button" className="jr-chip-btn" onClick={() => { setReaderPane('my'); setReaderOpen(true); }}><BookOpenText size={14} aria-hidden="true" />同窗对照</button>
      </figcaption>
      <ChartSlot label="My Review 复盘主图" attachmentId={reference.my_chart_attachment_id}
        onChange={(id) => onChange({ ...reference, my_chart_attachment_id: id })}
        onZoom={() => onZoomChart('my')} />
    </figure>
    {hasExternal
      ? <figure className="jr-chart-card">
        <figcaption><strong>External Review</strong><span className="jr-muted">{reference.ref_source_title || 'BTC 参考复盘'}</span>
          <button type="button" className="jr-chip-btn" onClick={() => { setReaderPane('ref'); setReaderOpen(true); }}><BookOpenText size={14} aria-hidden="true" />双语对照阅读</button>
        </figcaption>
        {reference.ref_chart_attachment_id
          ? <button type="button" className="jr-chart-img" onClick={() => { setReaderPane('ref'); setReaderOpen(true); }} aria-label="打开外部参考复盘双语阅读">
            <img src={attachmentURL(reference.ref_chart_attachment_id)} alt="外部参考复盘图" loading="lazy" decoding="async" />
            <span className="jr-zoom-hint"><BookOpenText size={14} aria-hidden="true" />图文对照</span>
          </button>
          : <button type="button" className="jr-dropzone jr-dropzone-ascii" onClick={() => { setReaderPane('ref'); setReaderOpen(true); }}>
            <AsciiStandby decorative seed={11} caption="ASCII · BTC REVIEW CHART MISSING" />
            <span className="jr-dropzone-text"><BookOpenText size={16} aria-hidden="true" />已有解说文本，点此补参考图或阅读</span>
          </button>}
        {reference.ref_chinese_translation && <p className="jr-ref-excerpt">{paragraphs(reference.ref_chinese_translation)[0]}</p>}
      </figure>
      : <figure className="jr-chart-card">
        <figcaption><strong>External Review</strong><span className="jr-muted">BTC 参考复盘 · 本日未添加</span></figcaption>
        <button type="button" className="jr-dropzone jr-dropzone-ascii" onClick={() => { setReaderPane('ref'); setReaderOpen(true); }}>
          <AsciiStandby decorative seed={11} caption="ASCII · BTC REVIEW FEED STANDBY" />
          <span className="jr-dropzone-text"><Plus size={15} aria-hidden="true" />添加外部参考复盘（BTC 标注图 / 英文解说 → AI 双语对照）</span>
        </button>
      </figure>}
    <BilingualReader open={readerOpen} onClose={() => setReaderOpen(false)} reference={reference} onChange={onChange} day={day} onZoomChart={onZoomChart} initialPane={readerPane} />
  </div>;
}

interface TimelineProps {
  trades: TradeDetail[];
  zen: boolean;
  redLines: RedLineResult[];
  focusId: string | null;
  onOpenTrade: (id: string) => void;
  /** Opens the day gallery at this trade's `index`-th screenshot. */
  onOpenAttachment: (tradeId: string, index: number) => void;
  /** Unreviewed AI trade drafts by trade id. */
  drafts: ReadonlyMap<string, TradeAIDraft>;
  /** Guarded review PATCH; the day view refreshes 03/04 afterwards. Throws on failure. */
  onSaveReview: (trade: TradeDetail, patch: TradeReviewPatch) => Promise<void>;
  onDismissDraft: (draft: TradeAIDraft) => void;
  onZoom: (src: string, title: string) => void;
  /** The day's most impactful trade is never folded away. */
  bestTradeId?: string | null;
}

type Filter = 'all' | 'key' | 'violated' | 'unrated' | 'ai';
const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' }, { id: 'key', label: '关键单' }, { id: 'violated', label: '触线' }, { id: 'unrated', label: '未评' }, { id: 'ai', label: 'AI待审' },
];
/** Fold runs of routine trades only on busy days. */
const FOLD_THRESHOLD = 6;
/** A trade worth showing on its own row regardless of key-trade flags: |R| ≥ 2. */
const bigR = (value: string | null) => value != null && Number.parseFloat(value.replace('-', '')) >= 2;

type Row = { kind: 'trade'; trade: TradeDetail; index: number } | { kind: 'run'; id: string; trades: { trade: TradeDetail; index: number }[] };

function RunSummary({ run, zen, onOpen }: { run: Extract<Row, { kind: 'run' }>; zen: boolean; onOpen: () => void }) {
  const first = run.trades[0]?.trade;
  const last = run.trades.at(-1)?.trade;
  const net = addDecimals(run.trades.map(({ trade }) => trade.net_pnl));
  // Canonical rule: the close outcome wins over the sign; 推保 counts as neither a win nor a loss.
  const { wins, losses, breakeven } = tallyCloseOutcomes(run.trades.map(({ trade }) => ({ outcome: trade.close_outcome, sign: decimalSign(trade.net_pnl) })));
  const rs = run.trades.map(({ trade }) => trade.realized_r);
  const r = rs.every((value) => value != null) ? addDecimals(rs) : null;
  return <li className="jr-tl-run">
    <button type="button" className="jr-tl-run-btn" aria-expanded={false} onClick={onOpen}>
      <span className="jr-tl-run-time">{etClock(first?.opened_at)}–{etClock(last?.closed_at ?? last?.opened_at)}</span>
      <span>{run.trades.length} 笔常规单 · 第 {(run.trades[0]?.index ?? 0) + 1}–{(run.trades.at(-1)?.index ?? 0) + 1} 笔</span>
      <span>合计 <b className={toneClass(net)}>{money(net, zen, true)}</b>{r && <> · <b className={toneClass(r)}>{rText(r)}</b></>}</span>
      <span>{wins}胜{losses}负{breakeven > 0 ? ` · ${breakeven}平保` : ''}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  </li>;
}

/**
 * Per-trade timeline of the day: filter chips, a gold rail on key trades, folded runs of routine trades
 * on busy days, and an expanded panel ordered metrics → tags → scale-in → 心得|总结 → screenshots → fills.
 */
export function TradeTimeline({ trades, zen, redLines, focusId, onOpenTrade, onOpenAttachment, drafts, onSaveReview, onDismissDraft, onZoom, bestTradeId = null }: TimelineProps) {
  const { navigate } = useAppShell();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Filter>('all');
  const [openRuns, setOpenRuns] = useState<Set<string>>(new Set());
  const maxQty = redLines.find((line) => line.key === 'max_position_qty')?.threshold ?? null;
  const ordered = useMemo(() => [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at)), [trades]);
  const violated = useMemo(() => new Set(redLines.flatMap((line) => line.trade_i_ds)), [redLines]);
  const running = useMemo(() => {
    const map = new Map<string, string>();
    let total = '0';
    for (const trade of ordered) { total = addDecimals([total, trade.net_pnl]); map.set(trade.id, total); }
    return map;
  }, [ordered]);

  const matches = (trade: TradeDetail, which: Filter) => {
    switch (which) {
      case 'key': return trade.is_key_trade;
      case 'violated': return violated.has(trade.id);
      case 'unrated': return trade.grade === 'NONE';
      case 'ai': return drafts.has(trade.id);
      default: return true;
    }
  };
  const counts = Object.fromEntries(FILTERS.map(({ id }) => [id, ordered.filter((trade) => matches(trade, id)).length])) as Record<Filter, number>;

  useEffect(() => {
    if (!focusId) return;
    setFilter('all');
    setExpanded((current) => new Set(current).add(focusId));
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`jr-trade-${focusId}`)
      ?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })));
  }, [focusId]);

  const rows = useMemo(() => {
    const list: Row[] = [];
    // Routine = small, clean, unflagged: never the key / best trade, a red-line hit, a mistake, a big R or a pending AI draft.
    const routine = (trade: TradeDetail) => !trade.is_key_trade && trade.id !== bestTradeId && !violated.has(trade.id) && !drafts.has(trade.id)
      && trade.mistake_tags.length === 0 && !bigR(trade.realized_r) && trade.id !== focusId && !expanded.has(trade.id);
    const fold = filter === 'all' && ordered.length > FOLD_THRESHOLD;
    let buffer: { trade: TradeDetail; index: number }[] = [];
    const flush = () => {
      const id = buffer[0]?.trade.id ?? '';
      if (buffer.length >= 2 && !openRuns.has(id)) list.push({ kind: 'run', id, trades: buffer });
      else list.push(...buffer.map((entry) => ({ kind: 'trade' as const, ...entry })));
      buffer = [];
    };
    ordered.forEach((trade, index) => {
      if (!matches(trade, filter)) return;
      if (fold && routine(trade)) { buffer.push({ trade, index }); return; }
      flush();
      list.push({ kind: 'trade', trade, index });
    });
    flush();
    return list;
  }, [ordered, filter, violated, drafts, focusId, expanded, openRuns, bestTradeId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (ordered.length === 0) return <div className="jr-empty"><p>这一天在本表格页没有交易。</p></div>;
  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return <>
    <fieldset className="jr-tl-filters" aria-label="筛选交易">
      {FILTERS.map(({ id, label }) => <button key={id} type="button" aria-pressed={filter === id} disabled={id !== 'all' && counts[id] === 0}
        className={id === 'ai' && counts.ai > 0 ? 'is-ai' : undefined} onClick={() => setFilter(id)}>
        {label}<b>{counts[id]}</b>
      </button>)}
    </fieldset>
    {rows.length === 0 && <p className="jr-muted jr-empty-line">没有符合筛选的交易。</p>}
    <ol className="jr-timeline">
      {rows.map((row) => row.kind === 'run'
        ? <RunSummary key={`run-${row.id}`} run={row} zen={zen} onOpen={() => setOpenRuns((current) => new Set(current).add(row.id))} />
        : <TimelineItem key={row.trade.id} trade={row.trade} index={row.index} zen={zen} open={expanded.has(row.trade.id)} focused={focusId === row.trade.id}
          violated={violated.has(row.trade.id)} running={running.get(row.trade.id) ?? '0'} draft={drafts.get(row.trade.id)} maxQty={maxQty}
          onToggle={() => toggle(row.trade.id)} onOpenTrade={onOpenTrade} onOpenAttachment={onOpenAttachment} onSaveReview={onSaveReview}
          onDismissDraft={onDismissDraft} onZoom={onZoom}
          onEditEntry={() => navigate('entry', { workbookId: row.trade.workbook_id, params: { edit: row.trade.id } })} />)}
    </ol>
  </>;
}

interface ItemProps {
  trade: TradeDetail; index: number; zen: boolean; open: boolean; focused: boolean; violated: boolean; running: string;
  draft: TradeAIDraft | undefined; maxQty: string | null;
  onToggle: () => void; onOpenTrade: (id: string) => void; onOpenAttachment: (tradeId: string, index: number) => void;
  onSaveReview: (trade: TradeDetail, patch: TradeReviewPatch) => Promise<void>; onDismissDraft: (draft: TradeAIDraft) => void;
  onZoom: (src: string, title: string) => void; onEditEntry: () => void;
}

function TimelineItem({ trade, index, zen, open, focused, violated, running, draft, maxQty, onToggle, onOpenTrade, onOpenAttachment, onSaveReview, onDismissDraft, onZoom, onEditEntry }: ItemProps) {
  const story = positionStory(trade);
  const minutes = trade.executions.length === 0 && trade.closed_at === trade.opened_at ? null : minutesBetween(trade.opened_at, trade.closed_at);
  const panelId = `jr-trade-panel-${trade.id}`;
  return <li id={`jr-trade-${trade.id}`} className={`jr-tl-item${violated ? ' is-violated' : ''}${trade.is_key_trade ? ' is-key' : ''}${focused ? ' is-focused' : ''}`}>
    <button type="button" className="jr-tl-row" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
      <span className="jr-tl-time"><b>{etClock(trade.opened_at)}</b><small>第 {index + 1} 笔</small></span>
      <span className="jr-tl-main">
        <span className="jr-tl-line">
          <DirectionPill direction={trade.direction} />
          <b className="jr-tl-setup">{trade.setup_tags[0] ?? '未填 Setup'}</b>
          <span className="jr-tl-qty">{story.adds > 0 ? `${numText(story.firstQty, 4)} → ${numText(story.maxQty, 4)} 手` : `${numText(trade.total_qty, 4)} 手`}</span>
          <StylePill style={trade.trade_style} />
          <CloseOutcomePill value={trade.close_outcome} size="sm" hideUnset />
          {trade.attachments.length > 0 && <span className="jr-pic-count"><ImageIcon size={13} aria-hidden="true" />{trade.attachments.length}<span className="jr-sr-only"> 张截图</span></span>}
          {violated && <span className="jr-pill jr-pill-violation"><ShieldAlert size={12} aria-hidden="true" />触发红线</span>}
          {draft && <span className="jr-pill jr-pill-ai"><Sparkles size={11} aria-hidden="true" />AI 待审</span>}
        </span>
        <span className="jr-tl-sub">
          {[...trade.setup_tags.slice(1), trade.market_cycle].filter(Boolean).join(' · ') || '—'} · 持仓 {durationText(minutes)} · {trade.symbol}
          {trade.mistake_tags.length > 0 && <span className="jr-tl-mistakes"> · {trade.mistake_tags.join(' · ')}</span>}
        </span>
        {trade.is_key_trade && trade.key_trade_reasons.length > 0 && <span className="jr-key-reasons">
          <Star size={11} aria-hidden="true" />{trade.key_trade_reasons.map((reason) => <span key={reason}>{reason}</span>)}
        </span>}
      </span>
      <span className="jr-tl-money">
        <b className={toneClass(trade.net_pnl)}>{money(trade.net_pnl, zen, true)}</b>
        <small><span className={toneClass(trade.realized_r)}>{rText(trade.realized_r)}</span> · 当日累计 <span className={toneClass(running)}>{money(running, zen, true)}</span></small>
      </span>
      <span className="jr-tl-grade"><AdherencePill value={trade.plan_adherence} grade={trade.grade} /><GradeSeal grade={trade.grade} /></span>
      {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
    </button>
    {open && <div id={panelId} className="jr-tl-panel">
      {draft && <TradeAIDraftCard draft={draft} trade={trade} zen={zen} onDismiss={() => onDismissDraft(draft)}
        onAdopt={async (change) => { await onSaveReview(trade, change); onDismissDraft(draft); }} />}
      <TradeMetricsGrid trade={trade} zen={zen} withTags={false} />
      <div className="jr-tl-tags">
        {trade.setup_tags.map((tag) => <span key={tag} className="jr-tag">{tag}</span>)}
        {trade.mistake_tags.map((tag) => <span key={tag} className="jr-tag is-bad">{tag}</span>)}
        {trade.ref_aligned === 1 && <span className="jr-tag is-good"><Check size={11} aria-hidden="true" />与外部参考一致</span>}
        {trade.ref_aligned === -1 && <span className="jr-tag is-warn">与外部参考不一致</span>}
        {trade.setup_tags.length + trade.mistake_tags.length === 0 && trade.ref_aligned === 0 && <span className="jr-muted">还没有标签</span>}
      </div>
      <ScaleInWarning trade={trade} zen={zen} maxQtyThreshold={maxQty} />
      <TradeReviewNotes notesMd={trade.notes_md} lessonMd={trade.lesson_summary_md} zen={zen} onImage={(src, alt) => onZoom(src, alt)}
        onSave={(change) => onSaveReview(trade, change)} />
      {trade.attachments.length > 0 && <AttachmentStrip label={`第 ${index + 1} 笔交易截图`} onOpen={(position) => onOpenAttachment(trade.id, position)}
        items={attachmentItems(draftsOf(trade.attachments), (position) => `第 ${index + 1} 笔 · ${trade.symbol} · 第 ${position + 1} 张`, `${trade.id}:`)} />}
      <details className="jr-fills">
        <summary>成交明细 <span className="jr-muted">{trade.executions.length ? `${trade.executions.length} 条` : '快速录入'}</span></summary>
        <ExecutionsTable trade={trade} zen={zen} />
      </details>
      <div className="jr-foot-actions">
        <button type="button" className="jr-btn jr-btn-ghost" onClick={() => onOpenTrade(trade.id)}>打开单笔复盘抽屉</button>
        <span className="jr-spacer" />
        <button type="button" className="jr-link" onClick={onEditEntry}>去交易录入修改<ArrowRight size={13} aria-hidden="true" /></button>
      </div>
    </div>}
  </li>;
}
