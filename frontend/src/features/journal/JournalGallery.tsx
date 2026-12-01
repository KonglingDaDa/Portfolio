import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, ClipboardPaste, ImagePlus, Loader2, Maximize2, Minus, Plus, Trash2 } from 'lucide-react';
import { api, attachmentURL } from '../../contracts/api';
import type { Attachment, TradeAttachment, TradeAttachmentCategory, TradeAttachmentInput } from '../../contracts/types';
import { describeError } from './labels';
import { IMAGE_ACCEPT, isAllowedImage } from './paste';
import { CloseButton, Modal, Notice } from './ui';

/*
 * Journal image gallery: a read-only filmstrip, one zoomable keyboard lightbox shared by the whole
 * journal page, and the multi-image editor used by the trade drawer and the quick-entry dialog.
 * The trade's attachment list is the single source of truth; its first image is the cover the
 * backend mirrors into `screenshot_attachment_id`.
 */

export const CATEGORY_META: Record<TradeAttachmentCategory, string> = {
  HTF: 'HTF 大周期',
  '5M': '5M 结构',
  '1M': '1M 入场',
  ENTRY: 'ENTRY 信号',
  EXIT: 'EXIT 离场',
  REVIEW: 'REVIEW 批注',
  OTHER: 'OTHER 其他',
};
const CATEGORIES = Object.keys(CATEGORY_META) as TradeAttachmentCategory[];

export interface GalleryItem {
  key: string;
  src: string;
  title: string;
  badge?: string;
  caption?: string;
}

export interface GalleryState { items: GalleryItem[]; index: number }

export interface GalleryDraft { attachment_id: string; category: TradeAttachmentCategory; caption: string }

export const draftsOf = (attachments: readonly TradeAttachment[]): GalleryDraft[] =>
  attachments.map((entry) => ({ attachment_id: entry.attachment_id, category: entry.category, caption: entry.caption }));

export const inputsOf = (drafts: readonly GalleryDraft[]): TradeAttachmentInput[] =>
  drafts.map((entry, index) => ({ attachment_id: entry.attachment_id, category: entry.category, caption: entry.caption.trim(), sort_order: index }));

/** Appends new uploads, skipping images already in the gallery (the store deduplicates identical files). */
export function mergeDrafts(current: readonly GalleryDraft[], added: readonly GalleryDraft[]): GalleryDraft[] {
  const seen = new Set(current.map((entry) => entry.attachment_id));
  const fresh = added.filter((entry) => !seen.has(entry.attachment_id) && seen.add(entry.attachment_id));
  return fresh.length ? [...current, ...fresh] : [...current];
}

/** Gallery items for a list of attachments, titled by the caller. */
export function attachmentItems(attachments: readonly GalleryDraft[], title: (index: number) => string, keyPrefix = ''): GalleryItem[] {
  return attachments.map((entry, index) => {
    const caption = entry.caption.trim();
    return {
      key: `${keyPrefix}${entry.attachment_id}`,
      src: attachmentURL(entry.attachment_id),
      title: title(index),
      badge: entry.category,
      ...(caption ? { caption } : {}),
    };
  });
}

/* ---------------- read-only filmstrip ---------------- */

export function AttachmentStrip({ items, onOpen, label }: { items: GalleryItem[]; onOpen: (index: number) => void; label: string }) {
  if (items.length === 0) return null;
  return <ul className="jr-strip" aria-label={label}>
    {items.map((item, index) => <li key={item.key} className="jr-strip-item">
      <button type="button" className="jr-strip-thumb" onClick={() => onOpen(index)}
        aria-label={`放大查看第 ${index + 1} 张 ${item.badge ?? ''} ${item.caption ?? ''}`.replace(/\s+/g, ' ').trim()}>
        <img src={item.src} alt="" loading="lazy" decoding="async" />
        {item.badge && <span className="jr-strip-badge" aria-hidden="true">{item.badge}</span>}
      </button>
      {item.caption && <span className="jr-strip-caption">{item.caption}</span>}
    </li>)}
  </ul>;
}

/* ---------------- lightbox ---------------- */

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
interface View { scale: number; x: number; y: number }
const FIT: View = { scale: 1, x: 0, y: 0 };
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Keeps a zoomed image from being panned entirely out of the stage. */
function bounded(view: View, stage: HTMLElement | null): View {
  if (view.scale <= MIN_ZOOM) return FIT;
  const width = stage?.clientWidth ?? 0;
  const height = stage?.clientHeight ?? 0;
  const maxX = ((view.scale - 1) * width) / 2 + width * 0.25;
  const maxY = ((view.scale - 1) * height) / 2 + height * 0.25;
  return { scale: view.scale, x: clamp(view.x, -maxX, maxX), y: clamp(view.y, -maxY, maxY) };
}

