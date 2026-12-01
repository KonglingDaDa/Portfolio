import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, X } from 'lucide-react';
import type { TradeAttachmentCategory } from '../../contracts/types';
import { categoryHint } from './gallery';
import './attachments.css';

export interface LightboxItem { src: string; alt: string; category?: TradeAttachmentCategory; caption?: string }

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

/**
 * Full-screen keyboard lightbox on a native modal <dialog>: ←/→ switch, 1–9 jump, wheel or +/− zoom
 * 1×–4× with drag-to-pan, 0 or F fit, Esc closes (browser-provided), click on the backdrop closes.
 */
export function AttachmentLightbox({ items, index, onIndexChange, onClose, title = '截图查看' }: {
  items: readonly LightboxItem[]; index: number | null; onIndexChange: (index: number) => void; onClose: () => void; title?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; px: number; py: number } | null>(null);
  const open = index !== null && items.length > 0;
  const current = open ? Math.min(Math.max(index, 0), items.length - 1) : 0;
  const item = open ? items[current] : undefined;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const handleClose = () => closeRef.current();
    dialog.addEventListener('close', handleClose);
    // Light-dismiss fallback where `closedby` is unsupported: press and release both outside the box.
    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    };
    const down = (event: PointerEvent) => { pressedOutside = outside(event); };
    const up = (event: PointerEvent) => { if (pressedOutside && outside(event)) dialog.close(); };
    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', down);
      dialog.addEventListener('pointerup', up);
    }
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', down);
      dialog.removeEventListener('pointerup', up);
    };
  }, []);

  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); setSize(null); }, [current, item?.src]);

  const zoomBy = useCallback((factor: number) => {
    setZoom((z) => {
      const next = clampZoom(z * factor);
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  // Wheel zoom needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = stage.current;
    if (!element || !open) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [open, zoomBy]);

  const go = (delta: number) => { if (items.length > 1) onIndexChange((current + delta + items.length) % items.length); };
  const reset = () => { setZoom(1); setPan({ x: 0, y: 0 }); };

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    const target = event.target as HTMLElement; // SAFETY: keyboard events always target an element.
    if (target.closest('input, textarea, select')) return;
    const key = event.key;
    if (key === 'ArrowLeft') { event.preventDefault(); go(-1); }
    else if (key === 'ArrowRight') { event.preventDefault(); go(1); }
    else if (key === '+' || key === '=') { event.preventDefault(); zoomBy(1.25); }
    else if (key === '-' || key === '_') { event.preventDefault(); zoomBy(0.8); }
    else if (key === '0' || key.toLowerCase() === 'f') { event.preventDefault(); reset(); }
    else if (/^[1-9]$/.test(key)) {
      const n = Number(key) - 1;
      if (n < items.length) { event.preventDefault(); onIndexChange(n); }
    }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLImageElement>) {
    if (zoom <= 1 || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, px: pan.x, py: pan.y };
  }
  function onPointerMove(event: ReactPointerEvent<HTMLImageElement>) {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    setPan({ x: d.px + (event.clientX - d.x) / zoom, y: d.py + (event.clientY - d.y) / zoom });
  }
  const endDrag = (event: ReactPointerEvent<HTMLImageElement>) => { if (drag.current?.id === event.pointerId) drag.current = null; };

  return (
    <dialog ref={ref} className="att-lightbox" aria-labelledby="att-lightbox-title" onKeyDown={onKeyDown}
      {...({ closedby: 'any' } as Record<string, string>)}>
      {open && item && <div className="att-lb-body">
        <header className="att-lb-head">
          <h1 id="att-lightbox-title">{title}</h1>
          <span className="att-lb-count">{current + 1} / {items.length}</span>
          {item.category && <span className="att-cat">{item.category}<small>{categoryHint(item.category)}</small></span>}
          {item.caption && <span className="att-lb-caption">{item.caption}</span>}
          {size && <span className="att-lb-meta">{size.w}×{size.h}</span>}
          <span className="att-lb-tools">
            <button type="button" className="att-icon-btn" onClick={() => zoomBy(0.8)} disabled={zoom <= MIN_ZOOM} aria-label="缩小"><Minus size={16} aria-hidden="true" /></button>
            <output className="att-lb-zoom" aria-label="缩放比例">{Math.round(zoom * 100)}%</output>
            <button type="button" className="att-icon-btn" onClick={() => zoomBy(1.25)} disabled={zoom >= MAX_ZOOM} aria-label="放大"><Plus size={16} aria-hidden="true" /></button>
            <button type="button" className="att-icon-btn" onClick={reset} aria-label="适应窗口"><Maximize2 size={15} aria-hidden="true" /></button>
            <button type="button" className="att-icon-btn" onClick={() => ref.current?.close()} aria-label="关闭" autoFocus><X size={18} aria-hidden="true" /></button>
          </span>
        </header>
        <div ref={stage} className={`att-lb-stage${zoom > 1 ? ' is-zoomed' : ''}`}>
          <img key={item.src} src={item.src} alt={item.alt} draggable={false}
            style={{ transform: `scale(${zoom}) translate(${pan.x}px, ${pan.y}px)` }}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onDoubleClick={() => (zoom > 1 ? reset() : zoomBy(2))}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} />
          {items.length > 1 && <>
            <button type="button" className="att-lb-nav is-prev" onClick={() => go(-1)} aria-label="上一张"><ChevronLeft size={22} aria-hidden="true" /></button>
            <button type="button" className="att-lb-nav is-next" onClick={() => go(1)} aria-label="下一张"><ChevronRight size={22} aria-hidden="true" /></button>
          </>}
        </div>
        <footer className="att-lb-foot">
          {items.length > 1 && <ol className="att-lb-strip" aria-label="全部截图">
            {items.map((entry, i) => <li key={`${entry.src}-${i}`}>
              <button type="button" aria-current={i === current ? 'true' : undefined} onClick={() => onIndexChange(i)}
                aria-label={`第 ${i + 1} 张${entry.category ? ` ${entry.category}` : ''}${entry.caption ? `：${entry.caption}` : ''}`}>
                <img src={entry.src} alt="" loading="lazy" decoding="async" />
                {i < 9 && <kbd aria-hidden="true">{i + 1}</kbd>}
              </button>
            </li>)}
          </ol>}
          <p className="att-lb-keys" aria-hidden="true">← → 切图 · 1–9 跳图 · 滚轮或 + − 缩放 · 拖动平移 · 0 复位 · Esc 关闭</p>
        </footer>
      </div>}
    </dialog>
  );
}
