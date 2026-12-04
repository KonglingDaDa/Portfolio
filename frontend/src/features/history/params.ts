import type { CloseOutcome, Direction, Grade, HistoryFilter, PlanAdherence, TradeStyle } from '../../contracts/types';
import { HISTORY_URL_KEYS } from '../statistics/shared/handoff';
import type { HistoryURLKey } from '../statistics/shared/handoff';
import { adherenceLabel, closeOutcomeLabel, directionLabel, excursionLabel, holdLabel, sessionName, tiltLabel, UNSET_FILTER, weekdayName } from '../statistics/shared/labels';

/** #history filter state. The URL query is its single source of truth. */
type HistoryFilterKey = HistoryURLKey | 'all_wb' | 'trade_id';
const filterKeys: readonly HistoryFilterKey[] = [...HISTORY_URL_KEYS, 'all_wb', 'trade_id'];
export type HistoryURLState = Record<HistoryFilterKey, string> & { expand: string };

const directions: readonly Direction[] = ['LONG', 'SHORT'];
const styles: readonly TradeStyle[] = ['SWING', 'SCALP'];
const grades: readonly Grade[] = ['A', 'B', 'C', 'F', 'NONE'];
const adherences: readonly PlanAdherence[] = ['ON_PLAN', 'PARTIAL', 'OFF_PLAN', 'UNRATED'];
const outcomes: readonly string[] = ['TAKE_PROFIT', 'TRAIL_PROFIT', 'TRAIL_LOSS', 'STOP_LOSS', 'BREAKEVEN', UNSET_FILTER];
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const validators: Partial<Record<HistoryFilterKey, (v: string) => boolean>> = {
  all_wb: (v) => v === '1',
  from: (v) => datePattern.test(v), to: (v) => datePattern.test(v),
  dir: (v) => (directions as readonly string[]).includes(v), style: (v) => (styles as readonly string[]).includes(v),
  grade: (v) => (grades as readonly string[]).includes(v), adh: (v) => (adherences as readonly string[]).includes(v), outcome: (v) => outcomes.includes(v),
  session: (v) => ['OPEN', 'MIDDAY', 'CLOSE', 'ETH'].includes(v), weekday: (v) => /^[0-6]$/.test(v),
  hold: (v) => Object.hasOwn(holdLabel, v), tilt: (v) => v === 'ON_PLAN' || v === 'OFF_PLAN',
  excursion: (v) => ['MAE_DEEP', 'GAVE_BACK', 'CLEAN'].includes(v), missing_r: (v) => v === '1' || v === 'true',
};

/** Parses the query; malformed values are reported (never silently sent to the API). */
export function parseHistorySearch(search: string): { state: HistoryURLState; invalid: string[] } {
  const params = new URLSearchParams(search);
  const state = { expand: params.get('expand')?.trim() ?? '' } as HistoryURLState; // SAFETY: every HistoryURLKey is assigned in the loop below.
  const invalid: string[] = [];
  for (const key of filterKeys) {
    const raw = params.get(key)?.trim() ?? '';
    const valid = !raw || (validators[key]?.(raw) ?? true);
    state[key] = valid ? raw : '';
    if (!valid) invalid.push(`${key}=${raw}`);
  }
  if (state.missing_r === 'true') state.missing_r = '1';
  return { state, invalid };
}

export function toHistoryFilter(state: HistoryURLState, workbookId: string | null, limit: number): HistoryFilter {
  const f: HistoryFilter = { limit };
  if (workbookId) f.workbook_id = workbookId;
  // Expansion only locates a detail row; it must never widen the list or summary scope.
  if (workbookId === null && state.all_wb !== '1' && !state.trade_id && !state.batch) f.stats_only = true;
  if (state.trade_id) f.trade_id = state.trade_id;
  if (state.q) f.q = state.q;
  if (state.from) f.date_from = state.from;
  if (state.to) f.date_to = state.to;
  if (state.sym) f.symbol = state.sym;
  if (state.dir) f.direction = state.dir as Direction; // SAFETY: validated against directions in parseHistorySearch.
  if (state.style) f.trade_style = state.style as TradeStyle; // SAFETY: validated against styles.
  if (state.grade) f.grade = state.grade as Grade; // SAFETY: validated against grades.
  if (state.adh) f.plan_adherence = state.adh as PlanAdherence; // SAFETY: validated against adherences.
  if (state.outcome) f.close_outcome = state.outcome;
  if (state.setup) f.setup_tag = state.setup;
  if (state.mistake) f.mistake_tag = state.mistake;
  if (state.cycle) f.market_cycle = state.cycle;
  if (state.session) f.session = state.session;
  if (state.weekday) f.weekday = Number(state.weekday);
  if (state.hold) f.hold_duration = state.hold;
  if (state.tilt) f.tilt = state.tilt;
  if (state.excursion) f.excursion = state.excursion;
  if (state.missing_r) f.missing_r = true;
  if (state.batch) f.import_batch_id = state.batch;
  return f;
}

const unset = (v: string) => (v === UNSET_FILTER ? '未填写' : v.startsWith('\\') ? v.slice(1) : v);

/** Human label of one active filter for the chip bar. */
export function filterChipLabel(key: HistoryFilterKey, value: string): { name: string; value: string } {
  switch (key) {
    case 'all_wb': return { name: '含模拟/演练表', value: '' };
    case 'trade_id': return { name: '指定交易', value };
    case 'from': return { name: '起', value };
    case 'to': return { name: '止', value };
    case 'sym': return { name: '品种', value };
    case 'dir': return { name: '方向', value: directionLabel[value as Direction] ?? value }; // SAFETY: lookup falls back to the raw value.
    case 'style': return { name: '风格', value };
    case 'grade': return { name: '评级', value: value === 'NONE' ? '未评级' : `${value} 级` };
    case 'adh': return { name: '执行度', value: adherenceLabel[value as PlanAdherence] ?? value }; // SAFETY: lookup falls back to the raw value.
    case 'outcome': return { name: '平仓结果', value: value === UNSET_FILTER ? '未标记' : (closeOutcomeLabel[value as Exclude<CloseOutcome, ''>] ?? value) };
    case 'setup': return { name: 'Setup', value: unset(value) };
    case 'mistake': return { name: '错误', value };
    case 'cycle': return { name: '市场周期', value: unset(value) };
    case 'session': return { name: '时段', value: sessionName(value) };
    case 'weekday': return { name: '星期', value: weekdayName(Number(value)) };
    case 'hold': return { name: '持仓', value: holdLabel[value] ?? value };
    case 'tilt': return { name: '纪律', value: tiltLabel[value] ?? value };
    case 'excursion': return { name: 'MAE/MFE', value: excursionLabel[value] ?? value };
    case 'missing_r': return { name: '仅缺 R 单', value: '' };
    case 'batch': return { name: 'CSV 批次', value: `#${value.slice(-6)}` };
    case 'q': return { name: '关键词', value };
  }
}

export const activeFilterKeys = (state: HistoryURLState) => filterKeys.filter((key) => state[key] !== '');

/** Patch that clears every history filter (keeps the workbook and date shell params). */
export const clearAllPatch = () => Object.fromEntries([...filterKeys, 'expand'].map((k) => [k, null])) as Record<string, null>;
