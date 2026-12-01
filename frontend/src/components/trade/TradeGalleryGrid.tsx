import { useState } from 'react';
import { Star } from 'lucide-react';
import { attachmentURL } from '../../contracts/api';
import type { TradeAttachment } from '../../contracts/types';
import { AttachmentLightbox } from '../attachments/AttachmentLightbox';
import type { LightboxItem } from '../attachments/AttachmentLightbox';
import './trade.css';

/** Two-column tiled screenshot gallery (cover first); any tile opens the keyboard lightbox. */
export function TradeGalleryGrid({ attachments, title = '交易截图' }: { attachments: readonly TradeAttachment[]; title?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const items: LightboxItem[] = attachments.map((a, i) => ({
    src: a.url || attachmentURL(a.attachment_id), alt: a.caption || `${a.category} 截图 ${i + 1}`, category: a.category, caption: a.caption,
  }));
  if (items.length === 0) return null;
  return <>
    <ol className={`tx-gallery${items.length === 1 ? ' is-single' : ''}`} aria-label={title}>
      {attachments.map((a, i) => <li key={a.attachment_id}>
        <button type="button" className="tx-gallery-tile" onClick={() => setOpen(i)} aria-label={`放大查看第 ${i + 1} 张 ${a.category}${a.caption ? `：${a.caption}` : ''}`}>
          <img src={items[i]?.src} alt="" loading="lazy" decoding="async" />
          <span className="tx-gallery-cat">{i === 0 && <Star size={10} aria-hidden="true" />}{a.category}</span>
          {a.caption && <span className="tx-gallery-cap">{a.caption}</span>}
        </button>
      </li>)}
    </ol>
    <AttachmentLightbox items={items} index={open} onIndexChange={setOpen} onClose={() => setOpen(null)} title={title} />
  </>;
}
