import { useEffect, useRef, useState } from 'react';
import type { ClipboardEvent } from 'react';
import { ImagePlus, Loader2, X } from 'lucide-react';
import { AsciiStandby } from '../../components/ascii/AsciiStandby';
import { api } from '../../contracts/api';
import type { Attachment } from '../../contracts/types';
import { errorText } from '../statistics/shared/hooks';

export interface ShotState { attachment: Attachment | null; existingId: string | null; localURL: string | null; status: 'idle' | 'uploading' | 'done' | 'error'; message: string | null }
export const emptyShot: ShotState = { attachment: null, existingId: null, localURL: null, status: 'idle', message: null };

export function imageFromClipboard(event: ClipboardEvent): File | null {
  for (const item of event.clipboardData.items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  }
  return null;
}

/** Uploads one screenshot; on 501 keeps a local-only preview and says so instead of failing the form. */
export function useScreenshot(initial: ShotState = emptyShot) {
  const [shot, setShot] = useState<ShotState>(initial);
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); urlRef.current = null; }, []);
  const replaceURL = (url: string | null) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = url;
  };
  async function upload(file: File) {
    if (!file.type.startsWith('image/')) { setShot({ ...emptyShot, status: 'error', message: '只支持图片文件（PNG / JPG / WebP）。' }); return; }
    const local = URL.createObjectURL(file);
    replaceURL(local);
    setShot({ ...emptyShot, localURL: local, status: 'uploading' });
    try {
      const attachment = await api.uploadAttachment(file);
      if (urlRef.current === local) setShot({ ...emptyShot, attachment, localURL: local, status: 'done' });
    } catch (error) {
      if (urlRef.current === local) setShot({ ...emptyShot, localURL: local, status: 'error', message: `截图未上传：${errorText(error)} 当前仅本地预览，不会随交易保存。` });
    }
  }
  function clear() { replaceURL(null); setShot(emptyShot); }
  const attachmentId = shot.attachment?.id ?? shot.existingId;
  return { shot, upload, clear, attachmentId };
}

export function ScreenshotDrop({ shot, onFile, onClear }: { shot: ShotState; onFile: (file: File) => void; onClear: () => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dropZone = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const zone = dropZone.current;
    if (!zone) return;
    const overZone = (event: DragEvent) => { event.preventDefault(); setOver(true); };
    const leaveZone = () => setOver(false);
    const dropFile = (event: DragEvent) => {
      event.preventDefault();
      setOver(false);
      const file = event.dataTransfer?.files[0];
      if (file) onFile(file);
    };
    zone.addEventListener('dragover', overZone);
    zone.addEventListener('dragleave', leaveZone);
    zone.addEventListener('drop', dropFile);
    return () => {
      zone.removeEventListener('dragover', overZone);
      zone.removeEventListener('dragleave', leaveZone);
      zone.removeEventListener('drop', dropFile);
    };
  }, [onFile]);
  return (
    <div className="ix-field">
      <span>复盘截图 <em>Ctrl+V 粘贴 · 拖拽 · 点击选择</em></span>
      <div ref={dropZone} className={`ix-drop${over ? ' is-over' : ''}`}>
        {shot.localURL ? <figure className="ix-shot">
          <img src={shot.localURL} alt="交易截图预览" />
          <figcaption>
            {shot.status === 'uploading' && <><Loader2 size={13} className="ix-spin" aria-hidden="true" />上传中…</>}
            {shot.status === 'done' && '已上传，将随交易保存'}
            {shot.status === 'error' && '仅本地预览'}
            <button type="button" className="ix-btn ix-btn-ghost ix-btn-sm" onClick={onClear} aria-label="移除截图"><X size={14} aria-hidden="true" /></button>
          </figcaption>
        </figure> : <button type="button" className="ix-drop-empty" onClick={() => input.current?.click()}>
          <AsciiStandby decorative seed={7} slots={13} height={9} caption="ASCII · 5M PA FEED · AWAITING CHART" />
          <ImagePlus size={20} aria-hidden="true" /><b>粘贴或拖入 K 线截图</b><small>支持 PNG / JPG / WebP</small>
        </button>}
        <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />
      </div>
      {shot.message && <p className="ix-notice" role="status">{shot.message}</p>}
    </div>
  );
}
