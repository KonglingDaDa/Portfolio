import { test, expect } from './helpers/harness';
import { parseDec, sumDecimals, toFixed } from '../src/features/statistics/shared/decimal';

test('quarter reconciliation, F-day spotlight, attribution dimensions and overflow filters', async ({ app, page, ui }) => {
  const lines = await app.api('GET', '/settings/red-lines');
  await app.api('PUT', '/settings/red-lines', { ...lines, max_daily_loss: { enabled: true, threshold: '100' } });
  await app.api('POST', '/settings/instruments', {
    symbol: 'TEST7', name: '第七品种', asset_class: 'FUTURES', root_symbol: 'TEST7', multiplier: '1', tick_size: '0.01', default_fee_per_unit: '0', currency: 'USD', is_active: true,
  });
  const symbols = ['MES', 'MNQ', 'MGC', 'ES', 'NQ', 'GC', 'TEST7'];
  for (const [i, symbol] of symbols.entries()) {
    const day = i % 2 ? '2026-10-05' : '2026-11-03';
    await app.api('POST', '/intraday/trades', {
      mode: 'QUICK', workbook_id: 'wb_default_live', symbol, direction: 'LONG', opened_at: `${day}T14:0${i}:00Z`,
      trading_day: day, total_qty: '1', avg_entry_price: '100', avg_exit_price: i === 0 ? '90' : '105',
      net_pnl: i === 0 ? '-200.25' : '10.25', realized_r: i === 0 ? '-2' : '1', setup_tags: ['回踩'], trade_style: 'SCALP', grade: i === 0 ? 'F' : 'A',
    });
  }
  const violated = await app.api('GET', '/journal/workbooks/wb_default_live/days/2026-11-03');
  expect(violated.discipline.suggested_grade).toBe('F');
  expect(violated.discipline.red_lines.some((line: { key: string; status: string }) => line.key === 'max_daily_loss' && line.status === 'BREACHED')).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ui.open('statistics', '?date=2026-11-03&wb=wb_default_live');
  const months = page.getByRole('group', { name: '近 3 月分月对账，点击切换日历月份' });
  await expect(months.getByRole('button')).toHaveCount(3);
  const labels = await months.getByRole('button').evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label') || ''));
  const nets = labels.map((label) => {
    if (label.includes('无交易')) return '0';
    const match = label.match(/净额 ([+−-]?)\$([\d,.]+)/);
    expect(match, label).not.toBeNull();
    return `${match![1] === '−' || match![1] === '-' ? '-' : ''}${match![2]!.replaceAll(',', '')}`;
  });
  const overview = await app.api('GET', '/analytics/overview?date_from=2026-09-01&date_to=2026-11-30&workbook_id=wb_default_live&unit=%24');
  expect(toFixed(sumDecimals(nets), 2)).toBe(toFixed(parseDec(overview.kp_is.net_pnl)!, 2));
  expect(nets).toEqual(['0', '30.75', '-169.50']);
  await expect(page.locator('.ix-kpi').first()).toContainText('138.75');
  await expect(page.locator('.ix-cal-day.is-violation, .ix-cal-cell.is-violation').first()).toBeVisible();
  await expect(page.locator('.ix-equity canvas').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  for (const selector of ['.ix-equity', '.ix-calendar']) {
    const box = await page.locator(selector).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height, selector).toBeLessThanOrEqual(900);
  }
  const chart = page.locator('.ix-equity');
  const before = await chart.screenshot({ animations: 'disabled' });
  const capsule = page.locator('.ix-f-capsule');
  await expect(capsule).toContainText('F');
  await capsule.click();
  await page.mouse.move(0, 0);
  await expect(capsule).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ix-calendar')).toHaveClass(/is-f-focus/);
  await expect.poll(async () => !(await chart.screenshot({ animations: 'disabled' })).equals(before)).toBe(true);
  await capsule.click();
  await page.mouse.move(0, 0);
  await page.locator('#page-title').focus();
  await expect(capsule).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.ix-calendar')).not.toHaveClass(/is-f-focus/);
  await expect.poll(async () => (await chart.screenshot({ animations: 'disabled' })).equals(before)).toBe(true);

  await page.getByRole('tab', { name: '区间盈亏归因', exact: true }).click();
  for (const [dimension, label] of [['SYMBOL', '品种'], ['SETUP', '形态'], ['TRADE_STYLE', '风格'], ['SESSION', '时段']] as const) {
    const response = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith('/analytics/breakdown') && new URL(res.url()).searchParams.get('dimension') === dimension);
    await page.getByRole('group', { name: '归因维度' }).getByRole('button', { name: label, exact: true }).click();
    const body = await (await response).json();
    expect(body.dimension).toBe(dimension);
    await expect(page.getByRole('list', { name: `按${label}归因，净盈亏从高到低` })).toBeVisible();
    expect(await page.locator('.ix-attr-row').count()).toBeGreaterThan(0);
  }
  await page.getByRole('tab', { name: '近 100 单盈亏比', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '近 100 单盈亏比' })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: '区间盈亏归因' })).toHaveCount(0);
  const overflow = page.getByRole('button', { name: /更多品种（/ });
  await expect(overflow).toContainText('+');
  await overflow.click();
  const pick = page.getByRole('menuitemradio').first();
  const symbol = (await pick.innerText()).split(/\s/)[0]!;
  const filtered = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/analytics/overview') && new URL(response.url()).searchParams.get('symbol') === symbol);
  await pick.click();
  expect((await (await filtered).json()).kp_is.trade_count).toBe(1);
  await expect(overflow).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.ix-kpi').first()).toContainText('1 笔');
  await expect(page.locator('.ix-filter-symbols button[aria-pressed="true"]')).toContainText(symbol);
});
