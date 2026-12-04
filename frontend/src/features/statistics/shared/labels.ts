import type { AnalyticsDimension, CloseOutcome, Direction, Grade, PlanAdherence, TradeStyle } from '../../../contracts/types';

export const gradeLabel: Record<Grade, string> = { A: 'A', B: 'B', C: 'C', F: 'F', NONE: '—' };
export const directionLabel: Record<Direction, string> = { LONG: '做多', SHORT: '做空' };
export const styleLabel: Record<TradeStyle, string> = { SWING: 'SWING', SCALP: 'SCALP' };
export const adherenceLabel: Record<PlanAdherence, string> = { ON_PLAN: '按计划', PARTIAL: '部分按计划', OFF_PLAN: '没按计划', UNRATED: '免评' };
export const closeOutcomeLabel: Record<Exclude<CloseOutcome, ''>, string> = {
  TAKE_PROFIT: '止盈', TRAIL_PROFIT: '推盈', TRAIL_LOSS: '推损', STOP_LOSS: '止损', BREAKEVEN: '推保',
};

export const dimensionLabel: Record<AnalyticsDimension, string> = {
  SESSION: '美东时段', WEEKDAY: '星期', SYMBOL: '品种', MARKET_CYCLE: '市场周期', SETUP: 'Setup',
  HOLD_DURATION: '持仓时长', DIRECTION: '多空', TRADE_STYLE: '风格', ADHERENCE: '执行度', CLOSE_OUTCOME: '平仓结果',
};
export const dimensions = Object.keys(dimensionLabel) as AnalyticsDimension[];

const sessionLabel: Record<string, string> = { OPEN: '开盘 09:30–11:00', MIDDAY: '午盘 11:00–13:30', CLOSE: '尾盘 13:30–16:00', ETH: '盘外 ETH' };
const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function axisValueLabel(dimension: AnalyticsDimension, value: string): string {
  if (value === 'UNSET') return '未填写';
  switch (dimension) {
    case 'SESSION': return sessionLabel[value] ?? value;
    case 'WEEKDAY': return weekdays[Number(value)] ?? value;
    case 'DIRECTION': return directionLabel[value as Direction] ?? value;
    case 'ADHERENCE': return adherenceLabel[value as PlanAdherence] ?? value;
    case 'CLOSE_OUTCOME': return closeOutcomeLabel[value as Exclude<CloseOutcome, ''>] ?? value;
    default: return value;
  }
}

export const marketCycles = ['Breakout', 'Tight Channel', 'Broad Channel', 'Trading Range'] as const;
export const alwaysInOptions = ['Always In Long', 'Always In Short', 'Neutral'] as const;
export const commonSetups = ['H1', 'H2', 'L1', 'L2', 'Second Entry', 'Wedge', 'Double Top/Bottom', 'Failed Breakout',
  'Breakout Pullback', 'Final Flag', 'Major Trend Reversal', 'S/R Reversal', 'Opening Reversal', 'Prior H/L'] as const;
export const commonMistakes = ['Added to Loser', 'Wrong Context', 'Early Exit', 'Revenge Trade', 'Chasing', 'Oversized',
  'Moved Stop', 'Late Entry', 'No Stop'] as const;
export const mistakeHint: Record<string, string> = {
  'Added to Loser': '亏损加仓', 'Wrong Context': '环境错配', 'Early Exit': '过早离场', 'Revenge Trade': '报复交易',
  Chasing: '追单', Oversized: '仓位过重', 'Moved Stop': '移动止损', 'Late Entry': '入场过晚', 'No Stop': '未设止损',
};
export const preEntryChecklist = ['已确认 Always-In 方向与市场周期', '有明确的信号 K 与 Setup', '止损位置已定，单笔风险未超红线',
  '目标位 ≥ 1R 且有合理路径', '情绪平稳，非报复/追单'] as const;

/* ---- Drill-down vocabulary shared by #analytics and #history (appended by T03). ---- */

export const sessionOptions = ['OPEN', 'MIDDAY', 'CLOSE', 'ETH'] as const;
export const holdOptions = ['<5m', '5–15m', '15–30m', '30–60m', '60m+'] as const;
export const holdLabel: Record<string, string> = { '<5m': '< 5 分钟', '5–15m': '5–15 分钟', '15–30m': '15–30 分钟', '30–60m': '30–60 分钟', '60m+': '60 分钟以上' };
export const weekdayOptions = [1, 2, 3, 4, 5, 0, 6] as const;
export const weekdayName = (n: number) => weekdays[n] ?? String(n);
export const sessionName = (value: string) => sessionLabel[value] ?? value;
export const tiltLabel: Record<string, string> = { ON_PLAN: '守纪（按计划 / A·B·C 级）', OFF_PLAN: '违纪（F 级或没按计划）' };
export const excursionLabel: Record<string, string> = {
  MAE_DEEP: 'MAE ≥ 1R（扛过止损）', GAVE_BACK: '浮盈 ≥ 1R 后大幅回吐', CLEAN: '浮亏 < 0.5R 且盈利',
};
/** History sentinel for the analytics UNSET bucket (empty Setup / market cycle). */
export const UNSET_FILTER = '__UNSET__';

/** Analytics keys escape literal reserved names with one backslash; strip it for display only. */
export function decodeLabelKey(key: string) {
  const rest = key.startsWith('\\') ? key.slice(1) : null;
  return rest !== null && (rest === 'UNSET' || rest === UNSET_FILTER || rest.startsWith('\\')) ? rest : key;
}

/** Display name of an analytics bucket key (UNSET → 未填写, escaped literals unescaped). */
export function bucketLabel(dimension: AnalyticsDimension, key: string): string {
  if (key === 'UNSET' || key === UNSET_FILTER) return '未填写';
  const value = decodeLabelKey(key);
  if (dimension === 'HOLD_DURATION') return holdLabel[value] ?? value;
  return value === 'UNSET' ? value : axisValueLabel(dimension, value);
}
