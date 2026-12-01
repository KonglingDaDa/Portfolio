import { useId, useRef, useState } from 'react';
import type { ClipboardEvent } from 'react';
import { BookOpenCheck, Check, Loader2, NotebookPen, Pencil, X } from 'lucide-react';
import type { Attachment } from '../../contracts/types';
import { Markdown } from '../../features/journal/Markdown';
import { insertAtCaret, markdownImage, pastedImage, useAttachmentUpload } from '../../features/journal/paste';
import { hasMoneyText } from './aiNumbers';
import { joinTradeNotes, splitTradeNotes } from './notes';
import { reviewErrorText } from './review';
import './trade.css';

export interface ReviewNotesValue { notes: string; lesson: string }
export interface ReviewNotesPatch { notes_md: string; lesson_summary_md: string }

interface Props {
  /** Full notes_md (checklist tail is split off and preserved). */
  notesMd: string;
  lessonMd: string;
  zen: boolean;
  /** Enables the ✎ inline editor; receives the full patch (tail re-attached). */
  onSave?: (patch: ReviewNotesPatch) => Promise<void>;
  /** Controlled editing (drawer): free notes + lesson are owned by the parent. */
  value?: ReviewNotesValue;
  onChange?: (value: ReviewNotesValue) => void;
  onImage?: (src: string, alt: string) => void;
  /** With both notes empty, render one slim prompt line instead of two empty cards. */
  compactEmpty?: boolean;
}

function NoteArea({ label, hint, value, onChange, autoFocus }: { label: string; hint: string; value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const { upload, busy, error, clearError } = useAttachmentUpload();
  async function attach(file: File) {
    const attachment: Attachment | null = await upload(file);
    if (!attachment) return;
    const next = insertAtCaret(latest.current, ref.current, markdownImage(attachment));
    onChange(next.value);
  }
  return <div className="tx-note-edit">
    <label htmlFor={id} className="tx-note-label">{label}{busy && <Loader2 size={12} className="tx-spin" aria-hidden="true" />}</label>
    <textarea ref={ref} id={id} className="tx-textarea" rows={7} value={value} placeholder={hint} autoFocus={autoFocus}
      onChange={(event) => onChange(event.target.value)}
      onPaste={(event: ClipboardEvent<HTMLTextAreaElement>) => {
        const file = pastedImage(event);
        if (!file) return;
        event.preventDefault();
        event.stopPropagation();
        void attach(file);
      }} />
    {error && <p className="tx-error" role="alert">{error} <button type="button" className="tx-link" onClick={clearError}>知道了</button></p>}
  </div>;
}

/**
 * The two review cards of one trade: 交易心得 (notes_md, entry checklist tail preserved) and 经验总结
 * (lesson_summary_md). Clean reading state by default, a side-by-side editor on ✎ or when controlled.
 */
export function TradeReviewNotes({ notesMd, lessonMd, zen, onSave, value, onChange, onImage, compactEmpty = false }: Props) {
  const split = splitTradeNotes(notesMd);
  const controlled = value !== undefined && onChange !== undefined;
  const [editing, setEditing] = useState(false);
  const [local, setLocal] = useState<ReviewNotesValue>({ notes: split.notes, lesson: lessonMd });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notes = controlled ? value.notes : split.notes;
  const lesson = controlled ? value.lesson : lessonMd;
  // Zen mode never puts a real amount into an editable field: such text stays in the masked reading state.
  const locked = zen && (hasMoneyText(notes) || hasMoneyText(lesson));
  const markdown = { zen };

  function begin() {
    setLocal({ notes: split.notes, lesson: lessonMd });
    setError(null);
    setEditing(true);
  }
  async function save() {
    if (!onSave || saving) return;
    setSaving(true); setError(null);
    try {
      await onSave({ notes_md: joinTradeNotes(local.notes, split.tail), lesson_summary_md: local.lesson.trim() });
      setEditing(false);
    } catch (reason) {
      setError(reviewErrorText(reason, '保存心得与总结'));
    } finally {
      setSaving(false);
    }
  }

  if ((controlled || editing) && !locked) {
    const current = controlled ? value : local;
    const set = (next: ReviewNotesValue) => (controlled ? onChange(next) : setLocal(next));
    return <section className="tx-notes is-editing" aria-label="交易心得与经验总结（编辑）" onKeyDown={(event) => {
      if (!controlled && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void save(); }
    }}>
      <div className="tx-notes-grid">
        <NoteArea label="交易心得" hint="这笔怎么想的：背景、信号、入场与管理的真实过程。Ctrl+V 可贴图。" value={current.notes}
          onChange={(notesText) => set({ ...current, notes: notesText })} autoFocus={!controlled} />
        <NoteArea label="经验总结" hint="下次可复用的规则：一句话结论或公式。" value={current.lesson}
          onChange={(lessonText) => set({ ...current, lesson: lessonText })} />
      </div>
      {split.tail && <p className="tx-hint">入场自检清单（{split.checks.filter((c) => c.done).length}/{split.checks.length}）由录入页维护，保存时原样保留。</p>}
      {!controlled && <div className="tx-notes-bar">
        {error && <p className="tx-error" role="alert">{error}</p>}
        <span className="tx-hint">Ctrl+Enter 保存</span>
        <button type="button" className="tx-btn" disabled={saving} onClick={() => setEditing(false)}><X size={13} aria-hidden="true" />取消</button>
        <button type="button" className="tx-btn is-primary" disabled={saving} onClick={() => void save()}>
          {saving ? <Loader2 size={13} className="tx-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}保存</button>
      </div>}
    </section>;
  }

  const empty = !notes.trim() && !lesson.trim();
  const editButton = onSave && !locked
    ? <button type="button" className="tx-icon-btn" aria-label="编辑交易心得与经验总结" title="编辑" onClick={begin}><Pencil size={13} aria-hidden="true" /></button>
    : null;

  if (empty && compactEmpty) {
    return <p className="tx-notes-empty">
      <NotebookPen size={14} aria-hidden="true" />还没写交易心得与经验总结
      {onSave && <button type="button" className="tx-btn is-sm" onClick={begin}><Pencil size={12} aria-hidden="true" />补写</button>}
    </p>;
  }

  return <section className="tx-notes" aria-label="交易心得与经验总结">
    {locked && <p className="tx-hint tx-locked">隐私模式：正文含金额，已锁定为打码阅读态；关闭顶栏隐私小眼睛后可编辑。</p>}
    <div className="tx-notes-grid">
      <article className="tx-note-card">
        <header><NotebookPen size={14} aria-hidden="true" /><h4>交易心得</h4>{editButton}</header>
        {notes.trim() ? <div className="tx-note-body"><Markdown source={notes} numbers={markdown} {...(onImage ? { onImage } : {})} /></div>
          : <p className="tx-note-placeholder">（未填写）</p>}
      </article>
      <article className="tx-note-card is-lesson">
        <header><BookOpenCheck size={14} aria-hidden="true" /><h4>经验总结</h4>{editButton}</header>
        {lesson.trim() ? <div className="tx-note-body"><Markdown source={lesson} numbers={markdown} {...(onImage ? { onImage } : {})} /></div>
          : <p className="tx-note-placeholder">（未填写）</p>}
      </article>
    </div>
  </section>;
}
