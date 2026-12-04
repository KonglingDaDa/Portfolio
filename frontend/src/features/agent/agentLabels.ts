import type {
  AgentDataSource, AgentDirection, AgentMarketState, AgentOrderType, AgentRunState, AgentStance, AgentTraceAnswer, AgentTracePhase,
} from '../../contracts/types';

/* Display vocabulary of the chart agent. Neutral, school-agnostic structure terms only. */

export const STANCE_LABEL: Record<AgentStance, string> = { CONSERVATIVE: '保守', BALANCED: '均衡', AGGRESSIVE: '激进', EXTREME: '极度激进' };
export const STANCES = Object.keys(STANCE_LABEL) as AgentStance[];

export const SOURCE_LABEL: Record<AgentDataSource, string> = { PUBLIC: '公开实时', LOCAL: '本地缓存' };

export const BAR_COUNTS = [50, 100, 200] as const;

export const DIRECTION_LABEL: Record<AgentDirection, string> = { bullish: '看多', bearish: '看空', neutral: '中性' };

export const MARKET_STATE_LABEL: Record<AgentMarketState, string> = {
  strong_trend: '强趋势', tight_channel: '窄通道', normal_channel: '常规通道', broad_channel: '宽通道',
  trending_range: '趋势型区间', trading_range: '交易区间', tight_congestion: '窄幅盘整', high_vol_spike: '高波动尖峰', unknown: '未知',
};

export const ORDER_TYPE_LABEL: Record<AgentOrderType, string> = { LIMIT: '限价单', STOP: '突破单', MARKET: '市价单', NO_ORDER: '观望不下单' };

export const RUN_STATE_LABEL: Record<AgentRunState, string> = {
  PENDING: '排队中', STAGE1_RUNNING: '阶段一诊断中', ROUTING: '挂载上下文', STAGE2_RUNNING: '阶段二决策中',
  DONE: '已完成', ERROR: '失败', CANCELLED: '已取消',
};

export const PHASE_LABEL: Record<AgentTracePhase, string> = { GATE: '阶段一 · 闸门', STRATEGY: '阶段二 · 策略' };

export const TERMINAL_LABEL = { trade: '执行挂单', wait: '观望等待', reject: '放弃本次' } as const;

export const RUNNING_STATES: ReadonlySet<AgentRunState> = new Set(['PENDING', 'STAGE1_RUNNING', 'ROUTING', 'STAGE2_RUNNING']);
export const isRunning = (state: AgentRunState | null | undefined) => state != null && RUNNING_STATES.has(state);

/** Which side of a binary node the taken path leaves on: 是 / 通过 → right, 否 → left, the rest straight down. */
export function answerSide(answer: AgentTraceAnswer, passed: boolean): -1 | 0 | 1 {
  if (answer === '是') return 1;
  if (answer === '否') return -1;
  if (answer === '中性' || answer === '不适用') return 0;
  return passed ? 1 : -1;
}

/** Percent 0..100 from a model score given either as 0..1 or 0..100; null stays null. */
export function asPercent(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const pct = value <= 1 && value >= 0 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
}