/**
 * Full-screen keyboard lightbox: ←/→ page, 1–9 jump, wheel or +/− zoom (1×–4×) around the pointer,
 * drag to pan, 0 / F fit, Esc closes (native dialog). Bottom filmstrip jumps to any image.
 */
export function GalleryLightbox({ gallery, onIndex, onClose }: { gallery: GalleryState | null; onIndex: (index: number) => void; onClose: () => void }) {
  const titleId = useId();
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; from: View } | null>(null);
  const items = gallery?.items ?? [];
  const count = items.length;
  const index = gallery ? clamp(gallery.index, 0, Math.max(0, count - 1)) : 0;
  const item = items[index];
  const itemKey = item?.key ?? null;
  // Zoom belongs to one image: paging to another starts at "fit" without a reset effect.
  const [zoom, setZoom] = useState<{ key: string | null; view: View }>({ key: null, view: FIT });
  const view = zoom.key === itemKey ? zoom.view : FIT;
  const setView = useCallback((next: View | ((current: View) => View)) => {
    setZoom((state) => {
      const base = state.key === itemKey ? state.view : FIT;
      return { key: itemKey, view: typeof next === 'function' ? next(base) : next };
    });
  }, [itemKey]);
  const close = () => { setZoom({ key: null, view: FIT }); onClose(); };

  const go = useCallback((next: number) => {
    if (count === 0) return;
    onIndex(((next % count) + count) % count);
  }, [count, onIndex]);

  /** Zoom by `factor` keeping the stage point (px, py) — relative to the stage centre — fixed. */
  const zoomAt = useCallback((factor: number, px = 0, py = 0) => {
    setView((current) => {
      const scale = clamp(current.scale * factor, MIN_ZOOM, MAX_ZOOM);
      if (scale === current.scale) return current;
      const ratio = scale / current.scale;
      return bounded({ scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }, stage.current);
    });
  }, [setView]);

  useEffect(() => {
    if (!gallery) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key;
      if (key === 'ArrowLeft') go(index - 1);
      else if (key === 'ArrowRight') go(index + 1);
      else if (key === 'Home') go(0);
      else if (key === 'End') go(count - 1);
      else if (key === '+' || key === '=') zoomAt(1.25);
      else if (key === '-' || key === '_') zoomAt(0.8);
      else if (key === '0' || key === 'f' || key === 'F') setView(FIT);
      else if (/^[1-9]$/.test(key) && Number(key) <= count) go(Number(key) - 1);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [gallery, go, index, count, zoomAt, setView]);

  // React registers wheel listeners as passive; zooming must cancel the page scroll, so bind natively.
  useEffect(() => {
    const element = stage.current;
    if (!element || !gallery) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [gallery, zoomAt]);

  const onPointerDown = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (event.button !== 0 || view.scale <= MIN_ZOOM) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: view };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLImageElement>) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    setView(bounded({ ...start.from, x: start.from.x + event.clientX - start.x, y: start.from.y + event.clientY - start.y }, stage.current));
  };
  const endDrag = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  const onDoubleClick = (event: React.MouseEvent<HTMLImageElement>) => {
    if (view.scale > MIN_ZOOM) { setView(FIT); return; }
    const rect = stage.current?.getBoundingClientRect();
    if (!rect) return;
    zoomAt(2, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
  };

  const zoomed = view.scale > MIN_ZOOM;
  const style = { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } as CSSProperties;

  return <Modal open={gallery !== null && count > 0} onClose={close} labelledBy={titleId} className="jr-lightbox">
    {item && <div className="jr-lb">
      <header className="jr-lb-head">
        <div className="jr-lb-title">
          <h1 id={titleId}>{item.title}</h1>
          <p className="jr-lb-meta">
            <span className="jr-lb-count">{index + 1} / {count}</span>
            {item.badge && <span className="jr-lb-badge">{CATEGORY_META[item.badge as TradeAttachmentCategory] ?? item.badge}</span>}
            {item.caption && <span className="jr-lb-caption">{item.caption}</span>}
          </p>
        </div>
        <fieldset className="jr-lb-tools" aria-label="缩放">
          <button type="button" className="jr-icon-btn" aria-label="缩小" title="缩小（−）" disabled={!zoomed} onClick={() => zoomAt(0.8)}><Minus size={16} aria-hidden="true" /></button>
          <span className="jr-lb-zoom" aria-live="polite">{Math.round(view.scale * 100)}%</span>
          <button type="button" className="jr-icon-btn" aria-label="放大" title="放大（+）" disabled={view.scale >= MAX_ZOOM} onClick={() => zoomAt(1.25)}><Plus size={16} aria-hidden="true" /></button>
          <button type="button" className="jr-icon-btn" aria-label="适应窗口" title="适应窗口（0 / F）" disabled={!zoomed} onClick={() => setView(FIT)}><Maximize2 size={15} aria-hidden="true" /></button>
          <CloseButton onClick={close} label="关闭灯箱" />
        </fieldset>
      </header>
      <div ref={stage} className={`jr-lb-stage${zoomed ? ' is-zoomed' : ''}`}>
        <img key={item.key} src={item.src} alt={item.caption ? `${item.title}：${item.caption}` : item.title} draggable={false} decoding="async" style={style}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} onDoubleClick={onDoubleClick} />
        {count > 1 && <>
          <button type="button" className="jr-lb-nav is-prev" aria-label="上一张" title="上一张（←）" onClick={() => go(index - 1)}><ChevronLeft size={22} aria-hidden="true" /></button>
          <button type="button" className="jr-lb-nav is-next" aria-label="下一张" title="下一张（→）" onClick={() => go(index + 1)}><ChevronRight size={22} aria-hidden="true" /></button>
        </>}
      </div>
      <footer className="jr-lb-foot">
        {count > 1 && <ol className="jr-lb-film" aria-label="全部图片">
          {items.map((entry, position) => <li key={entry.key}>
            <button type="button" className="jr-lb-thumb" aria-current={position === index ? 'true' : undefined} onClick={() => go(position)}
              aria-label={`第 ${position + 1} 张：${entry.title}${entry.badge ? ` ${entry.badge}` : ''}`}>
              <img src={entry.src} alt="" loading="lazy" decoding="async" />
              {entry.badge && <span className="jr-strip-badge" aria-hidden="true">{entry.badge}</span>}
            </button>
          </li>)}
        </ol>}
        <p className="jr-lb-keys" aria-hidden="true"><kbd>←</kbd><kbd>→</kbd> 翻页 · <kbd>1</kbd>–<kbd>9</kbd> 直达 · 滚轮 / <kbd>+</kbd><kbd>−</kbd> 缩放 · 拖拽平移 · 双击 / <kbd>0</kbd> 复位 · <kbd>Esc</kbd> 关闭</p>
      </footer>
    </div>}
  </Modal>;
}

