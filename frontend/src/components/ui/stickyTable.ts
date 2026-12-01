import { useCallback, useRef } from 'react';

/**
 * Callback ref for a main list table's wrapper (`.sticky-table`). The page scrolls as a whole and the
 * table header sticks to the viewport; that only works while the wrapper is not a scroll container.
 * The wrapper is therefore measured against its direct `<table>` child and marked `data-fit="true"`
 * while the table fits (CSS: `overflow: clip`, rounded frame, viewport-sticky header) or
 * `data-fit="false"` when the table is genuinely wider (CSS: horizontal scroller). It re-measures
 * whenever the wrapper or the table resizes — viewport, sidebar / focus mode, loaded rows, long tags.
 * The attribute is written straight to the DOM so a resize never re-renders a large table.
 */
export function useStickyTableFit<T extends HTMLElement>() {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((wrap: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!wrap) return;
    const table = wrap.querySelector<HTMLTableElement>(':scope > table');
    const measure = () => {
      // Allow 1px tolerance for fractional-DPR / browser-zoom border rounding on width:100% tables.
      wrap.dataset.fit = String(!table || table.offsetWidth <= wrap.clientWidth + 1);
    };
    measure();
    const next = new ResizeObserver(measure);
    next.observe(wrap);
    if (table) next.observe(table);
    observer.current = next;
  }, []);
}
