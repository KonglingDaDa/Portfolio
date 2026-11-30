import type { Grade, PlanAdherence, RedLineKey, WorkbookKind } from '../../contracts/types';
import { APIRequestError } from '../../contracts/api';

export const KIND_META: Record<WorkbookKind, { badge: string; label: string }> = {
  LIVE: { badge: 'LIVE', label: '实盘' },
  DRILL: { badge: 'DRILL', label: '专练' },
  SIM: { badge: 'SIM', label: '模拟' },
};

export const GRADES: readonly Grade[] = ['A', 'B', 'C', 'F', 'NONE'];

export const ADHERENCE_META: Record<PlanAdherence, { label: string; tone: string }> = {
  ON_PLAN: { label: '按计划', tone: 'plan-on' },
  PARTIAL: { label: '部分按计划', tone: 'plan-partial' },
  OFF_PLAN: { label: '没按计划', tone: 'plan-off' },
  UNRATED: { label: '免评', tone: 'plan-none' },
};

export type RedLineUnit = 'money' | 'qty' | 'pct' | 'count';

export const RED_LINE_META: Record<RedLineKey, { title: string; unit: RedLineUnit; suffix: string; rule: string }> = {
  max_daily_loss: { title: '当日最深净亏', unit: 'money', suffix: '', rule: '当日累计净亏触及上限立即停手；越线判 F。' },
  max_single_loss: { title: '单笔最大亏损', unit: 'money', suffix: '', rule: '任意一笔净亏超过上限判 F。' },
  max_position_qty: { title: '最大持仓', unit: 'qty', suffix: '手', rule: '同一笔交易任意时刻的净持仓手数（含加仓）不得超过上限。' },
  max_profit_drawback_pct: { title: '已实现盈利回撤', unit: 'pct', suffix: '%', rule: '当日已实现盈利自峰值回吐超过阈值即收工。' },
  max_consecutive_losses: { title: '连续亏损', unit: 'count', suffix: '笔', rule: '按平仓顺序连亏触及阈值即停手；连亏 2 笔先降仓。' },
  max_daily_trades: { title: '交易笔数', unit: 'count', suffix: '笔', rule: '当日开仓笔数超过上限判 F，防止过度交易。' },
};

export const COMMON_MISTAKES = [
  'Added to Loser / 亏损加仓',
  'Wrong Context / 环境错配',
  'Chased Entry / 追单入场',
  'Impulsive Reversal / 冲动反手',
  'Oversized / 仓位过重',
  'Moved Stop / 移动止损',
  'Early Exit / 过早离场',
  'No Setup / 无信号开仓',
  'Revenge Trade / 报复交易',
] as const;

export const MARKET_CYCLES = ['Breakout', 'Tight Channel', 'Broad Channel', 'Trading Range', 'Reversal'] as const;

export const SECTIONS = [
  { id: 'overview', no: '01', en: 'OVERVIEW', cn: '当天总览' },
  { id: 'key-trades', no: '02', en: 'KEY TRADES', cn: '关键交易' },
  { id: 'execution', no: '03', en: 'EXECUTION', cn: '交易执行' },
  { id: 'behavior', no: '04', en: 'BEHAVIOR', cn: '行为纪律' },
  { id: 'review', no: '05', en: 'REVIEW', cn: '复盘结论' },
  { id: 'scratchpad', no: '06', en: 'SCRATCHPAD', cn: '随手记' },
] as const;
export type SectionID = typeof SECTIONS[number]['id'];

/** Human-readable message for any API failure; 501 placeholders are called out explicitly. */
export function describeError(error: unknown, action = '操作'): string {
  if (error instanceof DOMException && error.name === 'AbortError') return '';
  if (error instanceof APIRequestError) {
    if (error.code === 'NOT_IMPLEMENTED') return `${action}暂未开放：后端该接口仍是占位实现（501），合入对应工作包后即可使用。`;
    if (error.code === 'AI_UNCONFIGURED') return 'AI 尚未配置：请在「设置与数据中心」填写 AI 接口地址、模型与 Key。';
    if (error.code === 'TIMEOUT') return `${action}超时，请稍后重试。`;
    return `${action}失败：${error.message}`;
  }
  return `${action}失败：${error instanceof Error ? error.message : '未知错误'}`;
}

export function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}
