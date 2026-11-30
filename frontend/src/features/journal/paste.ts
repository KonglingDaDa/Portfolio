import { useCallback, useState } from 'react';
import type { ClipboardEvent as ReactClipboardEvent } from 'react';
import { api, attachmentURL } from '../../contracts/api';
import type { Attachment } from '../../contracts/types';
import { describeError } from './labels';

const allowedImage = /^image\/(png|jpeg|gif|webp)$/;

/** First pasted image file, or null when the clipboard carries text only. */
export function pastedImage(event: ReactClipboardEvent | ClipboardEvent): File | null {
  const items = event.clipboardData?.items;
  if (!items) return null;
  for (const item of Array.from(items)) {
    if (item.kind === 'file' && allowedImage.test(item.type)) {
      const file = item.getAsFile();
      if (file) {
        const extension = item.type.split('/')[1] ?? 'png';
        // Clipboard screenshots are often called "image.png"; give them a dated, unique name.
        return file.name && file.name !== 'image.png'
          ? file
          : new File([file], `clipboard-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`, { type: item.type });
      }
    }
  }
  return null;
}

export function markdownImage(attachment: Attachment, alt = '截图') {
  return `![${alt}](${attachmentURL(attachment.id)})`;
}

/** Inserts text at the caret of a textarea value and returns the next value and caret. */
export function insertAtCaret(value: string, textarea: HTMLTextAreaElement | null, snippet: string) {
  const start = textarea?.selectionStart ?? value.length;
  const end = textarea?.selectionEnd ?? value.length;
  const before = value.slice(0, start);
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const insert = `${lead}${snippet}\n`;
  return { value: `${before}${insert}${value.slice(end)}`, caret: start + insert.length };
}

export function useAttachmentUpload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = useCallback(async (file: File): Promise<Attachment | null> => {
    if (!allowedImage.test(file.type)) {
      setError('只支持 PNG / JPEG / GIF / WebP 图片。');
      return null;
    }
    setBusy(true);
    setError(null);
    try {
      return await api.uploadAttachment(file);
    } catch (reason) {
      setError(describeError(reason, '上传截图'));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return { upload, busy, error, clearError: () => setError(null) };
}
