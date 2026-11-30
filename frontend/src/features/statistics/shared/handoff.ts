// One-shot page handoffs. The shell's navigate() only carries date/workbook, so richer
// intents (open History filtered to missing-R trades, open Entry to edit a trade) travel
// through sessionStorage. Targets peek during render/effects (StrictMode may run them twice)
// and clear once the intent has been applied.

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
