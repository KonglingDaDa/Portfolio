import type { DayChatThread, DayChatTurn } from '../../contracts/types';

/* Pure state helpers for the inline 「AI 教练多轮自由追问」 card (no React, unit-tested). */

/** Mirrors internal/ai/chat.go: message must be non-empty and at most 8000 bytes. */
export const DAY_CHAT_MAX_BYTES = 8000;

export const QUICK_PROMPTS = [
  '对照我的交易系统，逐笔复盘今天最关键的一单',
  '今天哪些亏损属于计划内正常成本，哪些属于违纪操作？',
  '结合当日执行问题与知识库笔记，给下次交易定一条改进动作',
] as const;

const encoder = new TextEncoder();

/** Null when the message can be sent; otherwise the reason shown under the input. */
export function messageProblem(text: string): string | null {
  if (!text.trim()) return '请输入要追问的问题。';
  const bytes = encoder.encode(text).length;
  if (bytes > DAY_CHAT_MAX_BYTES) return `问题过长（${bytes} / ${DAY_CHAT_MAX_BYTES} 字节），请拆成几次追问。`;
  return null;
}

/** Enter sends, Shift+Enter inserts a newline, and IME composition never sends. */
export function isSendKey(event: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }) {
  if (event.key !== 'Enter' || event.shiftKey) return false;
  // keyCode 229 is the IME "process" key on browsers that do not set isComposing.
  return !event.isComposing && event.keyCode !== 229;
}

/** One thread per workbook, day and privacy mode, matching the backend's `(workbook_id, trading_day, zen_redacted)` isolation. */
export function threadKey(workbookId: string, day: string, zen: boolean) {
  return `${workbookId}\u0000${day}\u0000${zen ? 'zen' : 'plain'}`;
}

/** A thread belongs to the requested day only if the server echoes the same workbook and date. */
export function threadMatches(thread: DayChatThread, workbookId: string, day: string) {
  return thread.workbook_id === workbookId && thread.trading_day === day;
}

/** Appends a finished turn, ignoring a duplicate id (e.g. a reload that already returned it). */
export function appendTurn(turns: readonly DayChatTurn[], turn: DayChatTurn): DayChatTurn[] {
  return turns.some((t) => t.id === turn.id) ? [...turns] : [...turns, turn];
}

/** Cited book titles, trimmed and de-duplicated in model order. */
export function citedTitles(turn: Pick<DayChatTurn, 'cited_titles'>): string[] {
  return [...new Set((turn.cited_titles ?? []).map((t) => t.trim()).filter(Boolean))];
}
