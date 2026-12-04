import type { CloseOutcome, Decimal } from '../../contracts/types';

/*
 * Five-option close outcome (schema v4). Mirrors contracts.ClassifyCloseOutcome on the backend and is the only
 * place the frontend decides whether a trade counts as a win, a loss or a breakeven:
 *   TAKE_PROFIT / TRAIL_PROFIT → +1 · STOP_LOSS / TRAIL_LOSS → −1 · BREAKEVEN → 0 · "" → sign of the value.
 * Breakeven trades stay out of the win-rate denominator; the net amount is never changed by the label.
 */

export type MarkedCloseOutcome = Exclude<CloseOutcome, ''>;

export const CLOSE_OUTCOMES: readonly MarkedCloseOutcome[] = ['TAKE_PROFIT', 'TRAIL_PROFIT', 'TRAIL_LOSS', 'STOP_LOSS', 'BREAKEVEN'];

export const CLOSE_OUTCOME_LABEL: Record<MarkedCloseOutcome, string> = {
  TAKE_PROFIT: '止盈', TRAIL_PROFIT: '推盈', TRAIL_LOSS: '推损', STOP_LOSS: '止损', BREAKEVEN: '推保',
};

/** Short tooltip per option: what the label means for the statistics. */
export const CLOSE_OUTCOME_HINT: Record<MarkedCloseOutcome, string> = {
  TAKE_PROFIT: '打到目标价离场 · 计入盈利',
  TRAIL_PROFIT: '移动止损锁定利润后离场 · 计入盈利',
  TRAIL_LOSS: '移动止损被打掉但未锁住利润 · 计入亏损',
  STOP_LOSS: '初始止损离场 · 计入亏损',
  BREAKEVEN: '推到保本离场 · 计为平保，不进胜率分母、不累加连亏',
};

export function isCloseOutcome(value: unknown): value is CloseOutcome {
  return value === '' || (typeof value === 'string' && (CLOSE_OUTCOMES as readonly string[]).includes(value));
}

export function closeOutcomeText(value: CloseOutcome | null | undefined, empty = '未标记'): string {
  return value ? CLOSE_OUTCOME_LABEL[value] : empty;
}

/** Canonical win / loss / breakeven class. `valueSign` is the sign of the trade's net P&L or R (used only when unset). */
export function classifyCloseOutcome(outcome: CloseOutcome | null | undefined, valueSign: number): -1 | 0 | 1 {
  switch (outcome) {
    case 'TAKE_PROFIT': case 'TRAIL_PROFIT': return 1;
    case 'STOP_LOSS': case 'TRAIL_LOSS': return -1;
    case 'BREAKEVEN': return 0;
    default:
      if (valueSign > 0) return 1;
      return valueSign < 0 ? -1 : 0;
  }
}

/** Sign of a decimal string without float parsing ("-0.00" → 0); null / unparsable → 0. */
export function decimalTextSign(value: Decimal | null | undefined): -1 | 0 | 1 {
  if (value == null) return 0;
  const text = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return 0;
  if (!/[1-9]/.test(text)) return 0;
  return text.startsWith('-') ? -1 : 1;
}

export interface OutcomeTally { wins: number; losses: number; breakeven: number; decided: number }

/** Counts wins / losses / breakevens with the canonical rule; `decided` = wins + losses (the win-rate denominator). */
export function tallyCloseOutcomes(items: Iterable<{ outcome: CloseOutcome | null | undefined; sign: number }>): OutcomeTally {
  let wins = 0, losses = 0, breakeven = 0;
  for (const item of items) {
    const c = classifyCloseOutcome(item.outcome, item.sign);
    if (c > 0) wins += 1; else if (c < 0) losses += 1; else breakeven += 1;
  }
  return { wins, losses, breakeven, decided: wins + losses };
}
