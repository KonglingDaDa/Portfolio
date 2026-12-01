import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, Pencil, RotateCw, Sparkles, X } from 'lucide-react';
import { AINumberText } from '../../components/trade/AINumberText';
import { hasMoneyText, plainNumberText } from '../../components/trade/aiNumbers';
import type { DraftState, Suggestion } from './aiMerge';

/** Everything a section needs to show AI drafts and suggestions without knowing how they are stored. */
export interface AIBinding {
  zen: boolean;
  running: boolean;
  state: (key: string) => DraftState;
  suggestion: (key: string) => Suggestion | undefined;
  accept: (key: string) => void;
  discard: (key: string) => void;
  rewrite: (key: string) => void;
  apply: (suggestion: Suggestion, mode: 'replace' | 'append') => void;
  dismiss: (suggestion: Suggestion) => void;
}

function previewOf(suggestion: Suggestion, zen: boolean): ReactNode {
  if (suggestion.kind === 'text') return <AINumberText text={suggestion.value as string} zen={zen} className="jr-ai-suggest-text" />;
  const items = suggestion.value as unknown[];
  const titles = items.map((item) => {
    if (typeof item === 'string') return '';
    const record = item as Record<string, unknown>;
    const text = record.title ?? record.question ?? record.category;
    return typeof text === 'string' ? plainNumberText(text, zen) : '';
  }).filter(Boolean);
  return <span className="jr-ai-suggest-text">{items.length} 条{titles.length ? `：${titles.slice(0, 3).join('、')}${titles.length > 3 ? '…' : ''}` : ''}</span>;
}

/** Compact "AI 建议" strip under a hand-written field: 替换 / 追加 / 忽略. Never applied automatically. */
export function SuggestionBar({ ai, suggestion }: { ai: AIBinding; suggestion: Suggestion }) {
  return <div className="jr-ai-suggest" role="group" aria-label={`${suggestion.label} 的 AI 建议`}>
    <span className="jr-ai-suggest-tag"><Sparkles size={11} aria-hidden="true" />AI 建议</span>
    {previewOf(suggestion, ai.zen)}
    <span className="jr-ai-suggest-actions">
      <button type="button" onClick={() => ai.apply(suggestion, 'replace')}>替换</button>
      <button type="button" onClick={() => ai.apply(suggestion, 'append')}>追加</button>
      <button type="button" onClick={() => ai.dismiss(suggestion)}>忽略</button>
    </span>
  </div>;
}

/**
 * Wraps one reviewable field: a 2px violet rail + 「AI 草稿」 with ✓ 采纳 / ↻ 重写本章 / ✕ 丢弃 while the
 * content is an unconfirmed AI draft, and the suggestion strip when the AI disagrees with hand-written text.
 */
export function AIField({ ai, k, children, className = '' }: { ai: AIBinding; k: string; children: ReactNode; className?: string }) {
  const pending = ai.state(k) === 'pending';
  const suggestion = ai.suggestion(k);
  return <div className={`jr-ai-field${pending ? ' is-ai' : ''}${className ? ` ${className}` : ''}`}>
    {pending && <div className="jr-ai-head">
      <span className="jr-ai-tag"><Sparkles size={11} aria-hidden="true" />AI 草稿</span>
      <span className="jr-ai-actions">
        <button type="button" onClick={() => ai.accept(k)} title="确认采纳，转为正式内容"><Check size={12} aria-hidden="true" />采纳</button>
        <button type="button" onClick={() => ai.rewrite(k)} disabled={ai.running} title="只重跑这一章的 AI 诊断"><RotateCw size={12} aria-hidden="true" />重写本章</button>
        <button type="button" onClick={() => ai.discard(k)} title="丢弃 AI 草稿，恢复为空"><X size={12} aria-hidden="true" />丢弃</button>
      </span>
    </div>}
    {children}
    {suggestion && <SuggestionBar ai={ai} suggestion={suggestion} />}
  </div>;
}

interface ReadEditProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  zen: boolean;
  header?: ReactNode;
  placeholder?: string;
  rows?: number;
  /** Shown in reading state when the value is empty. */
  empty?: ReactNode;
  className?: string;
}

/**
 * Reading state by default (numbers as chips, height-capped), ✎ to edit. Zen mode keeps text that
 * contains an amount in the masked reading state.
 */
export function ReadEditText({ label, value, onChange, zen, header, placeholder, rows = 4, empty, className = '' }: ReadEditProps) {
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const locked = zen && hasMoneyText(value);
  useEffect(() => { if (editing) area.current?.focus(); }, [editing]);
  useEffect(() => { if (locked) setEditing(false); }, [locked]);
  const edit = <button type="button" className="jr-re-btn" aria-label={editing ? `完成编辑${label}` : `编辑${label}`} aria-pressed={editing}
    disabled={locked} title={locked ? '隐私模式：正文含金额，关闭隐私模式后可编辑' : editing ? '完成' : '编辑'}
    onClick={() => setEditing(!editing)}>{editing ? <Check size={13} aria-hidden="true" /> : <Pencil size={13} aria-hidden="true" />}</button>;
  return <div className={`jr-re${editing ? ' is-editing' : ''}${className ? ` ${className}` : ''}`}>
    <div className="jr-re-head">{header ?? <span className="jr-field-label">{label}</span>}{edit}</div>
    {editing
      ? <textarea ref={area} aria-label={label} className="jr-re-input" rows={rows} value={value} placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && event.key === 'Enter')) { event.preventDefault(); setEditing(false); } }} />
      : value.trim()
        ? <div className="jr-re-read" tabIndex={0} onDoubleClick={() => { if (!locked) setEditing(true); }}><AINumberText text={value} zen={zen} multiline /></div>
        : <div className="jr-re-empty">{empty ?? <span className="jr-muted">{placeholder ?? '（未填写）'}</span>}</div>}
  </div>;
}
