import { describe, expect, it } from 'vitest';
import type { DayChatTurn } from '../../contracts/types';
import { appendTurn, citedTitles, DAY_CHAT_MAX_BYTES, isSendKey, messageProblem, QUICK_PROMPTS, threadKey, threadMatches } from './dayChatModel';

const turn = (id: string, patch: Partial<DayChatTurn> = {}): DayChatTurn => ({
  id, question: 'q', answer_md: 'a', cited_titles: [], zen_redacted: false, model: 'm', created_at: '2026-01-02T15:00:00Z', ...patch,
});

describe('day chat model', () => {
  it('validates the message like the backend (non-empty, ≤ 8000 UTF-8 bytes)', () => {
    expect(messageProblem('   ')).toMatch(/请输入/);
    expect(messageProblem('a'.repeat(DAY_CHAT_MAX_BYTES))).toBeNull();
    expect(messageProblem('审'.repeat(2667))).toMatch(/8001 \/ 8000/);
    expect(QUICK_PROMPTS).toHaveLength(3);
    for (const prompt of QUICK_PROMPTS) expect(messageProblem(prompt)).toBeNull();
  });

  it('sends on Enter only, never on Shift+Enter or during IME composition', () => {
    expect(isSendKey({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(isSendKey({ key: 'Enter', shiftKey: true })).toBe(false);
    expect(isSendKey({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(false);
    expect(isSendKey({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe(false);
    expect(isSendKey({ key: 'a', shiftKey: false })).toBe(false);
  });

  it('isolates threads by workbook, day and privacy mode', () => {
    const keys = new Set([threadKey('w1', '2026-01-02', false), threadKey('w1', '2026-01-02', true), threadKey('w1', '2026-01-03', false), threadKey('w2', '2026-01-02', false)]);
    expect(keys.size).toBe(4);
    expect(threadMatches({ workbook_id: 'w1', trading_day: '2026-01-02', zen_mode: false, turns: [] }, 'w1', '2026-01-02')).toBe(true);
    expect(threadMatches({ workbook_id: 'w1', trading_day: '2026-01-03', zen_mode: false, turns: [] }, 'w1', '2026-01-02')).toBe(false);
  });

  it('appends turns once and cleans cited titles', () => {
    const list = appendTurn([turn('a')], turn('b'));
    expect(list.map((t) => t.id)).toEqual(['a', 'b']);
    expect(appendTurn(list, turn('b')).map((t) => t.id)).toEqual(['a', 'b']);
    expect(citedTitles(turn('c', { cited_titles: [' 读书笔记 · 第三章 ', '', '读书笔记 · 第三章', '风险管理手册'] }))).toEqual(['读书笔记 · 第三章', '风险管理手册']);
  });
});
