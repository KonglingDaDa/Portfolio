/*
 * Vocabulary of the v3 review attributes, aligned with #entry (W6): signal STRONG | AVERAGE | WEAK,
 * entry STOP | LIMIT | MARKET, open TREND | RANGE | REVERSAL | BREAKOUT. Values are stored verbatim;
 * unknown non-empty strings render as-is through optionLabel's fallback.
 */
export interface Option<T extends string | number = string> { value: T; label: string }

export const SIGNAL_BAR_OPTIONS: readonly Option[] = [
  { value: 'STRONG', label: '强信号 K' }, { value: 'AVERAGE', label: '一般' }, { value: 'WEAK', label: '弱信号 K' },
];
export const ENTRY_ORDER_OPTIONS: readonly Option[] = [
  { value: 'STOP', label: '突破挂单 Stop' }, { value: 'LIMIT', label: '限价 Limit' }, { value: 'MARKET', label: '市价 Market' },
];
export const OPEN_TYPE_OPTIONS: readonly Option[] = [
  { value: 'TREND', label: '趋势开盘' }, { value: 'RANGE', label: '震荡开盘' }, { value: 'REVERSAL', label: '反转开盘' }, { value: 'BREAKOUT', label: '突破开盘' },
];
/** ref_aligned is constrained to -1 / 0 / 1 in the ledger. */
export const REF_ALIGNED_OPTIONS: readonly Option<number>[] = [
  { value: 0, label: '未对照' }, { value: 1, label: '与外部参考一致' }, { value: -1, label: '与外部参考不一致' },
];

export function optionLabel<T extends string | number>(options: readonly Option<T>[], value: T | null | undefined, empty = '—') {
  if (value === null || value === undefined || value === '') return empty;
  return options.find((option) => option.value === value)?.label ?? String(value);
}

export const signalLabel = (value: string) => optionLabel(SIGNAL_BAR_OPTIONS, value);
export const entryOrderLabel = (value: string) => optionLabel(ENTRY_ORDER_OPTIONS, value);
export const openTypeLabel = (value: string) => optionLabel(OPEN_TYPE_OPTIONS, value);
export const refAlignedLabel = (value: number) => optionLabel(REF_ALIGNED_OPTIONS, value);

export const GRADE_TEXT = { A: 'A', B: 'B', C: 'C', F: 'F 违纪', NONE: '未评' } satisfies Record<string, string>;
export const ADHERENCE_TEXT = { ON_PLAN: '按计划', PARTIAL: '部分按计划', OFF_PLAN: '没按计划', UNRATED: '免评' } satisfies Record<string, string>;