/* ---------------- multi-image editor ---------------- */

async function uploadAll(files: readonly File[], limit: number) {
  const results: (Attachment | unknown)[] = Array.from({ length: files.length });
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const position = next;
      next += 1;
      const file = files[position];
      if (!file) continue;
      try { results[position] = await api.uploadAttachment(file); } catch (error) { results[position] = error; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, files.length) }, worker));
  return results;
}

const isAttachment = (value: unknown): value is Attachment =>
  typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string' && 'sha256' in value;

export interface GalleryUploads {
  addFiles: (files: readonly File[]) => void;
  pending: number;
  error: string | null;
  clearError: () => void;
}

/**
 * Uploads images (three at a time) and appends them in selection order. Pasting, dropping or picking
 * files always appends; nothing is overwritten.
 */
export function useGalleryUploads(append: (items: GalleryDraft[]) => void, category: TradeAttachmentCategory): GalleryUploads {
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const appendRef = useRef(append);
  useLayoutEffect(() => { appendRef.current = append; });
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const addFiles = useCallback((files: readonly File[]) => {
    const images = files.filter(isAllowedImage);
    const skipped = files.length - images.length;
    setError(skipped > 0 ? `已跳过 ${skipped} 个文件：只支持 PNG / JPEG / WebP 图片。` : null);
    if (images.length === 0) return;
    setPending((value) => value + images.length);
    void uploadAll(images, 3).then((results) => {
      if (!alive.current) return;
      setPending((value) => value - images.length);
      const uploaded = results.filter(isAttachment);
      if (uploaded.length) appendRef.current(uploaded.map((entry) => ({ attachment_id: entry.id, category, caption: '' })));
      const failed = results.find((entry) => !isAttachment(entry));
      if (failed !== undefined) setError(describeError(failed, `上传 ${results.length - uploaded.length} 张截图`));
    });
  }, [category]);

  return { addFiles, pending, error, clearError: useCallback(() => setError(null), []) };
}

interface EditorProps {
  label: string;
  items: GalleryDraft[];
  onItemsChange: (next: GalleryDraft[]) => void;
  uploads: GalleryUploads;
  onOpen: (index: number) => void;
}

