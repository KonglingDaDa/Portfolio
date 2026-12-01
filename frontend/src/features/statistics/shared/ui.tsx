import { AlertTriangle, ArrowDownRight, ArrowUpRight, Inbox, Loader2, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { InfoTip } from '../../../components/ui/InfoTip';
import { AsciiStandby } from '../../../components/ascii/AsciiStandby';
import type { Direction, Grade, PlanAdherence, TradeStyle } from '../../../contracts/types';
import { adherenceLabel, directionLabel } from './labels';

/** `tone` marks long / buy (positive) and short / sell (negative) segments: solid green or red when selected. */
export type SegmentTone = 'positive' | 'negative';

export function Segmented<T extends string | number>({ label, value, options, onChange, size = 'md' }: {
  label: string; value: T; options: readonly { value: T; label: ReactNode; title?: string; tone?: SegmentTone }[]; onChange: (value: T) => void; size?: 'sm' | 'md';
}) {
  return (
    <fieldset className={`ix-seg ix-seg-${size}`} aria-label={label}>
      {options.map((option) => <button key={String(option.value)} type="button" aria-pressed={option.value === value}
        title={option.title} data-tone={option.tone} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </fieldset>
  );
}

export function GradeBadge({ grade, size = 'md' }: { grade: Grade; size?: 'sm' | 'md' }) {
  if (grade === 'NONE') return <span className={`ix-grade ix-grade-none ix-grade-${size}`} title="未评级">–</span>;
  return <span className={`ix-grade ix-grade-${grade.toLowerCase()} ix-grade-${size}`} title={`评级 ${grade}`}>{grade}</span>;
}

export function DirectionBadge({ direction }: { direction: Direction }) {
  const Icon = direction === 'LONG' ? ArrowUpRight : ArrowDownRight;
  return <span className={`ix-pill ix-dir-${direction.toLowerCase()}`}><Icon size={13} aria-hidden="true" />{directionLabel[direction]}</span>;
}
export function StyleBadge({ style }: { style: TradeStyle }) {
  return <span className={`ix-pill ix-style-${style.toLowerCase()}`}>{style}</span>;
}
export function AdherenceBadge({ value }: { value: PlanAdherence }) {
  return <span className={`ix-pill ix-adh-${value.toLowerCase().replace('_', '-')}`}>{adherenceLabel[value]}</span>;
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="ix-error" role="alert">
      <AlertTriangle size={16} aria-hidden="true" /><span>{message}</span>
      {onRetry && <button type="button" onClick={onRetry}><RotateCcw size={14} aria-hidden="true" />重试</button>}
    </div>
  );
}

export function Loading({ label = '正在读取…' }: { label?: string }) {
  return <p className="ix-loading" role="status"><Loader2 size={16} aria-hidden="true" className="ix-spin" />{label}</p>;
}

export function Empty({ title, children, action, art }: { title: string; children?: ReactNode; action?: ReactNode;
  /** An empty chart: show the ascii.rest standby candles instead of the inbox icon. */
  art?: boolean }) {
  return (
    <div className={`ix-empty${art ? ' ix-empty-art' : ''}`}>
      {art ? <AsciiStandby caption="ASCII · NO SERIES IN RANGE · STANDBY" seed={5} slots={16} height={10} />
        : <span className="ix-empty-icon"><Inbox size={20} aria-hidden="true" /></span>}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function PageHead({ title, description, actions, compact = false }: { title: string; description: string; actions?: ReactNode; compact?: boolean }) {
  return (
    <header className="ix-head">
      <div>
        <h1 id="page-title">{title}{compact && <InfoTip content={description} label={`${title}说明`} />}</h1>
        {!compact && <p className="ix-head-desc">{description}</p>}
      </div>
      {actions && <div className="ix-head-actions">{actions}</div>}
    </header>
  );
}
