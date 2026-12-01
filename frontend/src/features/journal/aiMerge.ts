import type {
  AIProvenanceEntry, DailyConclusion, DailyReviewInput, DiagnoseDayResponse, DiagnoseSection, ExecutionNote, Lesson, MarketPhase,
  ReflectionPrompt, ReviewItem,
} from '../../contracts/types';

/*
 * Non-destructive AI merge for the day review.
 *
 * ai_provenance keys are dot paths shared with the exporter / memory engine (W1):
 *   text fields   overview.grade_comment · overview.executive_summary · overview.edge_note · overview.danger_note
 *   list items    overview.market_phases.<i> · conclusion.worked_items.<i> · conclusion.didnt_items.<i> ·
 *                 conclusion.lessons.<i> · conclusion.reflection_prompts.<i> · conclusion.linked_pattern_i_ds.<i>
 *   exec notes    execution.notes.<i>
 * Each entry stores the hash of the content the AI wrote. Content is an "AI 草稿" while an unaccepted
 * entry's hash still matches it — the moment the reviewer edits it, the hash diverges and it is theirs.
 * List entries are matched by hash (not index) and re-keyed to current indices on normalization, so
 * deleting or reordering items never mislabels hand-written content. Hand-written content is never
 * overwritten: the AI value is surfaced as a suggestion instead.
 */

export type DraftState = 'pending' | 'none';
type Value = string | unknown[];
type Provenance = Record<string, AIProvenanceEntry>;

interface FieldSpec {
  key: string;
  label: string;
  section: DiagnoseSection;
  kind: 'text' | 'list';
  get: (input: DailyReviewInput) => Value;
  set: (input: DailyReviewInput, value: Value) => DailyReviewInput;
  ai: (output: DiagnoseDayResponse) => Value;
}

const isEmpty = (value: Value) => (typeof value === 'string' ? value.trim() === '' : value.length === 0);

