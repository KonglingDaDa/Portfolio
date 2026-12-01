import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, Inbox, X, XCircle } from 'lucide-react';
import { AsciiStandby } from '../../components/ascii/AsciiStandby';
import { useStickyTableFit } from '../../components/ui/stickyTable';
import { InfoTip } from '../../components/ui/InfoTip';
import './stocks.css';

// Shared feature primitives for the stock section and the settings center.

export function PageHead({ title, description, actions, info }: { title: string; description?: string; actions?: ReactNode; info?: ReactNode }) {
  return (
    <header className="pf-head">
      <div>
        <h1 id="page-title">{title}{info && <InfoTip content={info} label={`${title}说明`} />}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="pf-actions">{actions}</div>}
    </header>
  );
}

type Tone = 'info' | 'warn' | 'error' | 'ok';
const toneIcon = { info: Info, warn: AlertTriangle, error: XCircle, ok: CheckCircle2 };

export function Notice({ tone, title, children, action }: { tone: Tone; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = toneIcon[tone];
  return (
    <div className={`pf-notice pf-notice--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={16} aria-hidden="true" />
      <div>{title && <strong>{title}</strong>}{title && children ? ' ' : null}{children}</div>
      {action}
    </div>
  );
}

export function Kpi({ label, value, sub, valueClass, title, info }: { label: ReactNode; value: ReactNode; sub?: ReactNode; valueClass?: string; title?: string | undefined; info?: ReactNode }) {
  return (
    <article className="pf-kpi" title={title}>
      <h2>{label}{info && <InfoTip content={info} />}</h2>
      <strong className={valueClass}>{value}</strong>
      {sub && <small>{sub}</small>}
    </article>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange, size }: {
  label: string; value: T; options: readonly { value: T; label: ReactNode; title?: string }[]; onChange: (value: T) => void; size?: 'sm';
}) {
  return (
    <div className={`pf-seg${size ? ` pf-seg--${size}` : ''}`} role="group" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" aria-pressed={o.value === value} title={o.title}
        onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

export function Empty({ title, children, art }: { title: string; children?: ReactNode;
  /** An empty chart: ascii.rest standby candles instead of the inbox icon. */
  art?: boolean }) {
  return (
    <div className="pf-empty">
      {art ? <AsciiStandby caption="ASCII · NAV SERIES STANDBY" seed={9} slots={16} height={10} /> : <Inbox size={26} aria-hidden="true" />}
      <strong>{title}</strong>
      {children}
    </div>
  );
}

export function Skeleton({ label = '正在加载…' }: { label?: string }) {
  return <div className="pf-skeleton" role="status" aria-label={label} />;
}

interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  size?: 'md' | 'lg';
  /** Light dismiss (click on backdrop). Forms with unsaved input should keep the default (Esc only). */
  lightDismiss?: boolean;
}

const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

/** Native modal dialog: top layer, inert page, Esc, and focus return come from the browser. */
export function Modal({ open, title, subtitle, onClose, children, size = 'md', lightDismiss = false }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
    // Light-dismiss fallback where `closedby` is unsupported (Safari).
    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
    };
    const down = (event: PointerEvent) => { pressedOutside = outside(event); };
    const up = (event: PointerEvent) => { if (pressedOutside && outside(event)) dialog.close(); };
    if (lightDismiss && !supportsClosedBy) {
      dialog.addEventListener('pointerdown', down);
      dialog.addEventListener('pointerup', up);
    }
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('pointerdown', down);
      dialog.removeEventListener('pointerup', up);
    };
  }, [lightDismiss]);

  const className = `pf-dialog${size === 'lg' ? ' pf-dialog--lg' : ''}`;
  return (
    <dialog ref={ref} className={className} aria-labelledby={titleId}
      {...({ closedby: lightDismiss ? 'any' : 'closerequest' } as Record<string, string>)}>
      {open && <>
        <header className="pf-dialog-head">
          <div><h1 id={titleId}>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
          <button type="button" className="pf-icon-btn" aria-label="关闭" onClick={() => ref.current?.close()}><X size={17} aria-hidden="true" /></button>
        </header>
        <div className="pf-dialog-body">{children}</div>
      </>}
    </dialog>
  );
}

/**
 * Keyboard-scrollable, labelled table region (sticky header lives in CSS). `sticky` marks a main list:
 * natural page height with a viewport-sticky header, horizontally scrollable only when it must be.
 */
export function TableRegion({ label, children, className, sticky = false }: { label: string; children: ReactNode; className?: string; sticky?: boolean }) {
  const fitRef = useStickyTableFit<HTMLDivElement>();
  return <div ref={sticky ? fitRef : undefined} className={`pf-table-wrap${sticky ? ' sticky-table' : ''}${className ? ` ${className}` : ''}`}
    role="region" aria-label={label} tabIndex={0}>{children}</div>;
}

const prefersReduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * In-place disclosure (D10): `grid-template-rows: 0fr → 1fr` over 220ms. Children mount on open
 * and unmount after the collapse transition, so heavy dossier charts only exist while visible.
 */
export function Reveal({ open, id, className, children, onClosed }: {
  open: boolean; id?: string; className?: string; children: ReactNode; onClosed?: () => void;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open && prefersReduced());
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (open) {
      setMounted(true);
      if (prefersReduced()) { setExpanded(true); return; }
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setExpanded(true)));
      return () => cancelAnimationFrame(frame);
    }
    setExpanded(false);
    if (prefersReduced()) { setMounted(false); closed.current?.(); return; }
    const timer = window.setTimeout(() => { setMounted(false); closed.current?.(); }, 240);
    return () => window.clearTimeout(timer);
  }, [open]);
  if (!mounted) return null;
  return (
    <div id={id} className={`pf-reveal${className ? ` ${className}` : ''}`} data-open={expanded ? 'true' : 'false'}>
      <div className="pf-reveal-inner">{children}</div>
    </div>
  );
}


/** Triggers a browser download for a Blob without leaking object URLs. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
