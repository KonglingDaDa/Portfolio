import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import './datePopover.css';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function todayISO(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return /^\d{4}-\d{2}-\d{2}$/.test(parts) ? parts : new Date().toISOString().slice(0, 10);
}

function parseYM(iso: string): { y: number; m: number } {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (m) return { y: Number(m[1]), m: Number(m[2]) };
  const t = todayISO();
  return { y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)) };
}

function addMonths(y: number, m: number, delta: number): { y: number; m: number } {
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
}

/** Always 42 cells (6 fixed rows, Monday-first) so calendar height never jumps. */
function buildCalendarCells(y: number, m: number): { iso: string; day: number; outside: boolean }[] {
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const cursor = new Date(Date.UTC(y, m - 1, 1 - offset));
  const cells: { iso: string; day: number; outside: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const cy = cursor.getUTCFullYear();
    const cm = cursor.getUTCMonth() + 1;
    const cd = cursor.getUTCDate();
    cells.push({ iso: `${cy}-${pad2(cm)}-${pad2(cd)}`, day: cd, outside: cm !== m });
    cursor.setUTCDate(cd + 1);
  }
  return cells;
}

function usePopoverPosition(open: boolean, triggerRef: React.RefObject<HTMLElement | null>, popRef: React.RefObject<HTMLDivElement | null>, onClose: () => void) {
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  const place = useCallback(() => {
    const trig = triggerRef.current;
    const pop = popRef.current;
    if (!trig || !pop) return;
    const tr = trig.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const pad = 8;
    let left = tr.left;
    if (window.innerWidth <= 460) left = Math.round((window.innerWidth - pr.width) / 2);
    left = Math.max(pad, Math.min(left, window.innerWidth - pr.width - pad));
    let top = tr.bottom + 6;
    if (top + pr.height > window.innerHeight - pad && tr.top - pr.height - 6 >= pad) {
      top = tr.top - pr.height - 6;
    } else {
      top = Math.max(pad, Math.min(top, window.innerHeight - pr.height - pad));
    }
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [triggerRef, popRef]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', place);
    };
  }, [open, onClose, place, triggerRef, popRef]);

  return pos;
}

