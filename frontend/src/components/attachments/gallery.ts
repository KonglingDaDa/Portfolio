import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent as ReactClipboardEvent } from 'react';
import { api, APIRequestError, attachmentURL } from '../../contracts/api';
import type { TradeAttachment, TradeAttachmentCategory, TradeAttachmentInput } from '../../contracts/types';

/** The backend accepts exactly these image types (internal/attachments/content.go). */
export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const ACCEPT_ATTR = ACCEPTED_IMAGE_TYPES.join(',');
const UPLOAD_CONCURRENCY = 3;

export const attachmentCategories: readonly { value: TradeAttachmentCategory; label: string; hint: string }[] = [
  { value: 'HTF', label: 'HTF', hint: '大周期' },
  { value: '5M', label: '5M', hint: '结构' },
  { value: '1M', label: '1M', hint: '入场细节' },
  { value: 'ENTRY', label: 'ENTRY', hint: '信号' },
  { value: 'EXIT', label: 'EXIT', hint: '离场' },
  { value: 'REVIEW', label: 'REVIEW', hint: '盘后批注' },
  { value: 'OTHER', label: 'OTHER', hint: '其他' },
];
export const categoryHint = (category: TradeAttachmentCategory) => attachmentCategories.find((c) => c.value === category)?.hint ?? '';

export type GalleryStatus = 'queued' | 'uploading' | 'done' | 'error';
export interface GalleryItem {
  key: string;
  attachmentId: string | null;
  /** Object URL for a local file, or the attachment endpoint for a saved image. */
  src: string;
  category: TradeAttachmentCategory;
  caption: string;
  name: string;
  sizeBytes: number | null;
  status: GalleryStatus;
  error: string | null;
}

let keySeq = 0;
function nextKey() {
  keySeq += 1;
  return `att-${Date.now().toString(36)}-${keySeq}`;
}

function fromSaved(att: TradeAttachment): GalleryItem {
  return {
    key: `saved-${att.attachment_id}`, attachmentId: att.attachment_id, src: att.url || attachmentURL(att.attachment_id),
    category: att.category, caption: att.caption, name: att.filename, sizeBytes: att.size_bytes, status: 'done', error: null,
  };
}

const isAccepted = (type: string) => (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(type);

function uploadError(error: unknown) {
  if (error instanceof APIRequestError) return `${error.message}（${error.status}）`;
  return error instanceof Error ? error.message : '上传失败';
}

/** Splits picked or dropped files into accepted images and the count of rejected ones. */
export function partitionImages(files: Iterable<File>): { accepted: File[]; rejected: number } {
  const accepted: File[] = [];
  let rejected = 0;
  for (const file of files) {
    if (isAccepted(file.type)) accepted.push(file);
    else rejected += 1;
  }
  return { accepted, rejected };
}

/** Every pasted image file (clipboard screenshots get a dated unique name). */
export function imagesFromClipboard(event: ReactClipboardEvent | ClipboardEvent): { files: File[]; rejected: number } {
  const items = event.clipboardData?.items;
  const files: File[] = [];
  let rejected = 0;
  if (!items) return { files, rejected };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const [index, item] of Array.from(items).entries()) {
    if (item.kind !== 'file') continue;
    if (!isAccepted(item.type)) { if (item.type.startsWith('image/')) rejected += 1; continue; }
    const file = item.getAsFile();
    if (!file) continue;
    const extension = item.type.split('/')[1] === 'jpeg' ? 'jpg' : item.type.split('/')[1] ?? 'png';
    files.push(file.name && file.name !== 'image.png' ? file
      : new File([file], `clipboard-${stamp}-${index + 1}.${extension}`, { type: item.type }));
  }
  return { files, rejected };
}

export const rejectedMessage = (n: number) => `已跳过 ${n} 个不支持的文件：只接受 PNG / JPEG / WebP 图片。`;

/**
 * Owns an ordered, unlimited screenshot gallery: a 3-wide upload queue, per-image retry and removal,
 * reordering, categories and captions. The first image is the cover (screenshot_attachment_id).
 */
