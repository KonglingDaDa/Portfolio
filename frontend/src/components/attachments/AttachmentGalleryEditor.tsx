import { useEffect, useId, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, ImagePlus, Loader2, Maximize2, RotateCcw, Star, Trash2 } from 'lucide-react';
import { AsciiStandby } from '../ascii/AsciiStandby';
import type { TradeAttachmentCategory } from '../../contracts/types';
import { AttachmentLightbox } from './AttachmentLightbox';
import type { LightboxItem } from './AttachmentLightbox';
import { ACCEPT_ATTR, attachmentCategories, categoryHint, formatBytes, imagesFromClipboard, rejectedMessage } from './gallery';
import type { AttachmentGallery, GalleryItem } from './gallery';
import './attachments.css';

const DRAG_TYPE = 'application/x-portfolio-attachment';

export const toLightboxItems = (items: readonly GalleryItem[]): LightboxItem[] =>
  items.map((item, i) => ({ src: item.src, alt: item.caption || `${item.category} 截图 ${i + 1}`, category: item.category, caption: item.caption }));

function statusText(item: GalleryItem) {
  switch (item.status) {
    case 'queued': return '排队中';
    case 'uploading': return '上传中';
    case 'error': return '上传失败';
    default: return '';
  }
}

/** Roving-focus target for Home / End / ← / → on the filmstrip. */
function roveIndex(key: string, index: number, last: number) {
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  return index + (key === 'ArrowLeft' ? -1 : 1);
}

function dropClass(drop: { key: string; after: boolean } | null, key: string) {
  if (drop?.key !== key) return '';
  return drop.after ? 'is-drop-after' : 'is-drop-before';
}

/**
 * Unlimited screenshot workbench: multi-select, multi-file drop and repeated Ctrl/Cmd+V all append to the
 * end. Focus preview + filmstrip (drag or Alt+←/→ to reorder; the first image is the cover), seven stage
 * categories and a caption per image, and a full-screen keyboard lightbox.
 */
