/** Marker written by the entry form ahead of its pre-entry checklist; everything after it is owned by the entry page. */
export const CHECKLIST_MARKER = '<!-- entry-checklist -->';

export interface SplitNotes {
  /** Free-form 交易心得 the reviewer writes. */
  notes: string;
  /** Verbatim checklist tail (marker included); never edited by review UIs. */
  tail: string;
  checks: { label: string; done: boolean }[];
}

/** Splits notes_md into the free-form note and the entry checklist tail written by the entry form. */
export function splitTradeNotes(md: string): SplitNotes {
  const at = md.indexOf(CHECKLIST_MARKER);
  if (at < 0) return { notes: md.trim(), tail: '', checks: [] };
  const tail = md.slice(at);
  const checks = [...tail.matchAll(/^- \[( |x|X)\] (.+)$/gm)].map((m) => ({ label: m[2]?.trim() ?? '', done: m[1] !== ' ' }));
  return { notes: md.slice(0, at).trim(), tail, checks };
}

/** Recombines an edited free-form note with the untouched checklist tail. */
export function joinTradeNotes(notes: string, tail: string) {
  return `${notes.trim()}${tail ? `\n\n${tail}` : ''}`.trim();
}

/** notes_md with only its free-form part replaced. */
export function withFreeNotes(notesMd: string, notes: string) {
  return joinTradeNotes(notes, splitTradeNotes(notesMd).tail);
}
