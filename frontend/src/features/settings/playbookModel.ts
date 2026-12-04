import type { TradingPlaybook } from '../../contracts/types';

/* Pure form model for 「我的交易系统」. Limits mirror internal/settings/playbookconfig.Normalize. */

export const NAME_MAX_BYTES = 256;
export const CHART_PLATFORM_MAX_BYTES = 256;
export const CORE_LOGIC_MAX_BYTES = 65536;
export const REVIEW_FOCUS_MAX_BYTES = 32768;
export const PLAYBOOK_LIST_LIMIT = 64;
export const TAG_MAX_CHARS = 64;
export const SYMBOL_CODE_RE = /^[A-Z0-9._:/=-]{1,24}$/;

export type PlaybookForm = TradingPlaybook;
export type ListField = 'primary_symbols' | 'custom_setup_tags' | 'custom_mistake_tags';

/** A brand-new ledger: enabled, every text empty, every list empty. */
export function emptyPlaybookForm(): PlaybookForm {
  return { enabled: true, name: '', chart_platform: '', primary_symbols: [], core_logic: '', review_focus: '', custom_setup_tags: [], custom_mistake_tags: [] };
}

/** Same rule as playbookconfig.HasContent: any non-blank text or any non-empty list. */
export function hasPlaybookContent(form: PlaybookForm): boolean {
  return [form.name, form.chart_platform, form.core_logic, form.review_focus].some((t) => t.trim() !== '')
    || form.primary_symbols.length > 0 || form.custom_setup_tags.length > 0 || form.custom_mistake_tags.length > 0;
}

export function toForm(p: TradingPlaybook): PlaybookForm {
  return { ...p, primary_symbols: [...p.primary_symbols], custom_setup_tags: [...p.custom_setup_tags], custom_mistake_tags: [...p.custom_mistake_tags] };
}

export function sameForm(a: PlaybookForm, b: PlaybookForm) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const encoder = new TextEncoder();
export function utf8Bytes(text: string) { return encoder.encode(text).length; }

/** Splits typed or pasted tag text on commas, semicolons and newlines (full- and half-width). */
export function splitTagInput(raw: string): string[] {
  return raw.split(/[,，;；\n]+/).map((t) => t.trim()).filter(Boolean);
}

/** Appends new tags, keeping order and dropping duplicates (optionally case-folded to upper case). */
export function addTags(list: readonly string[], raw: string, upper = false): string[] {
  const out = [...list];
  for (const tag of splitTagInput(raw)) {
    const value = upper ? tag.toUpperCase() : tag;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

const TEXT_FIELDS: readonly { key: 'name' | 'chart_platform' | 'core_logic' | 'review_focus'; label: string; limit: number; unit: string }[] = [
  { key: 'name', label: '系统名称', limit: NAME_MAX_BYTES, unit: '256 字节' },
  { key: 'chart_platform', label: '看盘图表软件', limit: CHART_PLATFORM_MAX_BYTES, unit: '256 字节' },
  { key: 'core_logic', label: '核心交易逻辑', limit: CORE_LOGIC_MAX_BYTES, unit: '64 KB' },
  { key: 'review_focus', label: '复盘关注点与 AI 点评要求', limit: REVIEW_FOCUS_MAX_BYTES, unit: '32 KB' },
];
const TAG_FIELDS: readonly { key: 'custom_setup_tags' | 'custom_mistake_tags'; label: string }[] = [
  { key: 'custom_setup_tags', label: '自定义入场 / 形态标签' },
  { key: 'custom_mistake_tags', label: '自定义错误 / 违纪标签' },
];
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

function dedupe(list: readonly string[]) { return [...new Set(list)]; }

/** Validates the form and returns the exact PUT body; throws a user-facing Chinese message on the first problem. */
export function toPlaybook(form: PlaybookForm): TradingPlaybook {
  for (const f of TEXT_FIELDS) {
    if (utf8Bytes(form[f.key]) > f.limit) throw new Error(`${f.label}超过 ${f.unit} 上限，请精简后再保存。`);
  }
  const symbols = dedupe(form.primary_symbols.map((s) => s.trim().toUpperCase()).filter(Boolean));
  if (symbols.length > PLAYBOOK_LIST_LIMIT) throw new Error(`关注交易品种最多 ${PLAYBOOK_LIST_LIMIT} 个。`);
  const badSym = symbols.find((s) => !SYMBOL_CODE_RE.test(s));
  if (badSym) throw new Error(`关注交易品种「${badSym.slice(0, 16)}」格式无效，请填写标准品种代码（如 AAPL、ES、BTCUSD）。`);
  const tags = {} as Record<'custom_setup_tags' | 'custom_mistake_tags', string[]>;
  for (const f of TAG_FIELDS) {
    if (form[f.key].some((t) => CONTROL_RE.test(t))) throw new Error(`${f.label}不能包含控制字符。`);
    const list = dedupe(form[f.key].map((t) => t.trim()).filter(Boolean));
    if (list.length > PLAYBOOK_LIST_LIMIT) throw new Error(`${f.label}最多 ${PLAYBOOK_LIST_LIMIT} 个。`);
    const long = list.find((t) => [...t].length > TAG_MAX_CHARS);
    if (long) throw new Error(`${f.label}「${[...long].slice(0, 16).join('')}…」过长（单个上限 ${TAG_MAX_CHARS} 字）。`);
    tags[f.key] = list;
  }
  return {
    enabled: form.enabled,
    name: form.name.trim(),
    chart_platform: form.chart_platform.trim(),
    primary_symbols: symbols,
    core_logic: form.core_logic.trim(),
    review_focus: form.review_focus.trim(),
    ...tags,
  };
}
