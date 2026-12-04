import { api, APIRequestError } from '../../contracts/api';
import type { CloseOutcome, Grade, PlanAdherence, Trade, TradeAIDraft, TradeDetail, TradeReviewPatch, TradeStyle } from '../../contracts/types';
import { isCloseOutcome } from './closeOutcome';
import { joinTradeNotes, splitTradeNotes } from './notes';

/** Review attributes a TradeReviewPatch may change (never fills, prices or attachments). */
export const REVIEW_KEYS = [
  'grade', 'plan_adherence', 'close_outcome', 'trade_style', 'market_cycle', 'always_in', 'setup_tags', 'mistake_tags',
  'signal_bar_quality', 'entry_order_type', 'open_type', 'ref_aligned', 'notes_md', 'lesson_summary_md',
] as const;
export type ReviewKey = typeof REVIEW_KEYS[number];
export type ReviewSource = Pick<Trade, 'id' | 'revision' | ReviewKey>;

export const REVIEW_KEY_LABEL: Record<ReviewKey, string> = {
  grade: '单笔评级', plan_adherence: '计划一致性', close_outcome: '平仓结果', trade_style: '交易风格', market_cycle: '市场周期', always_in: 'Always-In',
  setup_tags: 'Setup 标签', mistake_tags: '错误标签', signal_bar_quality: '信号 K 质量', entry_order_type: '入场方式',
  open_type: '开盘判断', ref_aligned: '与外部参考一致', notes_md: '交易心得', lesson_summary_md: '经验总结',
};

export function isConflict(error: unknown) {
  return error instanceof APIRequestError && (error.status === 409 || error.code === 'CONFLICT');
}

/** User-facing failure text; a 409 explains the optimistic lock instead of a raw server message. */
export function reviewErrorText(error: unknown, action = '保存复盘') {
  if (isConflict(error)) return `${action}失败：这笔交易已在别处更新（版本冲突），已为你保留输入——刷新后再保存即可。`;
  if (error instanceof APIRequestError) {
    if (error.code === 'NOT_IMPLEMENTED') return `${action}暂未开放：后端该接口仍是占位实现（501）。`;
    if (error.code === 'AI_UNCONFIGURED') return 'AI 尚未配置：请在「设置与数据中心」填写 AI 接口地址、模型与 Key。';
    if (error.code === 'TIMEOUT') return `${action}超时，请稍后重试。`;
    return `${action}失败：${error.message}`;
  }
  return `${action}失败：${error instanceof Error ? error.message : '未知错误'}`;
}

/** Narrow review PATCH guarded by the trade revision the caller has on screen. */
export function patchReview(trade: Pick<Trade, 'id' | 'revision'>, patch: TradeReviewPatch, signal?: AbortSignal): Promise<TradeDetail> {
  return api.patchTradeReview(trade.id, { ...patch, expected_revision: trade.revision }, signal);
}

/* ---------------- AI draft → field-level diff ---------------- */

export type DraftAction = 'apply' | 'append' | 'merge' | 'skip';
export type DraftKind = 'text' | 'tags' | 'scalar';

export interface DraftRow {
  key: ReviewKey;
  label: string;
  kind: DraftKind;
  current: string | number | string[];
  proposed: string | number | string[];
  currentEmpty: boolean;
  actions: DraftAction[];
  /** Non-destructive default: fill blanks, merge tags, never overwrite hand-written content. */
  defaultAction: DraftAction;
}

const kindOf = (key: ReviewKey): DraftKind => {
  if (key === 'notes_md' || key === 'lesson_summary_md') return 'text';
  if (key === 'setup_tags' || key === 'mistake_tags') return 'tags';
  return 'scalar';
};

function currentOf(trade: ReviewSource, key: ReviewKey): string | number | string[] {
  if (key === 'notes_md') return splitTradeNotes(trade.notes_md).notes;
  return trade[key];
}

function isEmpty(key: ReviewKey, value: string | number | string[]) {
  if (Array.isArray(value)) return value.length === 0;
  if (key === 'grade') return value === 'NONE';
  if (key === 'plan_adherence') return value === 'UNRATED';
  if (key === 'ref_aligned') return value === 0;
  if (key === 'close_outcome') return value === '';
  return typeof value === 'string' ? value.trim() === '' : false;
}

const norm = (tag: string) => tag.trim().toLowerCase();

