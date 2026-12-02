import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, X } from 'lucide-react';
import type { Direction, Grade, PlanAdherence, TradeStyle, WorkbookKind } from '../../contracts/types';
import { ADHERENCE_META, KIND_META } from './labels';

export function GradeSeal({ grade, size = 'sm', title }: { grade: Grade; size?: 'sm' | 'lg'; title?: string }) {
  const label = grade === 'NONE' ? '—' : grade;
  return <span role="img" className={`jr-grade jr-grade-${grade.toLowerCase()} jr-grade-${size}`} title={title ?? `评级 ${label}`}
    aria-label={`评级 ${grade === 'NONE' ? '未评' : grade}`}>{label}</span>;
}

export function DirectionPill({ direction }: { direction: Direction }) {
  return direction === 'LONG'
    ? <span className="jr-pill jr-pill-long"><ArrowUpRight size={13} aria-hidden="true" />做多</span>
    : <span className="jr-pill jr-pill-short"><ArrowDownRight size={13} aria-hidden="true" />做空</span>;
}

export function StylePill({ style }: { style: TradeStyle }) {
  return <span className={`jr-pill jr-pill-${style.toLowerCase()}`}>{style}</span>;
}

export function KindBadge({ kind }: { kind: WorkbookKind }) {
  const meta = KIND_META[kind];
  return <span className={`jr-kind jr-kind-${kind.toLowerCase()}`}>{meta.badge}<span className="jr-kind-cn">{meta.label}</span></span>;
}

export function AdherencePill({ value, grade }: { value: PlanAdherence; grade?: Grade }) {
  const meta = ADHERENCE_META[value];
  return <span className={`jr-pill jr-${meta.tone}`}>{meta.label}{grade && grade !== 'NONE' && value !== 'UNRATED' ? ` ${grade}` : ''}</span>;
}

export function Notice({ tone = 'info', children, onDismiss }: { tone?: 'info' | 'error' | 'ok'; children: ReactNode; onDismiss?: () => void }) {
  return <div className={`jr-notice jr-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    <span>{children}</span>
    {onDismiss && <button type="button" className="jr-icon-btn" aria-label="关闭提示" onClick={onDismiss}><X size={14} aria-hidden="true" /></button>}
  </div>;
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  className?: string;
  /** Optional `data-testid` on the native <dialog>. */
  testId?: string;
  children: ReactNode;
}

const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

/**
 * Native modal <dialog>: top layer, inert page, Esc and focus return are provided by the browser.
 * `closedby="any"` adds light dismiss; a pointer-position fallback covers browsers without it.
 */
export function Modal({ open, onClose, labelledBy, className = '', testId, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const handleClose = () => closeRef.current();
    dialog.addEventListener('close', handleClose);
    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    };
    const down = (event: PointerEvent) => { pressedOutside = outside(event); };
    const up = (event: PointerEvent) => { if (pressedOutside && outside(event)) dialog.close(); };
    if (!supportsClosedBy) {
      dialog.addEventListener('pointerdown', down);
      dialog.addEventListener('pointerup', up);
    }
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', down);
      dialog.removeEventListener('pointerup', up);
    };
  }, []);

  return <dialog ref={ref} className={`jr-dialog ${className}`} aria-labelledby={labelledBy} data-testid={testId} {...({ closedby: 'any' } as Record<string, string>)}>
    {open && children}
  </dialog>;
}

export function CloseButton({ onClick, label = '关闭' }: { onClick: () => void; label?: string }) {
  return <button type="button" className="jr-icon-btn" aria-label={label} title={label} onClick={onClick}><X size={18} aria-hidden="true" /></button>;
}
