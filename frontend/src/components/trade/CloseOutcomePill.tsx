import type { KeyboardEvent } from 'react';
import type { CloseOutcome } from '../../contracts/types';
import { CLOSE_OUTCOMES, CLOSE_OUTCOME_HINT, CLOSE_OUTCOME_LABEL } from './closeOutcome';
import type { MarkedCloseOutcome } from './closeOutcome';
import './trade.css';

const slug = (value: MarkedCloseOutcome) => value.toLowerCase().replace('_', '-');

/** Read-only colored capsule; unset renders a quiet dash (or nothing with `hideUnset`). */
export function CloseOutcomePill({ value, size = 'md', hideUnset = false }: { value: CloseOutcome | null | undefined; size?: 'sm' | 'md'; hideUnset?: boolean }) {
  if (!value) return hideUnset ? null : <span className={`tx-outcome is-unset is-${size}`} title="未标记平仓结果">未标记</span>;
  return <span className={`tx-outcome is-${slug(value)} is-${size}`} data-outcome={value} title={CLOSE_OUTCOME_HINT[value]}>{CLOSE_OUTCOME_LABEL[value]}</span>;
}

interface SelectProps {
  value: CloseOutcome;
  onChange: (value: CloseOutcome) => void;
  disabled?: boolean;
  /** Shown beside the label while disabled (e.g. 「平仓后可选」). */
  disabledHint?: string;
  label?: string;
  size?: 'sm' | 'md';
  'data-testid'?: string;
}

/**
 * Single-choice capsule row (radiogroup). Clicking the selected capsule again, or 「未标记」, clears to "".
 * Arrow keys move and select like a native radio group; one Tab stop on the checked option.
 */
export function CloseOutcomeSelect({ value, onChange, disabled = false, disabledHint, label = '平仓结果', size = 'md', ...rest }: SelectProps) {
  const options: CloseOutcome[] = [...CLOSE_OUTCOMES, ''];
  const focusIndex = Math.max(0, options.indexOf(value));
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step || disabled) return;
    event.preventDefault();
    const next = options[(focusIndex + step + options.length) % options.length] ?? '';
    onChange(next);
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button');
    buttons[(focusIndex + step + options.length) % options.length]?.focus();
  };
  return (
    <div className={`tx-outcome-select is-${size}`} role="radiogroup" aria-label={label} aria-disabled={disabled || undefined}
      data-testid={rest['data-testid']} onKeyDown={onKey}>
      {options.map((option, index) => {
        const checked = option === value;
        const text = option ? CLOSE_OUTCOME_LABEL[option] : '未标记';
        return <button key={option || 'unset'} type="button" role="radio" aria-checked={checked} disabled={disabled}
          tabIndex={index === focusIndex ? 0 : -1} data-outcome={option || 'UNSET'}
          className={`tx-outcome is-${option ? slug(option) : 'unset'} is-${size} is-choice`}
          title={option ? CLOSE_OUTCOME_HINT[option] : '清除平仓结果，按净盈亏正负归类'}
          onClick={() => onChange(checked || !option ? '' : option)}>{text}</button>;
      })}
      {disabled && disabledHint && <span className="tx-outcome-hint">{disabledHint}</span>}
    </div>
  );
}
