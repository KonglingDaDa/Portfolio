import { describe, expect, it } from 'vitest';
import type { CloseOutcome, TradeAIDraft } from '../../contracts/types';
import { CLOSE_OUTCOMES, CLOSE_OUTCOME_LABEL, classifyCloseOutcome, decimalTextSign, isCloseOutcome, tallyCloseOutcomes } from './closeOutcome';
import { UNSET_OUTCOME, closeOutcomeMenuItems, placeMenu, stepMenuIndex } from './CloseOutcomePill';
import { REVIEW_KEY_LABEL, REVIEW_KEYS, buildDraftPatch, draftRows } from './review';
import type { ReviewSource } from './review';

describe('classifyCloseOutcome (single source of truth)', () => {
  it('maps the five explicit outcomes regardless of the value sign', () => {
    for (const s of [-1, 0, 1]) {
      expect(classifyCloseOutcome('TAKE_PROFIT', s)).toBe(1);
      expect(classifyCloseOutcome('TRAIL_PROFIT', s)).toBe(1);
      expect(classifyCloseOutcome('STOP_LOSS', s)).toBe(-1);
      expect(classifyCloseOutcome('TRAIL_LOSS', s)).toBe(-1);
      expect(classifyCloseOutcome('BREAKEVEN', s)).toBe(0);
    }
  });

  it('falls back to the sign of the value when unset', () => {
    expect(classifyCloseOutcome('', 12.5)).toBe(1);
    expect(classifyCloseOutcome('', -0.01)).toBe(-1);
    expect(classifyCloseOutcome('', 0)).toBe(0);
    expect(classifyCloseOutcome(null, -3)).toBe(-1);
  });

  it('keeps a fee-negative breakeven out of the win-rate denominator (spec scenario)', () => {
    const day: { outcome: CloseOutcome; net: string }[] = [
      { outcome: 'STOP_LOSS', net: '-100' }, { outcome: 'BREAKEVEN', net: '-3.40' }, { outcome: 'TRAIL_PROFIT', net: '200' },
    ];
    const tally = tallyCloseOutcomes(day.map((t) => ({ outcome: t.outcome, sign: decimalTextSign(t.net) })));
    expect(tally).toEqual({ wins: 1, losses: 1, breakeven: 1, decided: 2 });
    expect((tally.wins / tally.decided) * 100).toBe(50);
  });

  it('counts a slightly positive trail-loss as a loss and a trail-profit as a win', () => {
    expect(tallyCloseOutcomes([{ outcome: 'TRAIL_LOSS', sign: 1 }, { outcome: 'TRAIL_PROFIT', sign: -1 }]))
      .toEqual({ wins: 1, losses: 1, breakeven: 0, decided: 2 });
  });
});

describe('decimalTextSign', () => {
  it('reads signs from decimal strings without float rounding', () => {
    expect(decimalTextSign('0.0001')).toBe(1);
    expect(decimalTextSign('-0.00')).toBe(0);
    expect(decimalTextSign('-12')).toBe(-1);
    expect(decimalTextSign(null)).toBe(0);
    expect(decimalTextSign('abc')).toBe(0);
  });
});

