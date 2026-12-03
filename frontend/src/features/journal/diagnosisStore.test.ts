import { beforeEach, expect, it, vi } from 'vitest';
import type { DailyReviewInput } from '../../contracts/types';
const input = (): DailyReviewInput => ({
  overview: { daily_grade: 'NONE', grade_comment: '', executive_summary: '', edge_note: '', danger_note: '', market_phases: [] },
  reference: { my_chart_attachment_id: null, ref_chart_attachment_id: null, ref_source_title: '', ref_source_url: '', ref_english_text: '', ref_chinese_translation: '' },
  execution: { notes: [] }, conclusion: { worked_items: [], didnt_items: [], reflection_prompts: [], what_worked: [], what_didnt: [], lessons: [], linked_pattern_i_ds: [] },
  scratchpad: { markdown: '' },
});
beforeEach(() => { vi.resetModules(); });
it('isolates drafts by workbook and day, including workbook IDs containing colons', async () => {
  const s = await import('./diagnosisStore');
  const a = s.dayKey('book:alpha', '2026-07-01'), b = s.dayKey('book:alpha', '2026-07-02'), c = s.dayKey('book:beta', '2026-07-01');
  for (const [key, baseRevision] of [[a, 1], [b, 2], [c, 3]] as const) s.putDraft(key, { key, dirty: true, value: input(), baseRevision });
  s.updateDraft(a, (value) => ({ ...value, scratchpad: { markdown: 'only A' } }));
  expect(s.getDraft(a)?.value.scratchpad.markdown).toBe('only A');
  expect(s.getDraft(b)?.value.scratchpad.markdown).toBe('');
  expect(s.getDraft(c)?.value.scratchpad.markdown).toBe('');
  expect(s.getDraft(a)?.baseRevision).toBe(1);
  expect(s.getDraft(b)?.baseRevision).toBe(2);
});
it('retains unsaved drafts across unmount and drops clean drafts', async () => {
  const s = await import('./diagnosisStore');
  const dirty = s.dayKey('a', '2026-07-01'), clean = s.dayKey('a', '2026-07-02');
  s.putDraft(dirty, { key: dirty, dirty: true, value: input(), baseRevision: 7 });
  s.putDraft(clean, { key: clean, dirty: false, value: input(), baseRevision: 8 });
  s.releaseDraft(dirty); s.releaseDraft(clean);
  expect(s.getDraft(dirty)?.baseRevision).toBe(7);
  expect(s.getDraft(clean)).toBeNull();
});
it('orders prior dependencies newest first, scoped to workbook and a 30-day lookback', async () => {
  const s = await import('./diagnosisStore');
  for (const day of ['2026-05-31', '2026-06-01', '2026-06-30', '2026-07-01', '2026-07-02']) s.setAIPending(s.dayKey('a', day), true);
  s.setAIPending(s.dayKey('b', '2026-06-30'), true);
  expect(s.priorDependencies('a', '2026-07-01')).toEqual([
    { day: '2026-06-30', running: false, unsaved: true }, { day: '2026-06-01', running: false, unsaved: true },
  ]);
  s.setAIPending(s.dayKey('a', '2026-06-30'), false);
  expect(s.priorDependencies('a', '2026-07-01').map((v) => v.day)).toEqual(['2026-06-01']);
});
it('deduplicates pending AI and dirty-draft dependencies on the same day', async () => {
  const s = await import('./diagnosisStore');
  const key = s.dayKey('a', '2026-07-01');
  s.setAIPending(key, true);
  s.putDraft(key, { key, dirty: true, value: input(), baseRevision: 1 });
  expect(s.priorDependencies('a', '2026-07-02')).toHaveLength(1);
  s.setDismissed(key, new Set(['draft-a']));
  expect(s.getDismissed(s.dayKey('b', '2026-07-01'))).toBeUndefined();
  expect(s.getDismissed(key)?.has('draft-a')).toBe(true);
});
it('compares review inputs independently of JSON object key insertion order', async () => {
  const s = await import('./diagnosisStore');
  const a = input();
  const b = Object.fromEntries(Object.entries(a).reverse()) as unknown as DailyReviewInput;
  expect(s.sameInput(a, b)).toBe(true);
  expect(s.sameInput(a, { ...b, scratchpad: { markdown: 'changed' } })).toBe(false);
});