/** Stable JSON (sorted object keys) so equality never depends on server key order. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** FNV-1a 32-bit over the stable JSON; enough to notice that a drafted field was edited. */
export function contentHash(value: unknown): string {
  const text = stableStringify(typeof value === 'string' ? value.trim() : value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/* ---------- structured 05 items (legacy what_worked / what_didnt strings stay readable) ---------- */

export function workedItems(conclusion: DailyConclusion): ReviewItem[] {
  if (conclusion.worked_items?.length) return conclusion.worked_items;
  return (conclusion.what_worked ?? []).map((title) => ({ title, detail: '' }));
}
export function didntItems(conclusion: DailyConclusion): ReviewItem[] {
  if (conclusion.didnt_items?.length) return conclusion.didnt_items;
  return (conclusion.what_didnt ?? []).map((title) => ({ title, detail: '' }));
}
/** Writes structured items and keeps the legacy title lists in sync for older exports. */
export function withItems(conclusion: DailyConclusion, which: 'worked' | 'didnt', items: ReviewItem[]): DailyConclusion {
  return which === 'worked'
    ? { ...conclusion, worked_items: items, what_worked: items.map((item) => item.title) }
    : { ...conclusion, didnt_items: items, what_didnt: items.map((item) => item.title) };
}

const overviewText = (field: 'grade_comment' | 'executive_summary' | 'edge_note' | 'danger_note', label: string): FieldSpec => ({
  key: `overview.${field}`, label, section: 'OVERVIEW_CONCLUSION', kind: 'text',
  get: (input) => input.overview[field],
  set: (input, value) => ({ ...input, overview: { ...input.overview, [field]: value as string } }),
  ai: (output) => output[field] ?? '',
});

export const FIELDS: readonly FieldSpec[] = [
  overviewText('grade_comment', '评级点评'),
  overviewText('executive_summary', 'Executive Summary'),
  overviewText('edge_note', 'EDGE 今天的优势'),
  overviewText('danger_note', 'DANGER 今天的风险'),
  {
    kind: 'list', key: 'overview.market_phases', label: '盘面分阶段叙事', section: 'OVERVIEW_CONCLUSION',
    get: (input) => input.overview.market_phases,
    set: (input, value) => ({ ...input, overview: { ...input.overview, market_phases: value as MarketPhase[] } }),
    ai: (output) => (output.market_phases_insufficient_evidence ? [] : output.market_phases ?? []),
  },
  {
    kind: 'list', key: 'conclusion.worked_items', label: '值得继续复制', section: 'OVERVIEW_CONCLUSION',
    get: (input) => workedItems(input.conclusion),
    set: (input, value) => ({ ...input, conclusion: withItems(input.conclusion, 'worked', value as ReviewItem[]) }),
    ai: (output) => output.worked_items ?? [],
  },
  {
    kind: 'list', key: 'conclusion.didnt_items', label: '必须修正与漏水点', section: 'OVERVIEW_CONCLUSION',
    get: (input) => didntItems(input.conclusion),
    set: (input, value) => ({ ...input, conclusion: withItems(input.conclusion, 'didnt', value as ReviewItem[]) }),
    ai: (output) => output.didnt_items ?? [],
  },
  {
    kind: 'list', key: 'conclusion.lessons', label: 'Trading Lessons', section: 'OVERVIEW_CONCLUSION',
    get: (input) => input.conclusion.lessons,
    set: (input, value) => ({ ...input, conclusion: { ...input.conclusion, lessons: value as Lesson[] } }),
    ai: (output) => output.lessons ?? [],
  },
  {
    kind: 'list', key: 'conclusion.reflection_prompts', label: '今天值得想一想的事', section: 'OVERVIEW_CONCLUSION',
    get: (input) => input.conclusion.reflection_prompts ?? [],
    set: (input, value) => ({ ...input, conclusion: { ...input.conclusion, reflection_prompts: value as ReflectionPrompt[] } }),
    ai: (output) => output.reflection_prompts ?? [],
  },
  {
    kind: 'list', key: 'conclusion.linked_pattern_i_ds', label: '原书依据卡片', section: 'OVERVIEW_CONCLUSION',
    get: (input) => input.conclusion.linked_pattern_i_ds,
    set: (input, value) => ({ ...input, conclusion: { ...input.conclusion, linked_pattern_i_ds: value as string[] } }),
    ai: (output) => output.suggested_pattern_ids ?? [],
  },
];

const fieldByKey = new Map(FIELDS.map((field) => [field.key, field]));
const NOTES = 'execution.notes';
export const noteKeyAt = (index: number) => `${NOTES}.${index}`;
export const normCategory = (category: string) => category.trim().toLowerCase().replace(/\s+/g, ' ');

/** AI notes grouped by category (duplicates inside one response are joined, never duplicated). */
export function groupNotes(notes: readonly ExecutionNote[]): ExecutionNote[] {
  const grouped = new Map<string, ExecutionNote>();
  for (const note of notes) {
    if (!note.category.trim() || !note.comment.trim()) continue;
    const key = normCategory(note.category);
    const existing = grouped.get(key);
    if (existing) grouped.set(key, { ...existing, comment: `${existing.comment.trim()}\n${note.comment.trim()}`, ...(existing.trade_id || !note.trade_id ? {} : { trade_id: note.trade_id }) });
    else grouped.set(key, { ...note, category: note.category.trim(), comment: note.comment.trim() });
  }
  return [...grouped.values()];
}

/* ---------- provenance bookkeeping ---------- */

/** The only origin the frontend writes; the backend (memory engine, exporter) matches it exactly. */
const AI_ORIGIN = 'ai';
/** Pre-unification origin of AI-created execution notes; rewritten to AI_ORIGIN on normalization. */
const LEGACY_NEW_NOTE = 'ai-new';
/**
 * Execution notes the AI created (rather than filled), by run + content hash: discarding one removes the
 * whole note instead of blanking its comment. Session memory only, never persisted as an origin value.
 */
const createdNotes = new Set<string>();
const noteMark = (entry: AIProvenanceEntry) => `${entry.run_id}\u0000${entry.content_hash}`;
const isAI = (entry: AIProvenanceEntry | undefined) => Boolean(entry && (entry.origin === AI_ORIGIN || entry.origin === LEGACY_NEW_NOTE));
/** Rewrites a legacy origin to AI_ORIGIN, remembering that the note was AI-created. */
function canonicalEntry(entry: AIProvenanceEntry): AIProvenanceEntry {
  if (entry.origin !== LEGACY_NEW_NOTE) return entry;
  const next = { ...entry, origin: AI_ORIGIN };
  createdNotes.add(noteMark(next));
  return next;
}
const itemPath = /^(.+)\.(\d+)$/;
/** Items of a list path (or execution notes) and the hash that identifies each one. */
function itemsOf(input: DailyReviewInput, prefix: string): { hashes: string[] } | null {
  if (prefix === NOTES) return { hashes: input.execution.notes.map((note) => contentHash(note.comment)) };
  const field = fieldByKey.get(prefix);
  if (!field || field.kind !== 'list') return null;
  return { hashes: (field.get(input) as unknown[]).map(contentHash) };
}
const entriesUnder = (provenance: Provenance, prefix: string) => Object.entries(provenance).filter(([key]) => itemPath.exec(key)?.[1] === prefix);

/** Index of every list / note item that is still an unconfirmed AI draft. */
function pendingIndexes(input: DailyReviewInput, prefix: string): Set<number> {
  const items = itemsOf(input, prefix);
  const out = new Set<number>();
  if (!items) return out;
  const pendingHashes = new Map<string, number>();
  for (const [, entry] of entriesUnder(input.ai_provenance ?? {}, prefix)) {
    if (isAI(entry) && !entry.accepted) pendingHashes.set(entry.content_hash, (pendingHashes.get(entry.content_hash) ?? 0) + 1);
  }
  items.hashes.forEach((hash, index) => {
    const left = pendingHashes.get(hash) ?? 0;
    if (left > 0) { out.add(index); pendingHashes.set(hash, left - 1); }
  });
  return out;
}

/**
 * Re-keys list / note entries to the current item indices by content hash and drops entries whose
 * content was edited or removed (that content is hand-written now). Text entries survive only while
 * accepted or unedited.
 */
export function normalizeProvenance(input: DailyReviewInput): DailyReviewInput {
  const source = input.ai_provenance ?? {};
  const kept: Provenance = {};
  for (const field of FIELDS) {
    if (field.kind !== 'text') continue;
    const entry = source[field.key];
    const current = field.get(input) as string;
    if (entry && current.trim() && (entry.accepted || contentHash(current) === entry.content_hash)) kept[field.key] = canonicalEntry(entry);
  }
  for (const prefix of [...FIELDS.filter((field) => field.kind === 'list').map((field) => field.key), NOTES]) {
    const items = itemsOf(input, prefix);
    if (!items) continue;
    const pool = entriesUnder(source, prefix).map(([, entry]) => entry);
    items.hashes.forEach((hash, index) => {
      const at = pool.findIndex((entry) => entry.content_hash === hash);
      if (at < 0) return;
      const [entry] = pool.splice(at, 1);
      if (entry) kept[`${prefix}.${index}`] = canonicalEntry(entry);
    });
  }
  return { ...input, ai_provenance: kept };
}

export function draftState(input: DailyReviewInput, key: string): DraftState {
  const field = fieldByKey.get(key);
  if (field?.kind === 'text') {
    const entry = input.ai_provenance?.[key];
    const current = field.get(input) as string;
    return isAI(entry) && entry && !entry.accepted && current.trim() && contentHash(current) === entry.content_hash ? 'pending' : 'none';
  }
  if (field?.kind === 'list') return pendingIndexes(input, key).size > 0 ? 'pending' : 'none';
  const path = itemPath.exec(key);
  if (path?.[1] === NOTES) return pendingIndexes(input, NOTES).has(Number(path[2])) ? 'pending' : 'none';
  return 'none';
}

/** Every unconfirmed AI unit as a current dot path (text field, list item or execution note). */
export function pendingKeys(input: DailyReviewInput): string[] {
  const keys: string[] = [];
  for (const field of FIELDS) {
    if (field.kind === 'text') { if (draftState(input, field.key) === 'pending') keys.push(field.key); continue; }
    for (const index of pendingIndexes(input, field.key)) keys.push(`${field.key}.${index}`);
  }
  for (const index of pendingIndexes(input, NOTES)) keys.push(noteKeyAt(index));
  return keys;
}

export function sectionOfKey(key: string): DiagnoseSection {
  if (key.startsWith(NOTES)) return 'EXECUTION_DISCIPLINE';
  const base = fieldByKey.get(key) ? key : itemPath.exec(key)?.[1] ?? key;
  return fieldByKey.get(base)?.section ?? 'OVERVIEW_CONCLUSION';
}

const entryFor = (runId: string, value: unknown, accepted = false): AIProvenanceEntry =>
  ({ origin: AI_ORIGIN, run_id: runId, content_hash: contentHash(value), accepted });

/** A list is AI-owned (safe to replace) when it is empty or every item is still an unconfirmed draft. */
function listReplaceable(input: DailyReviewInput, field: FieldSpec) {
  const items = field.get(input) as unknown[];
  return items.length === 0 || pendingIndexes(input, field.key).size === items.length;
}
const withoutPrefix = (provenance: Provenance, prefix: string) =>
  Object.fromEntries(Object.entries(provenance).filter(([key]) => itemPath.exec(key)?.[1] !== prefix));

/** Fills blank (or still-unconfirmed AI) fields from one diagnosis; never touches hand-written content. */
export function mergeAI(input: DailyReviewInput, output: DiagnoseDayResponse, runId: string): DailyReviewInput {
  let next = normalizeProvenance(input);
  let provenance: Provenance = { ...(next.ai_provenance ?? {}) };
  for (const field of FIELDS) {
    const proposed = field.ai(output);
    if (isEmpty(proposed)) continue;
    if (field.kind === 'text') {
      if (!isEmpty(field.get(next)) && draftState(next, field.key) !== 'pending') continue;
      next = field.set(next, proposed);
      provenance[field.key] = entryFor(runId, proposed);
      continue;
    }
    if (!listReplaceable(next, field)) continue;
    next = field.set(next, proposed);
    provenance = withoutPrefix(provenance, field.key);
    (proposed as unknown[]).forEach((item, index) => { provenance[`${field.key}.${index}`] = entryFor(runId, item); });
  }
  const pendingNotes = pendingIndexes(next, NOTES);
  const notes = [...next.execution.notes];
  for (const note of groupNotes(output.execution_notes ?? [])) {
    const index = notes.findIndex((entry) => normCategory(entry.category) === normCategory(note.category));
    const existing = index >= 0 ? notes[index] : undefined;
    if (!existing) {
      const entry = entryFor(runId, note.comment);
      createdNotes.add(noteMark(entry));
      provenance[noteKeyAt(notes.length)] = entry;
      notes.push(note);
    } else if (!existing.comment.trim() || pendingNotes.has(index)) {
      const previous = provenance[noteKeyAt(index)];
      notes[index] = { ...existing, comment: note.comment, ...(existing.trade_id || !note.trade_id ? {} : { trade_id: note.trade_id }) };
      const entry = entryFor(runId, note.comment);
      if (previous && createdNotes.has(noteMark(previous))) createdNotes.add(noteMark(entry));
      provenance[noteKeyAt(index)] = entry;
    }
  }
  return { ...next, execution: { notes }, ai_provenance: provenance };
}

/** Confirms a text field, every pending item of a list, or one execution note. */
export function acceptKey(input: DailyReviewInput, key: string): DailyReviewInput {
  const next = normalizeProvenance(input);
  const provenance = { ...(next.ai_provenance ?? {}) };
  const field = fieldByKey.get(key);
  const targets = field?.kind === 'list' ? [...pendingIndexes(next, key)].map((index) => `${key}.${index}`) : [key];
  for (const target of targets) {
    const entry = provenance[target];
    if (entry) provenance[target] = { ...entry, accepted: true };
  }
  return { ...next, ai_provenance: provenance };
}

export function acceptAll(input: DailyReviewInput): DailyReviewInput {
  const next = normalizeProvenance(input);
  return { ...next, ai_provenance: Object.fromEntries(Object.entries(next.ai_provenance ?? {}).map(([key, entry]) => [key, isAI(entry) ? { ...entry, accepted: true } : entry])) };
}

/** Drops AI drafts: a text field goes blank, only the AI items of a list are removed, an AI-created note is removed. */
export function discardKey(input: DailyReviewInput, key: string): DailyReviewInput {
  const next = normalizeProvenance(input);
  const provenance = { ...(next.ai_provenance ?? {}) };
  const field = fieldByKey.get(key);
  if (field?.kind === 'text') {
    delete provenance[key];
    return field.set({ ...next, ai_provenance: provenance }, '');
  }
  if (field?.kind === 'list') {
    const drop = pendingIndexes(next, key);
    const kept = (field.get(next) as unknown[]).filter((_, index) => !drop.has(index));
    return normalizeProvenance(field.set(next, kept));
  }
  const path = itemPath.exec(key);
  if (path?.[1] !== NOTES) return next;
  const index = Number(path[2]);
  const entry = provenance[key];
  const notes = entry && createdNotes.has(noteMark(entry))
    ? next.execution.notes.filter((_, i) => i !== index)
    : next.execution.notes.map((note, i) => (i === index ? { ...note, comment: '' } : note));
  return normalizeProvenance({ ...next, execution: { notes } });
}

/** Before saving: normalized dot-path provenance only (edited AI content is hand-written now). */
export const pruneProvenance = normalizeProvenance;

/* ---------- suggestions for hand-written fields ---------- */

export interface Suggestion {
  /** Field key, or execution.notes.<i> for the note it targets. */
  key: string;
  label: string;
  kind: 'text' | 'list';
  value: Value;
  /** Set for execution-note suggestions. */
  noteIndex?: number;
  id: string;
}

const listItemKey = (item: unknown) => {
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    const text = record.title ?? record.question ?? record.category;
    if (typeof text === 'string') return text.trim().toLowerCase();
  }
  return stableStringify(item);
};

/** AI values that differ from hand-written content, newest output first, minus dismissed ones. */
export function deriveSuggestions(input: DailyReviewInput, outputs: readonly DiagnoseDayResponse[], dismissed: ReadonlySet<string>): Map<string, Suggestion> {
  const found = new Map<string, Suggestion>();
  const pendingNotes = pendingIndexes(input, NOTES);
  for (const output of [...outputs].reverse()) {
    for (const field of FIELDS) {
      if (found.has(field.key)) continue;
      const proposed = field.ai(output);
      if (isEmpty(proposed)) continue;
      const current = field.get(input);
      if (field.kind === 'text') {
        if (isEmpty(current) || draftState(input, field.key) === 'pending') continue;
        if ((current as string).includes((proposed as string).trim())) continue;
      } else {
        if (listReplaceable(input, field)) continue;
        const have = new Set((current as unknown[]).map(listItemKey));
        if ((proposed as unknown[]).every((item) => have.has(listItemKey(item)))) continue;
      }
      const id = `${field.key}:${contentHash(proposed)}`;
      if (dismissed.has(id)) continue;
      found.set(field.key, { key: field.key, label: field.label, kind: field.kind, value: proposed, id });
    }
    for (const note of groupNotes(output.execution_notes ?? [])) {
      const index = input.execution.notes.findIndex((entry) => normCategory(entry.category) === normCategory(note.category));
      const existing = index >= 0 ? input.execution.notes[index] : undefined;
      const key = noteKeyAt(index);
      if (!existing || found.has(key) || !existing.comment.trim() || pendingNotes.has(index)) continue;
      if (existing.comment.includes(note.comment.trim())) continue;
      const id = `${NOTES}:${normCategory(note.category)}:${contentHash(note.comment)}`;
      if (dismissed.has(id)) continue;
      found.set(key, { key, label: note.category, kind: 'text', value: note.comment, noteIndex: index, id });
    }
  }
  return found;
}

/** Applies a suggestion by explicit choice. Replaced / appended AI content is recorded as accepted. */
export function applySuggestion(input: DailyReviewInput, suggestion: Suggestion, mode: 'replace' | 'append', runId: string): DailyReviewInput {
  const next = normalizeProvenance(input);
  const provenance = { ...(next.ai_provenance ?? {}) };
  if (suggestion.noteIndex !== undefined) {
    const index = suggestion.noteIndex;
    const comment = (suggestion.value as string).trim();
    const notes = next.execution.notes.map((note, i) => (i === index
      ? { ...note, comment: mode === 'append' ? `${note.comment.trim()}\n${comment}` : comment } : note));
    if (mode === 'replace') provenance[noteKeyAt(index)] = entryFor(runId, comment, true);
    else delete provenance[noteKeyAt(index)];
    return { ...next, execution: { notes }, ai_provenance: provenance };
  }
  const field = fieldByKey.get(suggestion.key);
  if (!field) return next;
  const current = field.get(next);
  if (field.kind === 'text') {
    const value = mode === 'append' ? `${(current as string).trim()}\n\n${(suggestion.value as string).trim()}` : (suggestion.value as string);
    if (mode === 'replace') provenance[field.key] = entryFor(runId, value, true);
    else delete provenance[field.key];
    return field.set({ ...next, ai_provenance: provenance }, value);
  }
  const have = new Set((current as unknown[]).map(listItemKey));
  const incoming = (suggestion.value as unknown[]).filter((item) => mode === 'replace' || !have.has(listItemKey(item)));
  const value = mode === 'append' ? [...(current as unknown[]), ...incoming] : incoming;
  const base = mode === 'replace' ? withoutPrefix(provenance, field.key) : provenance;
  const offset = mode === 'append' ? (current as unknown[]).length : 0;
  incoming.forEach((item, index) => { base[`${field.key}.${offset + index}`] = entryFor(runId, item, true); });
  return field.set({ ...next, ai_provenance: base }, value);
}

/** True when an output still has something to fill into blank fields of `input`. */
export function canFill(input: DailyReviewInput, output: DiagnoseDayResponse) {
  if (FIELDS.some((field) => !isEmpty(field.ai(output)) && isEmpty(field.get(input)))) return true;
  return groupNotes(output.execution_notes ?? []).some((note) => {
    const existing = input.execution.notes.find((entry) => normCategory(entry.category) === normCategory(note.category));
    return !existing || !existing.comment.trim();
  });
}
