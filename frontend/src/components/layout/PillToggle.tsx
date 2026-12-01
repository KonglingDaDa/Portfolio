import type { ReactNode } from 'react';

/**
 * Binary topbar switch (unit R / $, theme light / dark). One button: the whole pill is the hit area and
 * every click flips the value, even a click on the glyph that is already active. Both glyphs stay
 * visible; the thumb slides under the active one. The accessible name states the current value and
 * what a click does, so the state is announced without aria-pressed on a changing label.
 */
export function PillToggle({ label, title, active, start, end, onToggle, disabled, busy }: {
  label: string; title: string; active: 'start' | 'end'; start: ReactNode; end: ReactNode;
  onToggle: () => void; disabled: boolean; busy: boolean;
}) {
  return (
    <button type="button" className="pill-toggle" data-active={active} aria-label={label} title={title}
      disabled={disabled} aria-busy={busy || undefined} onClick={onToggle}>
      <span aria-hidden="true" data-on={active === 'start' ? '' : undefined}>{start}</span>
      <span aria-hidden="true" data-on={active === 'end' ? '' : undefined}>{end}</span>
    </button>
  );
}
