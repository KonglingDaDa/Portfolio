import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import type { CloseOutcome } from '../../contracts/types';
import { CLOSE_OUTCOMES, CLOSE_OUTCOME_HINT, CLOSE_OUTCOME_LABEL, isCloseOutcome } from './closeOutcome';
import type { MarkedCloseOutcome } from './closeOutcome';
import './trade.css';

const slug = (value: MarkedCloseOutcome) => value.toLowerCase().replace('_', '-');

/** Filter-only value for 「未标记」 (same wire value as the history `outcome=__UNSET__` param). */
export const UNSET_OUTCOME = '__UNSET__';

/** Chip modifier for any menu value: the five outcomes keep their hue, "" and __UNSET__ read as 未标记. */
const chipSlug = (value: string) => (value && value !== UNSET_OUTCOME && isCloseOutcome(value) ? slug(value as MarkedCloseOutcome) : 'unset');
const chipText = (value: string) => (value && value !== UNSET_OUTCOME && isCloseOutcome(value) ? CLOSE_OUTCOME_LABEL[value as MarkedCloseOutcome] : '未标记');

export interface OutcomeMenuItem {
  kind: 'option' | 'clear';
  /** Wire value of the row (`data-outcome`); "" for the clear row. */
  value: string;
  /** Value emitted when the row is picked: picking the checked option again clears to "". */
  next: string;
  checked: boolean;
  label: string;
  /** Draw a divider above this row. */
  divider?: boolean;
}

/** Rows of the 「单选」 menu. `edit` lists the five outcomes; `filter` adds 未标记 and, while filtered, a clear row. */
export function closeOutcomeMenuItems(mode: 'edit' | 'filter', value: string): OutcomeMenuItem[] {
  const option = (v: string, label: string, divider?: boolean): OutcomeMenuItem =>
    ({ kind: 'option', value: v, next: v === value ? '' : v, checked: v === value, label, ...(divider ? { divider } : {}) });
  const items = CLOSE_OUTCOMES.map((o) => option(o, CLOSE_OUTCOME_LABEL[o]));
  if (mode === 'filter') {
    items.push(option(UNSET_OUTCOME, '未标记', true));
    if (value) items.push({ kind: 'clear', value: '', next: '', checked: false, label: '全部（清除筛选）' });
  }
  return items;
}

/** Roving focus inside the menu: arrows wrap, Home / End jump; any other key → null (not handled). */
export function stepMenuIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return index < 0 ? 0 : (index + 1) % count;
  if (key === 'ArrowUp') return index < 0 ? count - 1 : (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

const GAP = 6, PAD = 8;

/** Fixed-position placement under the trigger, flipped above when there is no room, clamped to the viewport. */
export function placeMenu(trigger: { left: number; top: number; bottom: number }, menu: { width: number; height: number }, viewport: { width: number; height: number }) {
  const left = Math.max(PAD, Math.min(trigger.left, viewport.width - menu.width - PAD));
  let top = trigger.bottom + GAP;
  if (top + menu.height > viewport.height - PAD && trigger.top - menu.height - GAP >= PAD) top = trigger.top - menu.height - GAP;
  else top = Math.max(PAD, Math.min(top, viewport.height - menu.height - PAD));
  return { left: Math.round(left), top: Math.round(top) };
}

/**
 * Portal menu plumbing shared by every CloseOutcomePopover: placement on open / resize / any scroll (capture, so
 * the sticky table's own scroller counts), light dismiss on an outside press, and focus back to the trigger.
 */
function useAnchoredMenu(open: boolean, setOpen: (open: boolean) => void) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const place = useCallback(() => {
    const trigger = triggerRef.current, menu = menuRef.current;
    if (!trigger || !menu) return;
    const t = trigger.getBoundingClientRect();
    // A trigger scrolled out of the viewport takes its menu with it instead of leaving it floating.
    if (t.bottom < 0 || t.top > window.innerHeight) { setOpen(false); return; }
    const m = menu.getBoundingClientRect();
    setPos(placeMenu(t, m, { width: window.innerWidth, height: window.innerHeight }));
  }, [setOpen]);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, [setOpen]);

  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    place();
    const menu = menuRef.current;
    const target = menu?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLButtonElement>('button');
    target?.focus({ preventScroll: true });
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place, setOpen]);

  return { triggerRef, menuRef, pos, close };
}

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

