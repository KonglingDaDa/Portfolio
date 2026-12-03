import assert from 'node:assert/strict';
import { test, seedBaseline } from './helpers/harness';
import type { Route } from '@playwright/test';

// Each domain owns a fresh Go process, database and browser context. Steps preserve
// the original hardreview assertion IDs and timing barriers for trace navigation.
test('journal-draft-isolation', async ({ page, app, ui }) => {
  const { api } = app;
  const { book, dayA, dayB } = await seedBaseline(app);
  const { open, waitValue, apiPath } = ui;
  await test.step("P1-04: drafts and a delayed save response stay scoped to the original date and workbook", async () => {
  // P1-04: switch dates while a stale draft is mounted; switch workbook on the same date as well.
  await open('journal', `?jview=day&date=${dayA}`);
  const comment = page.getByRole('textbox', { name: '评级点评' });
  const waitComment = async (value: string) => {
    await page.getByRole('button', { name: /^(完成)?编辑评级点评$/ }).waitFor();
    const edit = page.getByRole('button', { name: '编辑评级点评', exact: true });
    if (await edit.count()) await edit.click();
    await waitValue(comment, value);
  };
  const pickDay = (day: string) => page.locator(`.jr-week [title^="${day} "]`).click();
  const draftA = 'A unsaved — must remain with workbook A and date A';
  await waitComment('');
  await comment.fill(draftA);
  const dayBResponse = page.waitForResponse((res) => apiPath(`/journal/workbooks/${book}/days/${dayB}`, 'GET')(res.request()));
  await pickDay(dayB);
  await dayBResponse;
  await waitComment('');
  await comment.fill('independent workbook A / date B');
  await pickDay(dayA);
  await waitComment(draftA);
  await page.getByRole('tab', { name: /另一张审查工作表/ }).click();
  await waitComment('');
  await page.getByRole('tab', { name: /实盘主账本/ }).click();
  await waitComment(draftA);
  await pickDay(dayB);
  await waitComment('independent workbook A / date B');

  // Save A through the real backend, but release the response only after B mounts.
  await pickDay(dayA);
  await waitComment(draftA);
  const dayAPath = `/journal/workbooks/${book}/days/${dayA}`;
  const dayAPattern = `**/api/v1${dayAPath}`;
  let releaseSave!: () => void, markSaveCommitted!: () => void;
  const heldSave = new Promise<void>((resolve) => { releaseSave = resolve; });
  const saveCommitted = new Promise<void>((resolve) => { markSaveCommitted = resolve; });
  const holdSave = async (route: Route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    const upstream = await route.fetch();
    markSaveCommitted();
    await heldSave;
    await route.fulfill({ response: upstream });
  };
  await page.route(dayAPattern, holdSave);
  const saveAResponse = page.waitForResponse((res) => apiPath(dayAPath, 'PUT')(res.request()));
  try {
    await page.getByRole('button', { name: '保存本日复盘', exact: true }).first().click();
    await saveCommitted;
    await pickDay(dayB);
    await waitComment('independent workbook A / date B');
  } finally {
    releaseSave();
  }
  assert.ok((await saveAResponse).ok());
  await page.unroute(dayAPattern, holdSave);
  await waitComment('independent workbook A / date B');
  assert.equal((await api('GET', dayAPath)).overview.grade_comment, draftA);
  assert.equal((await api('GET', `/journal/workbooks/${book}/days/${dayB}`)).overview.grade_comment, '');

  });

});
