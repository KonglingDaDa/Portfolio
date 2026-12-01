/*
 * <Ascii>: an ascii piece in React.
 * Vendored from ascii.rest by @bas3line (https://github.com/bas3line/ascii), MIT licensed — see ./LICENSE.
 * Portfolio keeps the text (<pre>) renderer only; the art takes the element's
 * colour and font size, so CSS tokens decide how it looks in either theme.
 */
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { mount } from './mount';
import type { MountOptions } from './mount';
import type { Piece } from './types';

export interface AsciiProps {
  piece: Piece;
  /** The piece's option overrides, and `fps` to override its frame rate. */
  options?: MountOptions;
  /** What the picture shows, for screen readers; omit for decoration inside a control (aria-hidden). */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

export function Ascii({ piece, options, label, className, style }: AsciiProps) {
  const ref = useRef<HTMLElement>(null);
  // An inline options object is new every render; only a real change restarts the piece.
  const key = JSON.stringify(options ?? {});
  useEffect(() => {
    if (!ref.current) return undefined;
    return mount(ref.current, piece, JSON.parse(key) as MountOptions);
  }, [piece, key]);
  // A <span> (styled white-space: pre) so the art may sit inside phrasing content such as a button.
  return label
    ? <span ref={ref} role="img" aria-label={label} className={`ascii-art${className ? ` ${className}` : ''}`} style={style} />
    : <span ref={ref} aria-hidden="true" className={`ascii-art${className ? ` ${className}` : ''}`} style={style} />;
}
