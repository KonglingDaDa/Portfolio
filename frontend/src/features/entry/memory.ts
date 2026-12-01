// Entry-page conveniences persisted per browser: the last workbook / symbol / zone / mode and recent symbols.
import type { TradeMode } from '../../contracts/types';

const prefsKey = 'portfolio.entry.prefs';
const recentKey = 'portfolio.entry.recent-symbols';
export const FAVORITE_SYMBOLS = ['MES', 'MNQ', 'GC', 'MGC', 'ES', 'NQ'] as const;

export interface EntryMemory { workbookId?: string; symbol?: string; zone?: string; mode?: TradeMode }

/** Raw localStorage text, or null when absent or storage is disabled. */
function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    // SAFETY: narrowed to a non-null, non-array object; every field is re-validated by the caller.
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function parseStrings(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
  } catch {
    return [];
  }
}

export function readEntryMemory(): EntryMemory {
  const record = parseRecord(readRaw(prefsKey));
  if (!record) return {};
  const out: EntryMemory = {};
  if (typeof record.workbookId === 'string' && record.workbookId) out.workbookId = record.workbookId;
  if (typeof record.symbol === 'string' && /^[A-Z0-9._/-]{1,24}$/.test(record.symbol)) out.symbol = record.symbol;
  if (typeof record.zone === 'string' && record.zone) out.zone = record.zone;
  if (record.mode === 'QUICK' || record.mode === 'EXECUTIONS') out.mode = record.mode;
  return out;
}

export function readRecentSymbols(): string[] {
  return parseStrings(readRaw(recentKey)).slice(0, 4);
}

/** Records a successful save: remembered defaults plus the most-recent-first symbol list (max 4). */
export function rememberEntry(memory: Required<EntryMemory>, savedSymbols: readonly string[]) {
  try {
    localStorage.setItem(prefsKey, JSON.stringify(memory));
    const recent = [...new Set([...savedSymbols, ...readRecentSymbols()])].slice(0, 4);
    localStorage.setItem(recentKey, JSON.stringify(recent));
  } catch {
    // Storage may be disabled (private mode); the form still works with built-in defaults.
  }
}

const wallPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
/** Shifts a "YYYY-MM-DDTHH:mm[:ss]" wall-clock value by whole minutes (zone-independent arithmetic). */
export function shiftWall(local: string, minutes: number): string {
  const m = wallPattern.exec(local);
  if (!m) return local;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? '0')) + minutes * 60_000;
  return new Date(at).toISOString().slice(0, 19);
}
