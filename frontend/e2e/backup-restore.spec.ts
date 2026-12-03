import { readFile } from 'node:fs/promises';
import { test, expect, startPortfolio } from './helpers/harness';
import { seedReview } from './helpers/fixtures';
import { readZip } from './helpers/zip';

test('backup download restores the complete ledger and attachments into an empty instance', async ({ app, page, ui }) => {
  const fixture = await seedReview(app);
  const account = await app.api('POST', '/stocks/accounts', { name: '迁移验证账户', currency: 'USD' });
  const activity = await app.api('POST', '/stocks/activities', {
    account_id: account.id, activity_type: 'BUY', symbol: 'AAPL', occurred_at: '2026-07-10T14:00:00.123Z',
    qty: '2', price: '123.456789', fee: '0.123456', net_amount: '-247.037034', notes_md: '完整备份股票流水',
  });
  await app.api('PATCH', '/settings/update', { auto_apply_idle: true, token: 'fixture-only-private-token', check_interval_hours: 0 });
  expect((await app.api('GET', '/settings/update')).config).toMatchObject({ auto_apply_idle: true, has_token: true });
  await ui.open('settings', '?tab=backup');
  await page.getByRole('tab', { name: '备份与迁移', exact: true }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '一键下载完整数据备份 (.zip)', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^portfolio-backup-.*\.zip$/);
  const filename = await download.path();
  expect(filename).not.toBeNull();
  const entries = readZip(await readFile(filename!));
  expect([...entries.keys()].some((name) => name.endsWith('ledger.db'))).toBe(true);
  expect([...entries.keys()].some((name) => name.includes('update-token'))).toBe(false);

  const restored = await startPortfolio();
  try {
    expect((await restored.api('GET', '/intraday/trades')).total).toBe(0);
    await page.goto(`${restored.base}/?tab=backup#settings`);
    await page.getByRole('tab', { name: '备份与迁移', exact: true }).click();
    await page.locator('input[type="file"][accept=".zip,application/zip"]').setInputFiles(filename!);
    await page.getByRole('button', { name: '从备份包恢复 (.zip)', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '确认恢复', exact: true }).click();
    await expect(page.getByText('恢复完成', { exact: true })).toBeVisible();
    expect(await restored.api('GET', `/intraday/trades/${fixture.trade.id}`)).toEqual(await app.api('GET', `/intraday/trades/${fixture.trade.id}`));
    expect((await restored.api('GET', `/stocks/activities?account_id=${account.id}`)).activities).toEqual([activity]);
    const day = await restored.api('GET', fixture.path);
    for (const section of ['overview', 'reference', 'execution', 'conclusion', 'scratchpad']) expect(day[section]).toEqual(fixture.review[section]);
    for (const image of fixture.attachments) {
      const url = `/api/v1/attachments/${image.attachment_id}`;
      const a = await fetch(`${app.base}${url}`), b = await fetch(`${restored.base}${url}`);
      expect(a.status).toBe(200); expect(b.status).toBe(200);
      expect(Buffer.from(await b.arrayBuffer())).toEqual(Buffer.from(await a.arrayBuffer()));
    }
    expect((await restored.api('GET', '/settings/update')).config).toMatchObject({ auto_apply_idle: false, has_token: false });
    await page.goto(`${restored.base}/?expand=${fixture.trade.id}#history`);
    await expect(page.locator(`article[aria-labelledby="dz-${fixture.trade.id}"] .dz-media`)).toBeVisible();
    await page.goto(`${restored.base}/?jview=day&date=${fixture.day}&wb=wb_default_live#journal`);
    await expect(page.getByText('完整备份评级正文', { exact: true })).toBeVisible();
    await page.goto(`${restored.base}/#stocks-activities`);
    await expect(page.getByText('完整备份股票流水', { exact: true })).toBeVisible();
  } finally { await page.goto('about:blank'); await restored.close(); }
});
