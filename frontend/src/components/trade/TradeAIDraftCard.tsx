import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Loader2, Sparkles, X } from 'lucide-react';
import type { TradeAIDraft, TradeReviewPatch } from '../../contracts/types';
import { AINumberText } from './AINumberText';
import { ADHERENCE_TEXT, GRADE_TEXT, entryOrderLabel, openTypeLabel, refAlignedLabel, signalLabel } from './labels';
import { closeOutcomeText, isCloseOutcome } from './closeOutcome';
import { buildDraftPatch, draftRows, reviewErrorText } from './review';
import type { DraftAction, DraftRow, ReviewKey, ReviewSource } from './review';
import './trade.css';

const ACTION_LABEL: Record<DraftAction, string> = { apply: '采用', append: '追加', merge: '合并', skip: '跳过' };

function scalarText(key: ReviewKey, value: string | number) {
  switch (key) {
    case 'grade': return GRADE_TEXT[value as keyof typeof GRADE_TEXT] ?? String(value);
    case 'plan_adherence': return ADHERENCE_TEXT[value as keyof typeof ADHERENCE_TEXT] ?? String(value);
    case 'signal_bar_quality': return signalLabel(String(value));
    case 'entry_order_type': return entryOrderLabel(String(value));
    case 'open_type': return openTypeLabel(String(value));
    case 'ref_aligned': return refAlignedLabel(Number(value));
    case 'close_outcome': return isCloseOutcome(value) ? closeOutcomeText(value) : String(value);
    default: return String(value) || '—';
  }
}

function Value({ row, which, zen }: { row: DraftRow; which: 'current' | 'proposed'; zen: boolean }) {
  const value = row[which];
  if (row.kind === 'tags') {
    const tags = value as string[];
    if (tags.length === 0) return <span className="tx-draft-none">空</span>;
    const have = new Set((row.current as string[]).map((tag) => tag.toLowerCase()));
    return <span className="tx-draft-tags">{tags.map((tag) => <span key={tag} className={`tx-tag${which === 'proposed' && !have.has(tag.toLowerCase()) ? ' is-new' : ''}`}>{tag}</span>)}</span>;
  }
  if (row.kind === 'text') {
    const text = (value as string).trim();
    return text ? <AINumberText text={text} zen={zen} multiline className="tx-draft-text" /> : <span className="tx-draft-none">空</span>;
  }
  return row.currentEmpty && which === 'current' ? <span className="tx-draft-none">未填</span> : <b>{scalarText(row.key, value as string | number)}</b>;
}

interface Props {
  draft: TradeAIDraft;
  trade: ReviewSource;
  zen: boolean;
  /** Applies the PATCH (caller adds expected_revision and refreshes dependants). */
  onAdopt: (patch: TradeReviewPatch) => Promise<void>;
  onDismiss: () => void;
  title?: string;
}

/**
 * Field-level review of one AI trade draft. Blank fields are pre-selected, tags merge, and anything
 * hand-written defaults to 跳过 (zero overwrite) until the reviewer explicitly picks 追加 / 采用.
 */
export function TradeAIDraftCard({ draft, trade, zen, onAdopt, onDismiss, title = 'AI 草稿 · 待审' }: Props) {
  const rows = useMemo(() => draftRows(draft, trade), [draft, trade]);
  const [choices, setChoices] = useState<Partial<Record<ReviewKey, DraftAction>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = rows.filter((row) => (choices[row.key] ?? row.defaultAction) !== 'skip').length;
  const stale = draft.expected_revision !== undefined && draft.expected_revision !== trade.revision;

  async function adopt() {
    if (busy || chosen === 0) return;
    setBusy(true); setError(null);
    try {
      await onAdopt(buildDraftPatch(rows, choices, trade));
    } catch (reason) {
      setError(reviewErrorText(reason, '采纳 AI 草稿'));
      setBusy(false);
    }
  }

  return <section className="tx-draft" aria-label={title}>
    <header className="tx-draft-head">
      <span className="tx-ai-badge"><Sparkles size={12} aria-hidden="true" />{title}</span>
      <span className="tx-hint">{rows.length ? `${rows.length} 处建议 · 已选 ${chosen} 处 · 已有手写内容默认跳过` : 'AI 建议与当前内容一致，无需采纳'}</span>
      <span className="tx-spacer" />
      <button type="button" className="tx-btn is-ai" disabled={busy || chosen === 0} onClick={() => void adopt()}>
        {busy ? <Loader2 size={13} className="tx-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}采纳全部{chosen > 0 && rows.length > chosen ? `（${chosen}）` : ''}</button>
      <button type="button" className="tx-btn" disabled={busy} onClick={onDismiss}><X size={13} aria-hidden="true" />忽略</button>
    </header>
    {draft.insufficient_evidence && <p className="tx-draft-warn"><AlertTriangle size={13} aria-hidden="true" />证据不足：AI 只能给出保守建议，请结合截图自行判断。</p>}
    {stale && <p className="tx-draft-warn"><AlertTriangle size={13} aria-hidden="true" />这份草稿基于版本 r{draft.expected_revision}，交易已更新到 r{trade.revision}；采纳只会按下方对比写入。</p>}
    {rows.length > 0 && <ul className="tx-draft-rows">
      {rows.map((row) => {
        const action = choices[row.key] ?? row.defaultAction;
        return <li key={row.key} className={`tx-draft-row is-${row.kind}${action === 'skip' ? ' is-skipped' : ''}`}>
          <span className="tx-draft-label">{row.label}{!row.currentEmpty && row.kind !== 'tags' && <small>已有手写</small>}</span>
          <span className="tx-draft-cmp">
            {!row.currentEmpty && <span className="tx-draft-cur"><Value row={row} which="current" zen={zen} /></span>}
            <span className="tx-draft-new"><Value row={row} which="proposed" zen={zen} /></span>
          </span>
          <span className="tx-draft-actions" role="radiogroup" aria-label={`${row.label} 处理方式`}>
            {row.actions.map((option) => <button key={option} type="button" role="radio" aria-checked={action === option}
              onClick={() => setChoices((current) => ({ ...current, [row.key]: option }))}>{ACTION_LABEL[option]}</button>)}
          </span>
        </li>;
      })}
    </ul>}
    {draft.evidence.trim() && <details className="tx-draft-evidence"><summary>AI 依据</summary><AINumberText text={draft.evidence} zen={zen} multiline /></details>}
    {error && <p className="tx-error" role="alert">{error}</p>}
  </section>;
}