/** Proposed fields that would actually change the trade, with their default (non-destructive) action. */
export function draftRows(draft: TradeAIDraft, trade: ReviewSource & { closed_at?: string | null }): DraftRow[] {
  const rows: DraftRow[] = [];
  for (const key of REVIEW_KEYS) {
    const proposed = draft[key];
    if (proposed === undefined || proposed === null) continue;
    // A close outcome is only valid on a closed trade and only as one of the five fixed codes.
    if (key === 'close_outcome' && (!isCloseOutcome(proposed) || trade.closed_at === null)) continue;
    const kind = kindOf(key);
    const current = currentOf(trade, key);
    if (isEmpty(key, proposed)) continue;
    const currentEmpty = isEmpty(key, current);
    if (kind === 'tags') {
      const have = new Set((current as string[]).map(norm));
      const fresh = (proposed as string[]).filter((tag) => !have.has(norm(tag)));
      if (fresh.length === 0) continue;
      rows.push({ key, label: REVIEW_KEY_LABEL[key], kind, current, proposed, currentEmpty,
        actions: currentEmpty ? ['apply', 'skip'] : ['merge', 'apply', 'skip'], defaultAction: currentEmpty ? 'apply' : 'merge' });
      continue;
    }
    if (kind === 'text') {
      if ((proposed as string).trim() === (current as string).trim()) continue;
      rows.push({ key, label: REVIEW_KEY_LABEL[key], kind, current, proposed, currentEmpty,
        actions: currentEmpty ? ['apply', 'skip'] : ['append', 'apply', 'skip'], defaultAction: currentEmpty ? 'apply' : 'skip' });
      continue;
    }
    if (proposed === current) continue;
    rows.push({ key, label: REVIEW_KEY_LABEL[key], kind, current, proposed, currentEmpty,
      actions: ['apply', 'skip'], defaultAction: currentEmpty ? 'apply' : 'skip' });
  }
  return rows;
}

/** Builds the PATCH for the chosen actions; the entry checklist tail of notes_md is always preserved. */
export function buildDraftPatch(rows: readonly DraftRow[], choices: Partial<Record<ReviewKey, DraftAction>>, trade: ReviewSource): TradeReviewPatch {
  const patch: TradeReviewPatch = {};
  for (const row of rows) {
    const action = choices[row.key] ?? row.defaultAction;
    if (action === 'skip') continue;
    if (row.kind === 'tags') {
      const proposed = row.proposed as string[];
      const current = row.current as string[];
      const have = new Set(current.map(norm));
      const value = action === 'merge' ? [...current, ...proposed.filter((tag) => !have.has(norm(tag)))] : [...proposed];
      if (row.key === 'setup_tags') patch.setup_tags = value; else patch.mistake_tags = value;
      continue;
    }
    if (row.kind === 'text') {
      const proposed = (row.proposed as string).trim();
      const current = (row.current as string).trim();
      const text = action === 'append' && current ? `${current}\n\n${proposed}` : proposed;
      if (row.key === 'notes_md') patch.notes_md = joinTradeNotes(text, splitTradeNotes(trade.notes_md).tail);
      else patch.lesson_summary_md = text;
      continue;
    }
    switch (row.key) {
      case 'grade': patch.grade = row.proposed as Grade; break; // SAFETY: proposed came from draft.grade.
      case 'plan_adherence': patch.plan_adherence = row.proposed as PlanAdherence; break; // SAFETY: from draft.plan_adherence.
      case 'close_outcome': if (isCloseOutcome(row.proposed)) patch.close_outcome = row.proposed as CloseOutcome; break;
      case 'trade_style': patch.trade_style = row.proposed as TradeStyle; break; // SAFETY: from draft.trade_style.
      case 'ref_aligned': patch.ref_aligned = row.proposed as number; break;
      case 'market_cycle': patch.market_cycle = row.proposed as string; break;
      case 'always_in': patch.always_in = row.proposed as string; break;
      case 'signal_bar_quality': patch.signal_bar_quality = row.proposed as string; break;
      case 'entry_order_type': patch.entry_order_type = row.proposed as string; break;
      case 'open_type': patch.open_type = row.proposed as string; break;
      default: break;
    }
  }
  return patch;
}

/** Fields with no review content yet ("裸单" check used by history and the batch helper). */
export function missingReviewParts(trade: Pick<Trade, 'notes_md' | 'lesson_summary_md' | 'setup_tags' | 'attachment_count'>) {
  const parts: string[] = [];
  if (!splitTradeNotes(trade.notes_md).notes) parts.push('交易心得');
  if (!trade.lesson_summary_md.trim()) parts.push('经验总结');
  if (trade.attachment_count === 0) parts.push('K线截图');
  if (trade.setup_tags.length === 0) parts.push('Setup标签');
  return parts;
}