export function AttachmentGalleryEditor({ gallery, label = '复盘截图', capturePagePaste = false, compact = false }: {
  gallery: AttachmentGallery; label?: string;
  /** Also accept pastes while nothing editable has focus (the entry page). */
  capturePagePaste?: boolean; compact?: boolean;
}) {
  const { items, addFiles, remove, retry, moveTo, update, pending, failed, notice, clearNotice } = gallery;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLOListElement>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [over, setOver] = useState(false);
  const [drop, setDrop] = useState<{ key: string; after: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const dragKey = useRef<string | null>(null);
  const zone = useRef<HTMLDivElement>(null);
  const addRef = useRef(addFiles);
  addRef.current = addFiles;

  const selectedIndex = Math.max(0, items.findIndex((item) => item.key === selectedKey));
  const selected = items[selectedIndex];
  const prevCount = useRef(items.length);

  // Select the first new image after an append so its category and caption are one click away.
  useEffect(() => {
    if (items.length > prevCount.current) setSelectedKey(items[prevCount.current]?.key ?? null);
    prevCount.current = items.length;
  }, [items]);

  useEffect(() => {
    if (!capturePagePaste) return;
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return;
      const { files, rejected } = imagesFromClipboard(event);
      if (files.length === 0 && rejected === 0) return;
      event.preventDefault();
      addRef.current(files);
      setMessage(rejected ? rejectedMessage(rejected) : null);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [capturePagePaste]);

  function addPicked(list: FileList | null) {
    if (!list) return;
    const { rejected } = addFiles(Array.from(list));
    setMessage(rejected ? rejectedMessage(rejected) : null);
  }
  const pickRef = useRef(addPicked);
  pickRef.current = addPicked;

  // File drops anywhere on the gallery append images; internal thumbnail drags are handled per item.
  useEffect(() => {
    const element = zone.current;
    if (!element) return;
    const isFileDrag = (event: globalThis.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setOver(true);
    };
    const onLeave = () => setOver(false);
    const onDrop = (event: globalThis.DragEvent) => {
      setOver(false);
      if (!isFileDrag(event)) return;
      event.preventDefault();
      pickRef.current(event.dataTransfer?.files ?? null);
    };
    element.addEventListener('dragover', onOver);
    element.addEventListener('dragleave', onLeave);
    element.addEventListener('drop', onDrop);
    return () => {
      element.removeEventListener('dragover', onOver);
      element.removeEventListener('dragleave', onLeave);
      element.removeEventListener('drop', onDrop);
    };
  }, []);

  function move(key: string, target: number) {
    const from = items.findIndex((item) => item.key === key);
    const to = Math.max(0, Math.min(items.length - 1, target));
    if (from < 0 || from === to) return;
    moveTo(key, to);
    setSelectedKey(key);
    setAnnounce('');
    window.setTimeout(() => setAnnounce(`已移至第 ${to + 1} 张${to === 0 ? '（主图）' : ''}，共 ${items.length} 张`), 120);
    requestAnimationFrame(() => strip.current?.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }));
  }

  function onThumbKey(event: KeyboardEvent<HTMLButtonElement>, item: GalleryItem, index: number) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { move(item.key, index + (event.key === 'ArrowLeft' ? -1 : 1)); return; }
    const next = roveIndex(event.key, index, items.length - 1);
    const target = items[Math.max(0, Math.min(items.length - 1, next))];
    if (!target) return;
    setSelectedKey(target.key);
    strip.current?.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(target.key)}"]`)?.focus();
  }

  function onThumbDragOver(event: DragEvent<HTMLLIElement>, item: GalleryItem) {
    if (!dragKey.current) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientX > rect.left + rect.width / 2;
    if (drop?.key !== item.key || drop.after !== after) setDrop({ key: item.key, after });
  }
  function onThumbDrop(event: DragEvent<HTMLLIElement>, index: number) {
    const key = dragKey.current;
    if (!key) return;
    event.preventDefault();
    event.stopPropagation();
    const from = items.findIndex((item) => item.key === key);
    let target = index + (drop?.after ? 1 : 0);
    if (from < target) target -= 1;
    move(key, target);
    dragKey.current = null;
    setDrop(null);
  }

  const lightboxItems = toLightboxItems(items);
  const hintId = `${id}-hint`;

  return (
    <div className={`att-editor${compact ? ' is-compact' : ''}`}>
      <div className="att-editor-head">
        <span className="att-editor-title" id={`${id}-title`}>{label} <b>{items.length}</b> 张</span>
        <small id={hintId} className="att-editor-hint">Ctrl/⌘+V 连续粘贴追加 · 拖入多张 · PNG / JPEG / WebP · 首张为主图</small>
        <button type="button" className="att-add-btn" onClick={() => input.current?.click()}><ImagePlus size={14} aria-hidden="true" />追加图片</button>
        <input ref={input} type="file" accept={ACCEPT_ATTR} multiple hidden onChange={(e) => { addPicked(e.target.files); e.target.value = ''; }} />
      </div>

      <div ref={zone} className={`att-zone${over ? ' is-over' : ''}`}>
        {items.length === 0 ? <button type="button" className="att-empty" onClick={() => input.current?.click()} aria-describedby={hintId}>
          <AsciiStandby decorative seed={7} slots={13} height={9} caption="ASCII · 5M PA FEED · AWAITING CHART" />
          <ImagePlus size={20} aria-hidden="true" /><b>粘贴或拖入 K 线截图（可多张）</b><small>HTF 大周期 · 5M 结构 · 1M 入场 · 离场 · 盘后批注</small>
        </button> : <>
          {selected && <figure className="att-stage">
            <button type="button" className="att-stage-btn" onClick={() => setLightbox(selectedIndex)} aria-label={`全屏查看第 ${selectedIndex + 1} 张`}>
              <img src={selected.src} alt={selected.caption || `${selected.category} 截图`} decoding="async" />
              <span className="att-stage-zoom" aria-hidden="true"><Maximize2 size={14} />全屏</span>
            </button>
            <figcaption>
              <span className="att-stage-count">{selectedIndex + 1} / {items.length}</span>
              {selectedIndex === 0 && <span className="att-cover"><Star size={11} aria-hidden="true" />主图</span>}
              <span className="att-cat">{selected.category}<small>{categoryHint(selected.category)}</small></span>
              <span className="att-stage-name" title={selected.name}>{selected.name}</span>
              <span className="att-quiet">{formatBytes(selected.sizeBytes)}</span>
            </figcaption>
          </figure>}

          <ol ref={strip} className="att-strip" aria-label="截图胶片，Alt + ← / → 调整顺序">
            {items.map((item, index) => <li key={item.key}
              className={`${dropClass(drop, item.key)}${dragKey.current === item.key ? ' is-dragging' : ''}`}
              onDragOver={(e) => onThumbDragOver(e, item)} onDrop={(e) => onThumbDrop(e, index)}>
              <button type="button" className={`att-thumb is-${item.status}`} data-key={item.key} draggable
                aria-pressed={item.key === selected?.key} tabIndex={item.key === selected?.key ? 0 : -1}
                aria-label={`第 ${index + 1} 张 ${item.category}${index === 0 ? ' 主图' : ''}${item.caption ? `：${item.caption}` : ''}${statusText(item) ? `，${statusText(item)}` : ''}`}
                onClick={() => setSelectedKey(item.key)} onDoubleClick={() => setLightbox(index)} onKeyDown={(e) => onThumbKey(e, item, index)}
                onDragStart={(e) => { dragKey.current = item.key; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData(DRAG_TYPE, item.key); }}
                onDragEnd={() => { dragKey.current = null; setDrop(null); }}>
                <img src={item.src} alt="" decoding="async" draggable={false} />
                <span className="att-thumb-idx" aria-hidden="true">{index + 1}</span>
                <span className="att-thumb-cat" aria-hidden="true">{item.category}</span>
                {index === 0 && <span className="att-thumb-cover" aria-hidden="true"><Star size={10} /></span>}
                {(item.status === 'queued' || item.status === 'uploading') && <span className="att-thumb-state" aria-hidden="true"><Loader2 size={16} className="att-spin" /></span>}
                {item.status === 'error' && <span className="att-thumb-state is-error" aria-hidden="true"><AlertTriangle size={16} /></span>}
              </button>
            </li>)}
            <li className="att-strip-add">
              <button type="button" className="att-thumb-add" onClick={() => input.current?.click()} aria-label="追加更多截图"><ImagePlus size={18} aria-hidden="true" /></button>
            </li>
          </ol>

          {selected && <fieldset className="att-meta" aria-label={`第 ${selectedIndex + 1} 张截图属性`}>
            <fieldset className="att-cats" aria-label="截图阶段">
              {attachmentCategories.map((c) => <button key={c.value} type="button" className="att-cat-chip" aria-pressed={selected.category === c.value}
                title={c.hint} onClick={() => update(selected.key, { category: c.value as TradeAttachmentCategory })}>{c.label}<small>{c.hint}</small></button>)}
            </fieldset>
            <div className="att-meta-row">
              <input className="ix-input att-caption" value={selected.caption} maxLength={200} placeholder="图注，如：Bar 14 H2 突破回踩 EMA20"
                aria-label={`第 ${selectedIndex + 1} 张图注`} onChange={(e) => update(selected.key, { caption: e.target.value })} />
              <button type="button" className="att-icon-btn" disabled={selectedIndex === 0} onClick={() => move(selected.key, selectedIndex - 1)} aria-label="前移一位"><ArrowLeft size={15} aria-hidden="true" /></button>
              <button type="button" className="att-icon-btn" disabled={selectedIndex === items.length - 1} onClick={() => move(selected.key, selectedIndex + 1)} aria-label="后移一位"><ArrowRight size={15} aria-hidden="true" /></button>
              <button type="button" className="att-icon-btn" disabled={selectedIndex === 0} onClick={() => move(selected.key, 0)} aria-label="设为主图"><Star size={15} aria-hidden="true" /></button>
              {selected.status === 'error' && <button type="button" className="att-icon-btn" onClick={() => retry(selected.key)} aria-label="重试上传"><RotateCcw size={15} aria-hidden="true" /></button>}
              <button type="button" className="att-icon-btn is-danger" onClick={() => { remove(selected.key); setSelectedKey(items[selectedIndex + 1]?.key ?? items[selectedIndex - 1]?.key ?? null); }}
                aria-label={`移除第 ${selectedIndex + 1} 张`}><Trash2 size={15} aria-hidden="true" /></button>
            </div>
            {selected.status === 'error' && <p className="att-error" role="alert">{selected.error}</p>}
          </fieldset>}
        </>}
      </div>

      {(pending > 0 || failed > 0) && <p className={`att-progress${failed ? ' is-error' : ''}`} role="status">
        {pending > 0 && <><Loader2 size={13} className="att-spin" aria-hidden="true" />正在上传 {pending} 张（最多 3 张并发）</>}
        {failed > 0 && <><AlertTriangle size={13} aria-hidden="true" />{failed} 张上传失败，可重试或移除</>}
      </p>}
      {message && <p className="att-progress is-error" role="status">{message}</p>}
      {notice && <p className="att-progress" role="status">{notice}<button type="button" className="ix-link" onClick={clearNotice}>知道了</button></p>}
      <p className="ix-visually-hidden" role="status">{announce}</p>

      <AttachmentLightbox items={lightboxItems} index={lightbox} onIndexChange={setLightbox} onClose={() => setLightbox(null)} title={label} />
    </div>
  );
}
