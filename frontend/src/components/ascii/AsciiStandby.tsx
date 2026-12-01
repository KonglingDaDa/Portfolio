import type { CSSProperties } from 'react';
import { Ascii } from './Ascii';
import * as candlesticks from './pieces/candlesticks';

/**
 * A 5-minute price-action standby picture (ascii.rest candlesticks) for empty chart slots.
 * The candles are synthetic and carry no price numbers; the caption says so.
 */
export function AsciiStandby({ caption = 'ASCII · 5M PA FEED STANDBY', seed = 3, slots = 14, height = 12, className, decorative = false }: {
  caption?: string; seed?: number; slots?: number; height?: number; className?: string;
  /** Inside a button or labelled control: hide the art from assistive tech; the control names itself. */
  decorative?: boolean;
}) {
  return (
    // The frame is slots × 4 + 7 cells wide; CSS sizes the glyphs so it always fits the slot.
    <span className={`ascii-standby${className ? ` ${className}` : ''}`} style={{ '--ascii-cols': slots * 4 + 7 } as CSSProperties}>
      <Ascii piece={candlesticks} options={{ seed, slots, height }} {...(decorative ? {} : { label: '示意用 5 分钟 K 线字符动画（非真实行情）' })} />
      <span className="ascii-caption" aria-hidden={decorative || undefined}><i aria-hidden="true" />{caption}</span>
    </span>
  );
}
