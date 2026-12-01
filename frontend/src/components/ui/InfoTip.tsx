import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import './infoTip.css';

export interface InfoTipProps {
  content: ReactNode;
  label?: string;
  className?: string;
  maxWidth?: number;
}

/**
 * Unified dark accessible tooltip (dashboard-design Wordless & Tooltip spec).
 * Opens on pointer hover and keyboard focus; closes on Escape, scroll, or resize; clamps inside viewport.
 */
export function InfoTip({ content, label = '查看口径与说明', className = '', maxWidth = 290 }: InfoTipProps) {
  const id = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);
  const close = useCallback(() => {
    cancelClose();
    setOpen(false);
  }, [cancelClose]);
  const show = useCallback(() => {
    cancelClose();
    setOpen(true);
  }, [cancelClose]);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(close, 110);
  }, [cancelClose, close]);

  useEffect(() => cancelClose, [cancelClose]);

  const measure = useCallback(() => {
    const anchor = btnRef.current;
    const bubble = bubbleRef.current;
    if (!anchor || !bubble) return;
    const ar = anchor.getBoundingClientRect();
    const br = bubble.getBoundingClientRect();
    const pad = 8;
    const gap = 7;
    let left = ar.left + ar.width / 2 - br.width / 2;
    left = Math.max(pad, Math.min(left, window.innerWidth - br.width - pad));
    let top = ar.top - br.height - gap;
    if (top < pad) top = Math.min(window.innerHeight - br.height - pad, ar.bottom + gap);
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, []);

  useLayoutEffect(() => {
    if (open) measure();
  }, [open, content, measure]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const onScrollOrResize = () => close();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, close]);

  if (!content) return null;

  return (
    <span className={`dd-infotip-wrap${className ? ` ${className}` : ''}`}>
      <button
        ref={btnRef}
        type="button"
        className="dd-infotip-btn"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onPointerEnter={show}
        onPointerLeave={scheduleClose}
        onFocus={show}
        onBlur={(e) => { if (!bubbleRef.current?.contains(e.relatedTarget)) close(); }}
        onClick={(e) => { e.stopPropagation(); cancelClose(); setOpen((v) => !v); }}
      >
        <CircleHelp size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={bubbleRef}
          id={id}
          role="tooltip"
          tabIndex={-1}
          onPointerEnter={show}
          onPointerLeave={scheduleClose}
          onFocus={show}
          onBlur={(e) => {
            if (!bubbleRef.current?.contains(e.relatedTarget) && !btnRef.current?.contains(e.relatedTarget)) close();
          }}
          className="dd-infotip-bubble"
          style={{ left: `${pos.left}px`, top: `${pos.top}px`, maxInlineSize: `min(${maxWidth}px, calc(100vw - 16px))` }}
        >
          {content}
        </div>,
        document.body,
      )}
    </span>
  );
}
