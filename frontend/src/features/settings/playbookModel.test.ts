import { describe, expect, it } from 'vitest';
import type { TradingPlaybook } from '../../contracts/types';
import {
  CORE_LOGIC_MAX_BYTES, REVIEW_FOCUS_MAX_BYTES, SYMBOL_CODE_RE,
  addTags, emptyPlaybookForm, hasPlaybookContent, sameForm, splitTagInput, toForm, toPlaybook,
} from './playbookModel';
import { DOCX_MAX_BYTES, docxProblem, docxTitle } from './memoryImport';

const playbook = (patch: Partial<TradingPlaybook> = {}): TradingPlaybook => ({
  enabled: true, name: '日内顺势系统', chart_platform: 'TradingView', primary_symbols: ['AAPL', 'ES'],
  core_logic: '1. 只做顺势\n2. 入场前写好止损', review_focus: '- 检查连亏后是否放大仓位',
  custom_setup_tags: ['趋势回调'], custom_mistake_tags: ['提前离场'], ...patch,
});

describe('playbook form model', () => {
  it('starts fully empty and enabled, with no content', () => {
    const empty = emptyPlaybookForm();
    expect(empty).toEqual({ enabled: true, name: '', chart_platform: '', primary_symbols: [], core_logic: '', review_focus: '', custom_setup_tags: [], custom_mistake_tags: [] });
    expect(hasPlaybookContent(empty)).toBe(false);
    expect(hasPlaybookContent({ ...empty, core_logic: '   \n ' })).toBe(false);
  });

  it.each([
    ['name', { name: '系统 A' }], ['chart_platform', { chart_platform: 'Thinkorswim' }], ['core_logic', { core_logic: '顺势' }],
    ['review_focus', { review_focus: '盯仓位' }], ['primary_symbols', { primary_symbols: ['NQ'] }],
    ['custom_setup_tags', { custom_setup_tags: ['突破'] }], ['custom_mistake_tags', { custom_mistake_tags: ['追单'] }],
  ] as [string, Partial<TradingPlaybook>][])('treats a non-empty %s as content', (_, patch) => {
    expect(hasPlaybookContent({ ...emptyPlaybookForm(), ...patch })).toBe(true);
  });

  it('round-trips a server playbook through the form unchanged', () => {
    const p = playbook();
    expect(toPlaybook(toForm(p))).toEqual(p);
    expect(sameForm(toForm(p), toForm(playbook()))).toBe(true);
    expect(toPlaybook(emptyPlaybookForm())).toEqual(emptyPlaybookForm());
  });

  it('trims text, upper-cases and de-duplicates symbols and tags', () => {
    const out = toPlaybook(playbook({ name: '  系统 A ', core_logic: '\n规则\n', primary_symbols: ['aapl', 'AAPL', ' es '], custom_setup_tags: [' 突破 ', '突破'] }));
    expect(out.name).toBe('系统 A');
    expect(out.core_logic).toBe('规则');
    expect(out.primary_symbols).toEqual(['AAPL', 'ES']);
    expect(out.custom_setup_tags).toEqual(['突破']);
  });

  it('splits and de-duplicates typed tags', () => {
    expect(splitTagInput('AAPL, nvda；ES\nNQ,,')).toEqual(['AAPL', 'nvda', 'ES', 'NQ']);
    expect(addTags(['AAPL'], 'aapl, nvda', true)).toEqual(['AAPL', 'NVDA']);
    expect(addTags(['趋势回调'], '趋势回调, 区间突破')).toEqual(['趋势回调', '区间突破']);
  });

  it('enforces the 64 KB core logic and 32 KB review focus limits in UTF-8 bytes', () => {
    const cjk = (bytes: number) => '规'.repeat(Math.floor(bytes / 3));
    expect(() => toPlaybook(playbook({ core_logic: cjk(CORE_LOGIC_MAX_BYTES) }))).not.toThrow();
    expect(() => toPlaybook(playbook({ core_logic: cjk(CORE_LOGIC_MAX_BYTES) + '规' }))).toThrow(/核心交易逻辑.*64 KB/);
    expect(() => toPlaybook(playbook({ review_focus: cjk(REVIEW_FOCUS_MAX_BYTES) }))).not.toThrow();
    expect(() => toPlaybook(playbook({ review_focus: cjk(REVIEW_FOCUS_MAX_BYTES) + '规' }))).toThrow(/复盘关注点.*32 KB/);
    expect(() => toPlaybook(playbook({ name: 'x'.repeat(257) }))).toThrow(/系统名称.*256/);
  });

  it('enforces list size, tag length, control characters and ticker codes', () => {
    expect(() => toPlaybook(playbook({ custom_setup_tags: Array.from({ length: 65 }, (_, i) => `t${i}`) }))).toThrow(/最多 64/);
    expect(() => toPlaybook(playbook({ custom_mistake_tags: ['错'.repeat(65)] }))).toThrow(/过长/);
    expect(() => toPlaybook(playbook({ custom_mistake_tags: ['错'.repeat(64)] }))).not.toThrow();
    expect(() => toPlaybook(playbook({ custom_setup_tags: ['a\u0007b'] }))).toThrow(/控制字符/);
    expect(() => toPlaybook(playbook({ primary_symbols: ['AAPL 每股'] }))).toThrow(/格式无效/);
    expect(() => toPlaybook(playbook({ primary_symbols: Array.from({ length: 65 }, (_, i) => `S${i}`) }))).toThrow(/最多 64/);
    for (const code of ['ES=F', 'BRK.B', 'BTCUSD', 'NYSE:IBM', 'EUR/USD']) expect(SYMBOL_CODE_RE.test(code)).toBe(true);
    expect(SYMBOL_CODE_RE.test('X'.repeat(25))).toBe(false);
  });
});

describe('memory import helpers', () => {
  it('prechecks .docx extension, emptiness and the 160 MB cap', () => {
    expect(docxProblem({ name: 'notes.pdf', size: 10 })).toMatch(/\.docx/);
    expect(docxProblem({ name: 'notes.DOCX', size: 0 })).toMatch(/为空/);
    expect(docxProblem({ name: 'notes.docx', size: DOCX_MAX_BYTES + 1 })).toMatch(/160 MB/);
    expect(docxProblem({ name: '读书笔记.docx', size: DOCX_MAX_BYTES })).toBeNull();
    expect(docxTitle('读书笔记_第二版.docx')).toBe('读书笔记 第二版');
  });
});
