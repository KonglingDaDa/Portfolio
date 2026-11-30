import { useId, useRef, useState } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import type { Attachment } from '../../contracts/types';
import { Markdown } from './Markdown';
import { insertAtCaret, markdownImage, pastedImage, useAttachmentUpload } from './paste';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  placeholder?: string;
  layout?: 'split' | 'tabs';
  onImage?: (src: string, alt: string) => void;
  onUploaded?: (attachment: Attachment) => void;
}

/**
 * Markdown editor with Ctrl+V / ⌘V screenshot upload. Images are uploaded first and only then
 * inserted as `![截图](/api/v1/attachments/<id>)`, so the note never references a missing file.
 */
export function NoteEditor({ label, value, onChange, rows = 8, placeholder, layout = 'tabs', onImage, onUploaded }: Props) {
  const id = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const { upload, busy, error, clearError } = useAttachmentUpload();
  const latest = useRef(value);
  latest.current = value;

  async function attach(file: File) {
    const attachment = await upload(file);
    if (!attachment) return;
    const next = insertAtCaret(latest.current, textarea.current, markdownImage(attachment));
    onChange(next.value);
    onUploaded?.(attachment);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  const editor = <textarea ref={textarea} id={id} className="jr-textarea" rows={rows} value={value}
    placeholder={placeholder ?? '支持 Markdown；Ctrl+V / ⌘V 直接粘贴截图'}
    onChange={(event) => onChange(event.target.value)}
    onPaste={(event) => {
      const file = pastedImage(event);
      if (!file) return;
      event.preventDefault();
      void attach(file);
    }} />;

  return <div className={`jr-editor jr-editor-mode-${layout}`}>
    <div className="jr-editor-bar">
      <label htmlFor={id} className="jr-field-label">{label}</label>
      <div className="jr-editor-tools">
        {busy && <span className="jr-muted jr-inline"><Loader2 className="jr-spin" size={14} aria-hidden="true" />上传中…</span>}
        <button type="button" className="jr-chip-btn" onClick={() => fileInput.current?.click()} disabled={busy}>
          <ImagePlus size={14} aria-hidden="true" />插图
        </button>
        <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void attach(file); }} />
        {layout === 'tabs' && <fieldset className="jr-seg jr-seg-sm" aria-label={`${label}显示方式`}>
          <button type="button" aria-pressed={mode === 'write'} onClick={() => setMode('write')}>编辑</button>
          <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>预览</button>
        </fieldset>}
      </div>
    </div>
    {error && <p className="jr-error-text" role="alert">{error} <button type="button" className="jr-link" onClick={clearError}>知道了</button></p>}
    {(() => {
      const preview = <section className="jr-preview" aria-label={`${label}预览`}><Markdown source={value} {...(onImage ? { onImage } : {})} /></section>;
      if (layout === 'split') return <div className="jr-editor-split">{editor}{preview}</div>;
      return mode === 'write' ? editor : preview;
    })()}
  </div>;
}
