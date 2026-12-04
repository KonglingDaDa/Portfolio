import { useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { addTags } from './playbookModel';

interface Props {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  hint?: string;
  testId?: string;
  /** Upper-case every new tag (trading symbols). */
  upper?: boolean;
  tone?: 'accent' | 'danger';
}

/** Capsule editor: Enter, comma or the add button commits; × removes; pasting "a, b, c" adds all. */
export function TagEditor({ label, values, onChange, placeholder, hint, testId, upper = false, tone = 'accent' }: Props) {
  const id = useId();
  const [text, setText] = useState('');
  const commit = (raw: string) => {
    const next = addTags(values, raw, upper);
    if (next.length !== values.length) onChange(next);
    setText('');
  };
  return (
    <div className="pf-field pf-field--wide">
      <label htmlFor={id}>{label}</label>
      <div className={`st-domain-list st-tags st-tags--${tone}`} role="list" aria-label={`已添加的${label}`}>
        {values.length === 0 && <span className="pf-muted">尚未添加</span>}
        {values.map((v) => <span key={v} role="listitem" className="st-domain">{v}
          <button type="button" aria-label={`移除 ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}><X size={12} aria-hidden="true" /></button>
        </span>)}
      </div>
      <div className="st-token-row">
        <input id={id} value={text} spellCheck={false} placeholder={placeholder} data-testid={testId}
          onChange={(e) => { const v = e.target.value; if (/[,，;；\n]/.test(v)) commit(v); else setText(v); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); commit(text); } }} />
        <button type="button" className="pf-btn pf-btn--sm" disabled={!text.trim()} onClick={() => commit(text)}><Plus size={13} aria-hidden="true" />添加</button>
      </div>
      {hint && <small>{hint}</small>}
    </div>
  );
}
