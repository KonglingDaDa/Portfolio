import { useState } from 'react';
import { Maximize2, Star } from 'lucide-react';
import { attachmentURL } from '../../contracts/api';
import type { TradeAttachment } from '../../contracts/types';
import { AttachmentLightbox } from './AttachmentLightbox';
import type { LightboxItem } from './AttachmentLightbox';
import { categoryHint } from './gallery';
import './attachments.css';

/** Read-only gallery: cover preview plus a categorised filmstrip; any image opens the keyboard lightbox. */
export function AttachmentStrip({ attachments, title = '交易截图' }: { attachments: readonly TradeAttachment[]; title?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const [focus, setFocus] = useState(0);
  const items: LightboxItem[] = attachments.map((a, i) => ({
    src: a.url || attachmentURL(a.attachment_id), alt: a.caption || `${a.category} 截图 ${i + 1}`, category: a.category, caption: a.caption,
  }));
  const current = attachments[Math.min(focus, attachments.length - 1)];
  const currentItem = items[Math.min(focus, items.length - 1)];
  if (!current || !currentItem) return null;
  const index = Math.min(focus, attachments.length - 1);
  return (
    <div className="att-viewer">
      <figure className="att-stage">
        <button type="button" className="att-stage-btn" onClick={() => setOpen(index)} aria-label={`全屏查看第 ${index + 1} 张`}>
          <img src={currentItem.src} alt={currentItem.alt} loading="lazy" decoding="async" />
          <span className="att-stage-zoom" aria-hidden="true"><Maximize2 size={14} />全屏</span>
        </button>
        <figcaption>
          <span className="att-stage-count">{index + 1} / {attachments.length}</span>
          {index === 0 && <span className="att-cover"><Star size={11} aria-hidden="true" />主图</span>}
          <span className="att-cat">{current.category}<small>{categoryHint(current.category)}</small></span>
          {current.caption && <span className="att-stage-name">{current.caption}</span>}
        </figcaption>
      </figure>
      {attachments.length > 1 && <ol className="att-strip is-readonly" aria-label={`${title}胶片`}>
        {attachments.map((a, i) => <li key={a.attachment_id}>
          <button type="button" className="att-thumb is-done" aria-pressed={i === index} onClick={() => setFocus(i)} onDoubleClick={() => setOpen(i)}
            aria-label={`第 ${i + 1} 张 ${a.category}${i === 0 ? ' 主图' : ''}${a.caption ? `：${a.caption}` : ''}`}>
            <img src={items[i]?.src} alt="" loading="lazy" decoding="async" />
            <span className="att-thumb-idx" aria-hidden="true">{i + 1}</span>
            <span className="att-thumb-cat" aria-hidden="true">{a.category}</span>
          </button>
        </li>)}
      </ol>}
      <AttachmentLightbox items={items} index={open} onIndexChange={setOpen} onClose={() => setOpen(null)} title={title} />
    </div>
  );
}