export function useAttachmentGallery(initial: readonly TradeAttachment[] = []) {
  const [items, setItems] = useState<GalleryItem[]>(() => initial.map(fromSaved));
  const files = useRef(new Map<string, File>());
  const controllers = useRef(new Map<string, AbortController>());
  const blobs = useRef(new Map<string, string>());
  const queue = useRef<string[]>([]);
  const active = useRef(0);
  const mounted = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    const blobMap = blobs.current, controllerMap = controllers.current;
    return () => {
      mounted.current = false;
      // StrictMode re-mounts immediately; release resources only on a real unmount.
      window.setTimeout(() => {
        if (mounted.current) return;
        for (const controller of controllerMap.values()) controller.abort();
        for (const url of blobMap.values()) URL.revokeObjectURL(url);
        blobMap.clear();
      }, 0);
    };
  }, []);

  const patch = useCallback((key: string, next: Partial<GalleryItem>) => {
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...next } : item)));
  }, []);

  const pump = useCallback(() => {
    while (active.current < UPLOAD_CONCURRENCY && queue.current.length > 0) {
      const key = queue.current.shift();
      const file = key ? files.current.get(key) : undefined;
      if (!key || !file) continue;
      active.current += 1;
      const controller = new AbortController();
      controllers.current.set(key, controller);
      patch(key, { status: 'uploading', error: null });
      api.uploadAttachment(file, controller.signal).then((attachment) => {
        files.current.delete(key);
        if (!mounted.current) return;
        // The server stores identical bytes once; merge a re-pasted image instead of showing a phantom copy.
        let merged = false;
        setItems((list) => {
          merged = list.some((item) => item.key !== key && item.attachmentId === attachment.id);
          if (!merged) return list.map((item) => (item.key === key ? { ...item, status: 'done', attachmentId: attachment.id, sizeBytes: attachment.size_bytes, error: null } : item));
          return list.filter((item) => item.key !== key);
        });
        if (merged) {
          const blob = blobs.current.get(key);
          if (blob) { URL.revokeObjectURL(blob); blobs.current.delete(key); }
          setNotice(`「${file.name}」与已有截图完全相同，已合并为一张。`);
        }
      }, (error: unknown) => {
        if (!controller.signal.aborted && mounted.current) patch(key, { status: 'error', error: uploadError(error) });
      }).finally(() => {
        active.current -= 1;
        controllers.current.delete(key);
        pump();
      });
    }
  }, [patch]);

  /** Appends images to the end of the gallery (never replaces) and starts uploading them. */
  const addFiles = useCallback((input: Iterable<File>) => {
    const { accepted, rejected } = partitionImages(input);
    if (accepted.length > 0) {
      const added = accepted.map((file): GalleryItem => {
        const key = nextKey();
        const src = URL.createObjectURL(file);
        blobs.current.set(key, src);
        files.current.set(key, file);
        queue.current.push(key);
        return { key, attachmentId: null, src, category: 'ENTRY', caption: '', name: file.name, sizeBytes: file.size, status: 'queued', error: null };
      });
      setItems((list) => [...list, ...added]);
      pump();
    }
    return { added: accepted.length, rejected };
  }, [pump]);

  const remove = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    queue.current = queue.current.filter((k) => k !== key);
    files.current.delete(key);
    const blob = blobs.current.get(key);
    if (blob) { URL.revokeObjectURL(blob); blobs.current.delete(key); }
    setItems((list) => list.filter((item) => item.key !== key));
  }, []);

  const retry = useCallback((key: string) => {
    if (!files.current.has(key) || queue.current.includes(key)) return;
    queue.current.push(key);
    patch(key, { status: 'queued', error: null });
    pump();
  }, [patch, pump]);

  const moveTo = useCallback((key: string, target: number) => {
    setItems((list) => {
      const from = list.findIndex((item) => item.key === key);
      if (from < 0) return list;
      const to = Math.max(0, Math.min(list.length - 1, target));
      if (from === to) return list;
      const next = [...list];
      const [moved] = next.splice(from, 1);
      if (moved) next.splice(to, 0, moved);
      return next;
    });
  }, []);

  const update = useCallback((key: string, next: Pick<Partial<GalleryItem>, 'category' | 'caption'>) => patch(key, next), [patch]);

  /** Replaces the gallery with saved attachments (after a save, or to discard edits). */
  const reset = useCallback((saved: readonly TradeAttachment[]) => {
    for (const controller of controllers.current.values()) controller.abort();
    for (const url of blobs.current.values()) URL.revokeObjectURL(url);
    blobs.current.clear();
    files.current.clear();
    queue.current = [];
    setNotice(null);
    setItems(saved.map(fromSaved));
  }, []);

  const summary = useMemo(() => ({
    pending: items.filter((item) => item.status === 'queued' || item.status === 'uploading').length,
    failed: items.filter((item) => item.status === 'error').length,
    done: items.filter((item) => item.status === 'done').length,
  }), [items]);

  /** Request payload in display order. Callers must refuse to save while uploads are pending or failed. */
  const toInputs = useCallback((): TradeAttachmentInput[] => items.flatMap((item, index) => item.attachmentId && item.status === 'done'
    ? [{ attachment_id: item.attachmentId, category: item.category, caption: item.caption.trim(), sort_order: index }] : []), [items]);

  return { items, addFiles, remove, retry, moveTo, update, reset, toInputs, notice, clearNotice: () => setNotice(null), ...summary };
}

export type AttachmentGallery = ReturnType<typeof useAttachmentGallery>;

/** Blocking problem for a save, or null when every image is uploaded. */
export function galleryProblem(gallery: Pick<AttachmentGallery, 'pending' | 'failed'>): string | null {
  if (gallery.pending > 0) return `还有 ${gallery.pending} 张截图正在上传，请稍候再保存。`;
  if (gallery.failed > 0) return `${gallery.failed} 张截图上传失败：请重试或移除后再保存。`;
  return null;
}

export function formatBytes(size: number | null) {
  if (size == null) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