export function DateFieldPopover({
  value, onChange, label, placeholder = '选择日期', allowClear = false, pill = false, className = '',
}: {
  value: string; onChange: (next: string) => void; label: string; placeholder?: string; allowClear?: boolean; pill?: boolean; className?: string;
}) {
  const id = useId();
  const trigRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [ym, setYm] = useState(() => parseYM(value));
  const close = useCallback(() => setOpen(false), []);
  const pos = usePopoverPosition(open, trigRef, popRef, close);
  const today = todayISO();
  const cells = useMemo(() => buildCalendarCells(ym.y, ym.m), [ym.y, ym.m]);

  const toggle = () => {
    if (!open) setYm(parseYM(value));
    setOpen((v) => !v);
  };

  return (
    <>
      <span className={`dd-date-group${allowClear && value ? ' has-clear' : ''}`}>
        <button
          ref={trigRef}
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          className={`dd-date-trigger${pill ? ' is-pill' : ''}${className ? ` ${className}` : ''}`}
          onClick={toggle}
        >
          <Calendar size={15} strokeWidth={1.5} aria-hidden="true" />
          <span className={value ? undefined : 'is-placeholder'}>{value || placeholder}</span>
          {!(allowClear && value) && <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />}
        </button>
        {allowClear && value && (
          <button
            type="button"
            aria-label={`清空${label}`}
            className="dd-date-clear"
            onClick={() => { onChange(''); setOpen(false); }}
          >
            <X size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </span>
      {open && typeof document !== 'undefined' && createPortal(
        <div ref={popRef} id={id} role="dialog" aria-label={label} className="dd-date-pop" style={{ left: `${pos.left}px`, top: `${pos.top}px` }}>
          <div className="dd-date-nav">
            <button type="button" className="dd-date-step" aria-label="上个月" onClick={() => setYm((s) => addMonths(s.y, s.m, -1))}><ChevronLeft size={15} strokeWidth={1.5} /></button>
            <strong>{ym.y} 年 {pad2(ym.m)} 月</strong>
            <button type="button" className="dd-date-step" aria-label="下个月" onClick={() => setYm((s) => addMonths(s.y, s.m, 1))}><ChevronRight size={15} strokeWidth={1.5} /></button>
          </div>
          <div className="dd-date-weekdays" aria-hidden="true">{WEEKDAYS.map((w) => <span key={w}>{w}</span>)}</div>
          <div className="dd-date-grid">
            {cells.map((c) => (
              <button
                key={c.iso}
                type="button"
                className={`dd-date-cell${c.outside ? ' is-outside' : ''}${c.iso === value ? ' is-selected' : ''}${c.iso === today ? ' is-today' : ''}`}
                onClick={() => { onChange(c.iso); setOpen(false); }}
              >
                <span>{c.day}</span>
              </button>
            ))}
          </div>
          <div className="dd-date-foot">
            <button type="button" className="dd-date-link" onClick={() => { onChange(today); setOpen(false); }}>今天 ({today.slice(5)})</button>
            {allowClear && value && <button type="button" className="dd-date-link" onClick={() => { onChange(''); setOpen(false); }}>清空</button>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function MonthFieldPopover({
  value, onChange, label = '月份', pill = false, className = '',
}: {
  value: string; onChange: (next: string) => void; label?: string; pill?: boolean; className?: string;
}) {
  const id = useId();
  const trigRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => parseYM(value).y);
  const close = useCallback(() => setOpen(false), []);
  const pos = usePopoverPosition(open, trigRef, popRef, close);
  const thisMonth = todayISO().slice(0, 7);

  return (
    <>
      <button
        ref={trigRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={`dd-date-trigger${pill ? ' is-pill' : ''}${className ? ` ${className}` : ''}`}
        onClick={() => { if (!open) setYear(parseYM(value).y); setOpen((v) => !v); }}
      >
        <Calendar size={15} strokeWidth={1.5} aria-hidden="true" />
        <span>{value || thisMonth}</span>
        <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div ref={popRef} id={id} role="dialog" aria-label={label} className="dd-date-pop" style={{ left: `${pos.left}px`, top: `${pos.top}px` }}>
          <div className="dd-date-nav">
            <button type="button" className="dd-date-step" aria-label="上一年" onClick={() => setYear((y) => y - 1)}><ChevronLeft size={15} strokeWidth={1.5} /></button>
            <strong>{year} 年</strong>
            <button type="button" className="dd-date-step" aria-label="下一年" onClick={() => setYear((y) => y + 1)}><ChevronRight size={15} strokeWidth={1.5} /></button>
          </div>
          <div className="dd-month-grid">
            {Array.from({ length: 12 }, (_, i) => {
              const iso = `${year}-${pad2(i + 1)}`;
              return (
                <button
                  key={iso}
                  type="button"
                  className={`dd-month-btn${iso === value ? ' is-selected' : ''}`}
                  onClick={() => { onChange(iso); setOpen(false); }}
                >
                  {i + 1} 月
                </button>
              );
            })}
          </div>
          <div className="dd-date-foot">
            <button type="button" className="dd-date-link" onClick={() => { onChange(thisMonth); setOpen(false); }}>本月 ({thisMonth})</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export function DateRangePopover({
  from, to, onChange, label = '日期区间', placeholder = '全部日期', allowClear = true, pill = false, className = '',
}: {
  from: string; to: string; onChange: (next: { from: string; to: string }) => void;
  label?: string; placeholder?: string; allowClear?: boolean; pill?: boolean; className?: string;
}) {
  const id = useId();
  const trigRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [ym, setYm] = useState(() => parseYM(to || from));
  const [draft, setDraft] = useState<{ start: string; end: string }>({ start: from, end: to });
  const [hover, setHover] = useState<string | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const pos = usePopoverPosition(open, trigRef, popRef, close);
  const today = todayISO();
  const cells = useMemo(() => buildCalendarCells(ym.y, ym.m), [ym.y, ym.m]);

  const openMenu = () => {
    if (!open) {
      setDraft({ start: from, end: to });
      setYm(parseYM(to || from));
      setHover(null);
    }
    setOpen((v) => !v);
  };

  const pickDay = (iso: string) => {
    if (!draft.start || (draft.start && draft.end)) {
      setDraft({ start: iso, end: '' });
      return;
    }
    if (iso < draft.start) {
      setDraft({ start: iso, end: draft.start });
    } else {
      setDraft({ start: draft.start, end: iso });
    }
  };

  const previewEnd = draft.start && !draft.end && hover ? hover : draft.end;
  const lo = draft.start && previewEnd ? (draft.start <= previewEnd ? draft.start : previewEnd) : draft.start;
  const hi = draft.start && previewEnd ? (draft.start <= previewEnd ? previewEnd : draft.start) : '';
  const summary = from && to ? `${from} – ${to}` : from ? `${from} 起` : to ? `至 ${to}` : '';

  return (
    <>
      <span className={`dd-date-group${allowClear && summary ? ' has-clear' : ''}`}>
        <button
          ref={trigRef}
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          className={`dd-date-trigger${pill ? ' is-pill' : ''}${className ? ` ${className}` : ''}`}
          onClick={openMenu}
        >
          <Calendar size={15} strokeWidth={1.5} aria-hidden="true" />
          <span className={summary ? undefined : 'is-placeholder'}>{summary || placeholder}</span>
          {!(allowClear && summary) && <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />}
        </button>
        {allowClear && summary && (
          <button
            type="button"
            aria-label={`清空${label}`}
            className="dd-date-clear"
            onClick={() => { onChange({ from: '', to: '' }); setOpen(false); }}
          >
            <X size={12} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </span>
      {open && typeof document !== 'undefined' && createPortal(
        <div ref={popRef} id={id} role="dialog" aria-label={label} className="dd-date-pop" style={{ left: `${pos.left}px`, top: `${pos.top}px` }}>
          <div className="dd-date-nav">
            <button type="button" className="dd-date-step" aria-label="上个月" onClick={() => setYm((s) => addMonths(s.y, s.m, -1))}><ChevronLeft size={15} strokeWidth={1.5} /></button>
            <strong>{ym.y} 年 {pad2(ym.m)} 月</strong>
            <button type="button" className="dd-date-step" aria-label="下个月" onClick={() => setYm((s) => addMonths(s.y, s.m, 1))}><ChevronRight size={15} strokeWidth={1.5} /></button>
          </div>
          <div className="dd-date-weekdays" aria-hidden="true">{WEEKDAYS.map((w) => <span key={w}>{w}</span>)}</div>
          <div className="dd-date-grid">
            {cells.map((c) => {
              const isStart = Boolean(lo && c.iso === lo);
              const isEnd = Boolean(hi && c.iso === hi);
              const isCap = isStart || isEnd;
              const inBand = Boolean(lo && hi && c.iso > lo && c.iso < hi);
              const spanBand = Boolean(lo && hi && lo !== hi);
              const cls = [
                'dd-date-cell',
                c.outside ? 'is-outside' : '',
                inBand ? 'in-band' : '',
                spanBand && isStart ? 'is-band-start' : '',
                spanBand && isEnd ? 'is-band-end' : '',
                isCap ? 'is-cap' : '',
                c.iso === today ? 'is-today' : '',
              ].filter(Boolean).join(' ');
              return (
                <button
                  key={c.iso}
                  type="button"
                  className={cls}
                  onPointerEnter={() => setHover(c.iso)}
                  onPointerLeave={() => setHover(null)}
                  onClick={() => pickDay(c.iso)}
                >
                  <span>{c.day}</span>
                </button>
              );
            })}
          </div>
          <div className="dd-date-foot">
            <span>{draft.start ? `${draft.start}${draft.end ? ` – ${draft.end}` : ' → 点选结束日'}` : '点选起止日期'}</span>
            <span style={{ display: 'inline-flex', gap: '.35rem', alignItems: 'center' }}>
              {allowClear && (draft.start || draft.end) && (
                <button type="button" className="dd-date-link" onClick={() => { setDraft({ start: '', end: '' }); onChange({ from: '', to: '' }); setOpen(false); }}>清空</button>
              )}
              <button
                type="button"
                className="dd-date-apply"
                disabled={!draft.start}
                onClick={() => { onChange({ from: draft.start, to: draft.end || draft.start }); setOpen(false); }}
              >
                应用
              </button>
            </span>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