/** Append / reorder / categorise / caption / delete; the first image is the cover. */
export function AttachmentGalleryEditor({ label, items, onItemsChange, uploads, onOpen }: EditorProps) {
  const headingId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState(false);

  const update = (index: number, patch: Partial<GalleryDraft>) => onItemsChange(items.map((entry, i) => i === index ? { ...entry, ...patch } : entry));
  const move = (index: number, delta: number, control: 'prev' | 'next') => {
    const target = index + delta;
    const moving = items[index];
    if (!moving || target < 0 || target >= items.length) return;
    const next = [...items];
    next.splice(index, 1);
    next.splice(target, 0, moving);
    onItemsChange(next);
    // The list item is re-inserted, which drops focus; keep it on the same control of the moved image
    // (or on the opposite arrow once the image reaches the end and that control is disabled).
    const opposite = control === 'prev' ? 'next' : 'prev';
    const atEdge = control === 'prev' ? target === 0 : target === next.length - 1;
    const focusControl = atEdge ? opposite : control;
    requestAnimationFrame(() => {
      const selector = `[data-attachment="${CSS.escape(moving.attachment_id)}"] [data-move="${focusControl}"]`;
      list.current?.querySelector<HTMLButtonElement>(selector)?.focus();
    });
  };
  const remove = (index: number) => {
    onItemsChange(items.filter((_, i) => i !== index));
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('.jr-gallery-add')?.focus());
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(false);
    uploads.addFiles(Array.from(event.dataTransfer.files));
  };

  return <section className={`jr-gallery-editor${dragging ? ' is-dragging' : ''}`} aria-labelledby={headingId}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={onDrop}>
    <div className="jr-editor-bar">
      <h2 id={headingId} className="jr-field-label">{label} · {items.length} 张</h2>
      <span className="jr-muted jr-inline"><ClipboardPaste size={14} aria-hidden="true" />Ctrl+V / ⌘V 追加 · 拖入图片 · 第 1 张为主图</span>
    </div>
    {uploads.pending > 0 && <p className="jr-muted jr-inline" aria-live="polite"><Loader2 className="jr-spin" size={15} aria-hidden="true" />正在上传 {uploads.pending} 张…</p>}
    {uploads.error && <Notice tone="error" onDismiss={uploads.clearError}>{uploads.error}</Notice>}
    {items.length === 0
      ? <button type="button" className="jr-dropzone" onClick={() => input.current?.click()} disabled={uploads.pending > 0}>
        <ImagePlus size={18} aria-hidden="true" />点击选择图片（可多选），或 Ctrl+V 粘贴 / 拖入截图
      </button>
      : <ol ref={list} className="jr-gallery-grid">
        {items.map((entry, index) => <li key={entry.attachment_id} className="jr-gallery-card" data-attachment={entry.attachment_id}>
          <button type="button" className="jr-gallery-thumb" onClick={() => onOpen(index)} aria-label={`放大查看第 ${index + 1} 张`}>
            <img src={attachmentURL(entry.attachment_id)} alt="" loading="lazy" decoding="async" />
            <span className="jr-strip-badge" aria-hidden="true">{index === 0 ? `主图 · ${entry.category}` : entry.category}</span>
          </button>
          <div className="jr-gallery-meta">
            <select aria-label={`第 ${index + 1} 张分类`} value={entry.category} onChange={(event) => update(index, { category: event.target.value as TradeAttachmentCategory })}>
              {CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_META[category]}</option>)}
            </select>
            <input aria-label={`第 ${index + 1} 张图注`} placeholder="图注，如 Bar 14 H2 回踩 EMA20" value={entry.caption}
              onChange={(event) => update(index, { caption: event.target.value })} />
            <div className="jr-gallery-actions">
              <button type="button" className="jr-icon-btn" data-move="prev" aria-label={`第 ${index + 1} 张前移`} title="前移" disabled={index === 0} onClick={() => move(index, -1, 'prev')}><ArrowLeft size={15} aria-hidden="true" /></button>
              <button type="button" className="jr-icon-btn" data-move="next" aria-label={`第 ${index + 1} 张后移`} title="后移" disabled={index === items.length - 1} onClick={() => move(index, 1, 'next')}><ArrowRight size={15} aria-hidden="true" /></button>
              <span className="jr-spacer" />
              <button type="button" className="jr-icon-btn jr-icon-danger" aria-label={`删除第 ${index + 1} 张`} title="删除" onClick={() => remove(index)}><Trash2 size={15} aria-hidden="true" /></button>
            </div>
          </div>
        </li>)}
        <li className="jr-gallery-card is-add">
          <button type="button" className="jr-gallery-add" onClick={() => input.current?.click()} disabled={uploads.pending > 0}>
            {uploads.pending > 0 ? <Loader2 className="jr-spin" size={18} aria-hidden="true" /> : <ImagePlus size={18} aria-hidden="true" />}追加图片
          </button>
        </li>
      </ol>}
    <input ref={input} type="file" accept={IMAGE_ACCEPT} multiple hidden
      onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; uploads.addFiles(files); }} />
  </section>;
}
