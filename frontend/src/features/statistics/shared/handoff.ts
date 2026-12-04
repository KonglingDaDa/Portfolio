// One-shot page handoffs. The shell's navigate() only carries date/workbook, so richer
// intents (open History filtered to missing-R trades, open Entry to edit a trade) travel
// through sessionStorage. Targets peek during render/effects (StrictMode may run them twice)
// and clear once the intent has been applied.

import type { AnalyticsDimension, AnalyticsFilter, Workbook } from '../../../contracts/types';

export interface HistoryPreset { missingR?: boolean; dateFrom?: string; dateTo?: string; symbol?: string; batchId?: string }

const historyKey = 'portfolio.p4.history-preset';
const editKey = 'portfolio.p4.edit-trade';

export function setHistoryPreset(preset: HistoryPreset) { sessionStorage.setItem(historyKey, JSON.stringify(preset)); }
export function clearHistoryPreset() { sessionStorage.removeItem(historyKey); }
export function peekHistoryPreset(): HistoryPreset | null {
  const raw = sessionStorage.getItem(historyKey);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>; // SAFETY: non-null object checked above; every field is re-validated below.
    const out: HistoryPreset = {};
    const read = (name: string) => {
      const v = record[name];
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    if (record.missingR === true) out.missingR = true;
    const from = read('dateFrom'); if (from) out.dateFrom = from;
    const to = read('dateTo'); if (to) out.dateTo = to;
    const symbol = read('symbol'); if (symbol) out.symbol = symbol;
    const batch = read('batchId'); if (batch) out.batchId = batch;
    return out;
  } catch {
    return null;
  }
}

export function setEditTrade(id: string) { sessionStorage.setItem(editKey, id); }
export function peekEditTrade(): string | null { return sessionStorage.getItem(editKey); }
export function clearEditTrade() { sessionStorage.removeItem(editKey); }

/* ---- URL drill-down contract (#analytics / #entry → #history). Appended by T03. ---- */

/** History URL query keys, in the order the active-filter bar lists them. */
export const HISTORY_URL_KEYS = ['from', 'to', 'sym', 'dir', 'style', 'grade', 'adh', 'outcome', 'setup', 'mistake', 'cycle', 'session',
  'weekday', 'hold', 'tilt', 'excursion', 'missing_r', 'batch', 'q'] as const;
export type HistoryURLKey = typeof HISTORY_URL_KEYS[number];

/** The #history query key that filters each analytics dimension. */
export const historyParamByDimension: Record<AnalyticsDimension, HistoryURLKey> = {
  SYMBOL: 'sym', SESSION: 'session', WEEKDAY: 'weekday', MARKET_CYCLE: 'cycle', SETUP: 'setup',
  HOLD_DURATION: 'hold', DIRECTION: 'dir', ADHERENCE: 'adh', TRADE_STYLE: 'style', CLOSE_OUTCOME: 'outcome',
};

/** Analytics bucket → #history params. UNSET maps to the __UNSET__ sentinel; escaped literals pass through. */
export function bucketDrillParams(dimension: AnalyticsDimension, key: string): Record<string, string> {
  const value = key === 'UNSET' && (dimension === 'SETUP' || dimension === 'MARKET_CYCLE' || dimension === 'CLOSE_OUTCOME') ? '__UNSET__' : key;
  return { [historyParamByDimension[dimension]]: value };
}

/** Date range, symbol and direction of an analytics query, as #history params. */
export function analyticsDrillBase(filter: AnalyticsFilter): Record<string, string> {
  const out: Record<string, string> = {};
  if (filter.date_from) out.from = filter.date_from;
  if (filter.date_to) out.to = filter.date_to;
  if (filter.symbol) out.sym = filter.symbol;
  if (filter.direction) out.dir = filter.direction;
  return out;
}

/**
 * Analytics without a workbook merges LIVE workbooks included in stats; #history without one lists every
 * workbook. Pin the drill to that single LIVE workbook when there is exactly one, so counts agree.
 */
export function drillWorkbook(workbooks: readonly Workbook[], selected: string | null): string | null {
  if (selected) return selected;
  const live = workbooks.filter((w) => w.kind === 'LIVE' && w.include_in_stats && !w.is_archived);
  return live.length === 1 ? live[0]?.id ?? null : null;
}

/* ---- #agent → #entry pending-order draft (one-shot, never auto-submitted). ---- */

export interface AgentEntryDraft {
  symbol: string;
  direction: 'LONG' | 'SHORT';
  /** Decimal strings; omitted when privacy mode was on at hand-off time. */
  entry?: string; stop?: string; target?: string;
  /** Short provenance shown in the entry banner, e.g. "MES 5m · 限价单". */
  source: string;
}

const agentEntryKey = 'portfolio.agent.entry-draft';
const decimalText = /^-?\d+(?:\.\d+)?$/;

export function setAgentEntryDraft(draft: AgentEntryDraft) { sessionStorage.setItem(agentEntryKey, JSON.stringify(draft)); }
export function clearAgentEntryDraft() { sessionStorage.removeItem(agentEntryKey); }
/** Re-validates every field; anything malformed is dropped rather than typed into the form. */
export function peekAgentEntryDraft(): AgentEntryDraft | null {
  const raw = sessionStorage.getItem(agentEntryKey);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>; // SAFETY: non-null object checked above; fields re-validated below.
    const symbol = typeof record.symbol === 'string' ? record.symbol.trim().toUpperCase() : '';
    const direction = record.direction === 'LONG' || record.direction === 'SHORT' ? record.direction : null;
    if (!symbol || symbol.length > 32 || !direction) return null;
    const out: AgentEntryDraft = { symbol, direction, source: typeof record.source === 'string' ? record.source.slice(0, 80) : '' };
    for (const key of ['entry', 'stop', 'target'] as const) {
      const v = record[key];
      if (typeof v === 'string' && decimalText.test(v)) out[key] = v;
    }
    return out;
  } catch {
    return null;
  }
}
