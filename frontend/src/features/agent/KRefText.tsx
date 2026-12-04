import { Fragment, useMemo } from 'react';
import type { BarFocus } from './barRefs';
import { splitBarRefs } from './barRefs';
import { maskPrices } from './privacy';

export type FocusBars = (focus: BarFocus) => void;

interface Props { text: string; zen: boolean; onFocus?: FocusBars | null; className?: string; labelPrefix?: string }

/**
 * Model text with every K# reference as a chip that zooms the chart to those bars. The text is masked first and
 * parsed afterwards, so a chip never carries a price; the surrounding text is kept verbatim (textContent unchanged).
 */
export function KRefText({ text, zen, onFocus, className, labelPrefix = '在 K 线图上定位' }: Props) {
  const parts = useMemo(() => splitBarRefs(maskPrices(text, zen)), [text, zen]);
  return (
    <span className={className}>
      {parts.map((part, i) => {
        if (part.kind === 'text' || !onFocus) return <Fragment key={i}>{part.text}</Fragment>;
        return <button key={i} type="button" className="ag-kref" onClick={() => onFocus(part.focus)}
          aria-label={`${labelPrefix} ${part.focus.label}`} title={`${labelPrefix} ${part.focus.label}`}>{part.text}</button>;
      })}
    </span>
  );
}