describe('vocabulary and review wiring', () => {
  it('exposes the five fixed labels', () => {
    expect(CLOSE_OUTCOMES.map((v) => CLOSE_OUTCOME_LABEL[v])).toEqual(['止盈', '推盈', '推损', '止损', '推保']);
    expect(isCloseOutcome('')).toBe(true);
    expect(isCloseOutcome('WIN')).toBe(false);
  });

  const source = (patch: Partial<ReviewSource & { closed_at: string | null }> = {}): ReviewSource & { closed_at: string | null } => ({
    id: 't1', revision: 3, grade: 'NONE', plan_adherence: 'UNRATED', close_outcome: '', trade_style: 'SCALP', market_cycle: '', always_in: '',
    setup_tags: [], mistake_tags: [], signal_bar_quality: '', entry_order_type: '', open_type: '', ref_aligned: 0, notes_md: '',
    lesson_summary_md: '', closed_at: '2026-12-03T15:00:00Z', ...patch,
  });
  const draft = (patch: Partial<TradeAIDraft>): TradeAIDraft => ({ trade_id: 't1', evidence: '', insufficient_evidence: false, ...patch });

  it('registers close_outcome as a review key labelled 平仓结果', () => {
    expect(REVIEW_KEYS).toContain('close_outcome');
    expect(REVIEW_KEY_LABEL.close_outcome).toBe('平仓结果');
  });

  it('proposes and patches a close outcome only for closed trades and valid codes', () => {
    const rows = draftRows(draft({ close_outcome: 'BREAKEVEN' }), source());
    expect(rows.map((r) => [r.key, r.defaultAction])).toEqual([['close_outcome', 'apply']]);
    expect(buildDraftPatch(rows, {}, source())).toEqual({ close_outcome: 'BREAKEVEN' });
    expect(draftRows(draft({ close_outcome: 'BREAKEVEN' }), source({ closed_at: null }))).toEqual([]);
    expect(draftRows(draft({ close_outcome: 'WIN' as CloseOutcome }), source())).toEqual([]);
    // An existing hand-picked outcome is never overwritten by default.
    expect(draftRows(draft({ close_outcome: 'TAKE_PROFIT' }), source({ close_outcome: 'STOP_LOSS' }))[0]?.defaultAction).toBe('skip');
  });
});

describe('「单选」outcome menu model', () => {
  it('edit mode lists the five outcomes in fixed order; re-picking the checked one clears to ""', () => {
    const items = closeOutcomeMenuItems('edit', 'TRAIL_PROFIT');
    expect(items.map((i) => i.label)).toEqual(['止盈', '推盈', '推损', '止损', '推保']);
    expect(items.filter((i) => i.checked).map((i) => i.value)).toEqual(['TRAIL_PROFIT']);
    expect(items.find((i) => i.value === 'TRAIL_PROFIT')?.next).toBe('');
    expect(items.find((i) => i.value === 'STOP_LOSS')?.next).toBe('STOP_LOSS');
  });

  it('filter mode adds 未标记 (__UNSET__) under a divider, and a clear row only while filtered', () => {
    const idle = closeOutcomeMenuItems('filter', '');
    expect(idle.map((i) => i.value)).toEqual([...CLOSE_OUTCOMES, UNSET_OUTCOME]);
    expect(idle.at(-1)).toMatchObject({ label: '未标记', divider: true, checked: false });
    const filtered = closeOutcomeMenuItems('filter', UNSET_OUTCOME);
    expect(filtered.find((i) => i.value === UNSET_OUTCOME)?.checked).toBe(true);
    expect(filtered.at(-1)).toMatchObject({ kind: 'clear', next: '' });
  });

  it('roving focus wraps with arrows, jumps with Home / End and ignores other keys', () => {
    expect(stepMenuIndex('ArrowDown', 4, 5)).toBe(0);
    expect(stepMenuIndex('ArrowUp', 0, 5)).toBe(4);
    expect(stepMenuIndex('ArrowDown', -1, 5)).toBe(0);
    expect(stepMenuIndex('End', 1, 5)).toBe(4);
    expect(stepMenuIndex('Home', 3, 5)).toBe(0);
    expect(stepMenuIndex('a', 1, 5)).toBeNull();
    expect(stepMenuIndex('ArrowDown', 0, 0)).toBeNull();
  });

  it('places the menu below the trigger, flips above near the bottom edge and clamps to the viewport', () => {
    const vp = { width: 1000, height: 800 }, menu = { width: 150, height: 240 };
    expect(placeMenu({ left: 100, top: 100, bottom: 136 }, menu, vp)).toEqual({ left: 100, top: 142 });
    expect(placeMenu({ left: 100, top: 700, bottom: 736 }, menu, vp)).toEqual({ left: 100, top: 454 });
    expect(placeMenu({ left: 960, top: 100, bottom: 136 }, menu, vp).left).toBe(842);
  });
});