interface PopoverProps {
  /** A CloseOutcome, or __UNSET__ in filter mode. */
  value: string;
  onChange: (next: string) => void;
  /** `edit` = the five outcomes (re-pick clears); `filter` adds 未标记 and a clear row. */
  mode?: 'edit' | 'filter';
  /** `filter` = select-like toolbar button; `cell` = the outcome chip itself is the trigger. */
  variant?: 'filter' | 'cell';
  label?: string;
  /** Trigger text while empty (filter variant). */
  placeholder?: string;
  disabled?: boolean;
  'data-testid'?: string;
}

/**
 * 「单选」outcome menu in a body portal (never clipped by a scrolling table or filter bar). Arrow keys / Home / End
 * move focus, Enter / Space pick, Esc closes and returns focus. Picking the checked row again clears the value.
 */
export function CloseOutcomePopover({ value, onChange, mode = 'edit', variant = 'filter', label = '平仓结果', placeholder = '平仓结果', disabled = false, ...rest }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const { triggerRef, menuRef, pos, close } = useAnchoredMenu(open, setOpen);
  const titleId = useId();
  const items = closeOutcomeMenuItems(mode, value);
  const onTrigger = (event: MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); setOpen((v) => !v); };
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const next = stepMenuIndex(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length);
    if (next === null) return;
    event.preventDefault(); event.stopPropagation();
    buttons[next]?.focus();
  };
  const pick = (item: OutcomeMenuItem) => { close(true); if (item.next !== value) onChange(item.next); };
  const current = value ? <span className={`tx-outcome is-${chipSlug(value)} is-sm`} data-outcome={value}>{chipText(value)}</span> : null;
  return (
    <>
      <button ref={triggerRef} type="button" className={`tx-om-trigger is-${variant}${value ? ' has-value' : ''}`} disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} aria-label={`${label}：${value ? chipText(value) : variant === 'cell' ? '未标记' : '全部'}`}
        data-testid={rest['data-testid']} data-value={value} onClick={onTrigger}>
        {current ?? (variant === 'cell' ? <span className="tx-outcome is-unset is-sm">未标记</span> : <span className="tx-om-placeholder">{placeholder}</span>)}
        <ChevronDown size={14} strokeWidth={1.6} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={menuRef} className="tx-om-menu" role="menu" aria-label={label} onKeyDown={onMenuKey} onClick={(e) => e.stopPropagation()}
          style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { left: '-9999px', top: '-9999px' }}>
          <div role="group" aria-labelledby={titleId}>
            <div id={titleId} role="presentation" className="tx-om-title">单选</div>
            {items.map((item) => [
              item.divider || item.kind === 'clear' ? <div key={`${item.value}-sep`} role="separator" className="tx-om-sep" /> : null,
              <button key={item.kind + item.value} type="button" className={`tx-om-item${item.kind === 'clear' ? ' is-clear' : ''}`}
                role={item.kind === 'clear' ? 'menuitem' : 'menuitemradio'} aria-checked={item.kind === 'clear' ? undefined : item.checked}
                data-outcome={item.kind === 'clear' ? undefined : item.value} tabIndex={-1}
                title={isCloseOutcome(item.value) && item.value ? CLOSE_OUTCOME_HINT[item.value as MarkedCloseOutcome] : undefined} onClick={() => pick(item)}>
                <span className="tx-om-check" aria-hidden="true">{item.checked && <Check size={15} strokeWidth={2.4} />}</span>
                {item.kind === 'clear' ? <span className="tx-om-clear">{item.label}</span>
                  : <span className={`tx-outcome is-${chipSlug(item.value)}`}>{item.label}</span>}
              </button>,
            ])}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
