import { useEffect, useId, useRef, useState } from 'react';
import { BookOpenText, ChevronDown, ChevronUp, ExternalLink, ImageIcon, ImagePlus, Languages, Loader2, Maximize2, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { AsciiStandby } from '../../components/ascii/AsciiStandby';
import { api, attachmentURL } from '../../contracts/api';
import type { RedLineResult, ReferenceReview, TradeDetail } from '../../contracts/types';
import { addDecimals, durationText, etClock, minutesBetween, money, numText, rText, toneClass } from './format';
import { AttachmentStrip, attachmentItems, draftsOf } from './JournalGallery';
import { describeError } from './labels';
import { Markdown } from './Markdown';
import { IMAGE_ACCEPT, pastedImage, useAttachmentUpload } from './paste';
import { ExecutionsTable, ScaleInWarning, TradeMetricsGrid } from './TradeMetrics';
import { positionStory } from './tradeMath';
import { AdherencePill, CloseButton, DirectionPill, GradeSeal, Modal, Notice, StylePill } from './ui';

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

function paragraphs(text: string) { return text.split(/\n\s*\n/).map((entry) => entry.trim()).filter(Boolean); }

/** Reference review reader: 60% chart, 40% bilingual reading pane with AI translation. */
function BilingualReader({ open, onClose, reference, onChange, day, onZoomChart }: {
  open: boolean; onClose: () => void; reference: ReferenceReview; onChange: (next: ReferenceReview) => void; day: string; onZoomChart: () => void;
}) {
  const titleId = useId();
  const [lang, setLang] = useState<Lang>('both');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasText = Boolean(reference.ref_english_text.trim() || reference.ref_chinese_translation.trim());

  useEffect(() => { if (open) { setEditing(!hasText); setError(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function translate() {
    if (!reference.ref_english_text.trim()) { setError('请先粘贴英文原文。'); return; }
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

  const en = paragraphs(reference.ref_english_text);
  const zh = paragraphs(reference.ref_chinese_translation);
  const rows = Math.max(en.length, zh.length);

  return <Modal open={open} onClose={onClose} labelledBy={titleId} className="jr-reader">
    <div className="jr-reader-body">
      <header className="jr-modal-head">
        <div><h1 id={titleId}>{reference.ref_source_title || '外部参考复盘（BTC / 盘后标注）'}</h1><p className="jr-modal-sub">{day} · 外部参考复盘</p></div>
        <div className="jr-inline">
          {reference.ref_source_url && /^https?:\/\//i.test(reference.ref_source_url) && <a className="jr-chip-btn" href={reference.ref_source_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" />官网原文</a>}
          <CloseButton onClick={onClose} />
        </div>
      </header>
      <div className="jr-reader-split">
        <div className="jr-reader-chart">
          <ChartSlot label="参考复盘图" attachmentId={reference.ref_chart_attachment_id} onChange={(id) => onChange({ ...reference, ref_chart_attachment_id: id })}
            onZoom={onZoomChart} />
        </div>
        <div className="jr-reader-text">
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
          {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}
          {editing
            ? <div className="jr-reader-edit">
              <label className="jr-field"><span className="jr-field-label">标题</span><input value={reference.ref_source_title} onChange={(event) => onChange({ ...reference, ref_source_title: event.target.value })} placeholder="Brooks Trading Course · Emini 11-25" /></label>
              <label className="jr-field"><span className="jr-field-label">原文链接</span><input type="url" value={reference.ref_source_url} onChange={(event) => onChange({ ...reference, ref_source_url: event.target.value })} placeholder="https://" /></label>
              <label className="jr-field"><span className="jr-field-label">英文原文（粘贴）</span><textarea className="jr-textarea" rows={8} value={reference.ref_english_text} onChange={(event) => onChange({ ...reference, ref_english_text: event.target.value })} /></label>
              <label className="jr-field"><span className="jr-field-label">中文译文（可手改）</span><textarea className="jr-textarea" rows={8} value={reference.ref_chinese_translation} onChange={(event) => onChange({ ...reference, ref_chinese_translation: event.target.value })} /></label>
            </div>
            : <div className={`jr-reader-read is-${lang}`}>
              {rows === 0 && <p className="jr-muted">还没有解说文本。点「编辑原文」粘贴英文，再用 AI 翻译。</p>}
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
  const hasExternal = Boolean(reference.ref_chart_attachment_id || reference.ref_english_text.trim() || reference.ref_chinese_translation.trim());
  return <div className="jr-charts">
    <figure className="jr-chart-card">
      <figcaption><strong>My Review</strong><span className="jr-muted">我的复盘主图</span></figcaption>
      <ChartSlot label="My Review 复盘主图" attachmentId={reference.my_chart_attachment_id}
        onChange={(id) => onChange({ ...reference, my_chart_attachment_id: id })}
        onZoom={() => onZoomChart('my')} />
    </figure>
    {hasExternal
      ? <figure className="jr-chart-card">
        <figcaption><strong>External Review</strong><span className="jr-muted">{reference.ref_source_title || 'BTC 参考复盘'}</span>
          <button type="button" className="jr-chip-btn" onClick={() => setReaderOpen(true)}><BookOpenText size={14} aria-hidden="true" />双语对照阅读</button>
        </figcaption>
        {reference.ref_chart_attachment_id
          ? <button type="button" className="jr-chart-img" onClick={() => setReaderOpen(true)} aria-label="打开外部参考复盘双语阅读">
            <img src={attachmentURL(reference.ref_chart_attachment_id)} alt="外部参考复盘图" loading="lazy" decoding="async" />
            <span className="jr-zoom-hint"><BookOpenText size={14} aria-hidden="true" />图文对照</span>
          </button>
          : <button type="button" className="jr-dropzone jr-dropzone-ascii" onClick={() => setReaderOpen(true)}>
            <AsciiStandby decorative seed={11} caption="ASCII · BTC REVIEW CHART MISSING" />
            <span className="jr-dropzone-text"><BookOpenText size={16} aria-hidden="true" />已有解说文本，点此补参考图或阅读</span>
          </button>}
        {reference.ref_chinese_translation && <p className="jr-ref-excerpt">{paragraphs(reference.ref_chinese_translation)[0]}</p>}
      </figure>
      : <figure className="jr-chart-card">
        <figcaption><strong>External Review</strong><span className="jr-muted">BTC 参考复盘 · 本日未添加</span></figcaption>
        <button type="button" className="jr-dropzone jr-dropzone-ascii" onClick={() => setReaderOpen(true)}>
          <AsciiStandby decorative seed={11} caption="ASCII · BTC REVIEW FEED STANDBY" />
          <span className="jr-dropzone-text"><Plus size={15} aria-hidden="true" />添加外部参考复盘（BTC 标注图 / 英文解说 → AI 双语对照）</span>
        </button>
      </figure>}
    <BilingualReader open={readerOpen} onClose={() => setReaderOpen(false)} reference={reference} onChange={onChange} day={day} onZoomChart={() => onZoomChart('ref')} />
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
}

/** Per-trade timeline of the day with running cumulative P&L and an expandable 4-column grid. */
export function TradeTimeline({ trades, zen, redLines, focusId, onOpenTrade, onOpenAttachment }: TimelineProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const maxQty = redLines.find((line) => line.key === 'max_position_qty')?.threshold ?? null;
  const ordered = [...trades].sort((a, b) => a.opened_at.localeCompare(b.opened_at));
  const violated = new Set(redLines.flatMap((line) => line.trade_i_ds));

  useEffect(() => {
    if (!focusId) return;
    setExpanded((current) => new Set(current).add(focusId));
    requestAnimationFrame(() => document.getElementById(`jr-trade-${focusId}`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  }, [focusId]);

  if (ordered.length === 0) return <div className="jr-empty"><p>这一天在本表格页没有交易。</p></div>;
  let running = '0';
  return <ol className="jr-timeline">
    {ordered.map((trade, index) => {
      running = addDecimals([running, trade.net_pnl]);
      const story = positionStory(trade);
      const open = expanded.has(trade.id);
      const minutes = trade.executions.length === 0 && trade.closed_at === trade.opened_at ? null : minutesBetween(trade.opened_at, trade.closed_at);
      const panelId = `jr-trade-panel-${trade.id}`;
      return <li key={trade.id} id={`jr-trade-${trade.id}`} className={`jr-tl-item${violated.has(trade.id) ? ' is-violated' : ''}${focusId === trade.id ? ' is-focused' : ''}`}>
        <button type="button" className="jr-tl-row" aria-expanded={open} aria-controls={panelId} onClick={() => setExpanded((current) => {
          const next = new Set(current);
          if (next.has(trade.id)) next.delete(trade.id); else next.add(trade.id);
          return next;
        })}>
          <span className="jr-tl-time"><b>{etClock(trade.opened_at)}</b><small>第 {index + 1} 笔</small></span>
          <span className="jr-tl-main">
            <span className="jr-tl-line">
              <DirectionPill direction={trade.direction} />
              <b className="jr-tl-setup">{trade.setup_tags[0] ?? '未填 Setup'}</b>
              <span className="jr-tl-qty">{story.adds > 0 ? `${numText(story.firstQty, 4)} → ${numText(story.maxQty, 4)} 手` : `${numText(trade.total_qty, 4)} 手`}</span>
              <StylePill style={trade.trade_style} />
              {trade.attachments.length > 0 && <span className="jr-pic-count"><ImageIcon size={13} aria-hidden="true" />{trade.attachments.length}<span className="jr-sr-only"> 张截图</span></span>}
              {violated.has(trade.id) && <span className="jr-pill jr-pill-violation"><ShieldAlert size={12} aria-hidden="true" />触发红线</span>}
            </span>
            <span className="jr-tl-sub">
              {[...trade.setup_tags.slice(1), trade.market_cycle].filter(Boolean).join(' · ') || '—'} · 持仓 {durationText(minutes)} · {trade.symbol}
              {trade.mistake_tags.length > 0 && <span className="jr-tl-mistakes"> · {trade.mistake_tags.join(' · ')}</span>}
            </span>
          </span>
          <span className="jr-tl-money">
            <b className={toneClass(trade.net_pnl)}>{money(trade.net_pnl, zen, true)}</b>
            <small><span className={toneClass(trade.realized_r)}>{rText(trade.realized_r)}</span> · 当日累计 <span className={toneClass(running)}>{money(running, zen, true)}</span></small>
          </span>
          <span className="jr-tl-grade"><AdherencePill value={trade.plan_adherence} grade={trade.grade} /><GradeSeal grade={trade.grade} /></span>
          {open ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
        {open && <div id={panelId} className="jr-tl-panel">
          <TradeMetricsGrid trade={trade} zen={zen} />
          <AttachmentStrip label={`第 ${index + 1} 笔交易截图`} onOpen={(position) => onOpenAttachment(trade.id, position)}
            items={attachmentItems(draftsOf(trade.attachments), (position) => `第 ${index + 1} 笔 · ${trade.symbol} · 第 ${position + 1} 张`, `${trade.id}:`)} />
          <ScaleInWarning trade={trade} zen={zen} maxQtyThreshold={maxQty} />
          <ExecutionsTable trade={trade} zen={zen} />
          {trade.notes_md.trim() && <div className="jr-tl-notes"><Markdown source={trade.notes_md} /></div>}
          <div className="jr-foot-actions">
            <span className="jr-spacer" />
            <button type="button" className="jr-btn" onClick={() => onOpenTrade(trade.id)}>打开单笔复盘抽屉（编辑笔记 / 截图 / 评级）</button>
          </div>
        </div>}
      </li>;
    })}
  </ol>;
}
