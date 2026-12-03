import assert from 'node:assert/strict';
import { test, seedBaseline, tinyPNG } from './helpers/harness';
import type { Locator, Request, Route } from '@playwright/test';

// Each domain owns a fresh Go process, database and browser context. Steps preserve
// the original hardreview assertion IDs and timing barriers for trace navigation.
test('intraday-entry-history', async ({ page, app, ui }) => {
  const { api } = app;
  const { book, dayA, dayB, historical } = await seedBaseline(app);
  const { open, waitValue, waitText, setZen, privacyCards, closeModal, submit, noAmountsInDOM } = ui;
  const { historicalNet } = await test.step("P1-05: both editors preserve the trading day and exact amount; clearing the day derives it again", async () => {


  // P1-05 and P1-06: ManualEntry keeps the override and exact net on a notes-only edit.
  const manualFromHistory = async () => {
    await open('history');
    await page.getByRole('button', { name: `展开 MES ${dayA} 明细` }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('heading', { name: '编辑交易', exact: true }).waitFor();
  };
  const historicalAmounts = ['4321.987654321', '89.87654321', '6321.987654', '6333.987654'];
  const historicalNet = page.getByLabel('净盈亏 $（扣费后）');
  await manualFromHistory();
  await waitValue(page.locator('[name="trading_day"]'), dayA);
  await waitValue(historicalNet, historical.net_pnl);
  await setZen(true);
  await privacyCards.waitFor();
  assert.equal(await historicalNet.count(), 0, 'history input must be removed, not styled hidden');
  assert.equal(await page.getByRole('button', { name: '保存修改', exact: true }).count(), 0);
  await noAmountsInDOM(historicalAmounts);
  await setZen(false);
  await page.getByRole('textbox', { name: /交易心得/ }).fill('notes-only manual edit');
  const manual = await submit(page.getByRole('button', { name: '保存修改', exact: true }), `/intraday/trades/${historical.id}`, 'PUT');
  assert.equal(manual.input.trading_day, dayA);
  assert.equal(manual.data.trades[0].trading_day, dayA);
  assert.equal(manual.data.trades[0].net_pnl, historical.net_pnl);
  assert.equal(manual.data.trades[0].opened_at, historical.opened_at);
  await setZen(true);
  await manualFromHistory();
  await privacyCards.waitFor();
  await noAmountsInDOM(historicalAmounts);

  // The journal drawer accepts notes while masked and round-trips the original amount and trading day.
  await open('journal', '?jview=sheet');
  await page.getByRole('button', { name: /打开 .*MES 单笔复盘/ }).click();
  await privacyCards.waitFor();
  await noAmountsInDOM(historicalAmounts);
  await page.getByRole('textbox', { name: '交易心得', exact: true }).fill('notes-only drawer edit');
  const drawer = await submit(page.getByRole('button', { name: '保存复盘', exact: true }), `/intraday/trades/${historical.id}/review`, 'PATCH');
  assert.equal(drawer.data.trading_day, dayA);
  assert.equal(drawer.data.net_pnl, historical.net_pnl);
  await closeModal();
  await setZen(false);
  // The same override is deliberately removable.
  await manualFromHistory();
  await page.locator('[name="trading_day"]').fill('');
  const cleared = await submit(page.getByRole('button', { name: '保存修改', exact: true }), `/intraday/trades/${historical.id}`, 'PUT');
  assert.ok(!Object.hasOwn(cleared.input, 'trading_day'));
  assert.equal(cleared.data.trades[0].trading_day, '2026-06-01');

    return { historicalNet, drawer };
  });

  await test.step("P1-01/02/03: both entry forms agree with the HTTP ledger for defaults, manual net and first-fill R", async () => {


  // P1-01 / P1-02 / P1-03: browser previews and actual request JSON against the same backend.
  await open('entry');
  await page.getByLabel('入场均价', { exact: true }).fill('100');
  await page.getByLabel('出场均价', { exact: true }).fill('110');
  await page.getByLabel(/初始止损价/).fill('95');
  await page.locator('.ix-submit-summary').getByText('+$48.30', { exact: true }).waitFor();
  const automatic = await submit(page.getByRole('button', { name: '保存交易', exact: true }), '/intraday/trades', 'POST');
  assert.ok(!Object.hasOwn(automatic.input, 'total_fees') && !Object.hasOwn(automatic.input, 'net_pnl'));
  assert.equal(automatic.data.trades[0].net_pnl, '48.3');
  await page.getByLabel('入场均价', { exact: true }).fill('100');
  await page.getByLabel('出场均价', { exact: true }).fill('110');
  await page.getByLabel(/初始止损价/).fill('95');
  await page.getByRole('checkbox', { name: '手填净盈亏', exact: true }).check();
  await historicalNet.fill('43.21');
  await page.locator('.ix-submit-summary').getByText('+$43.21', { exact: true }).waitFor();
  const manualNet = await submit(page.getByRole('button', { name: '保存交易', exact: true }), '/intraday/trades', 'POST');
  assert.equal(manualNet.input.net_pnl, '43.21');
  assert.ok(!Object.hasOwn(manualNet.input, 'realized_r'));
  assert.equal(manualNet.data.trades[0].realized_r, '1.7284');
  await page.getByRole('button', { name: /分批成交 EXECUTIONS/ }).click();
  await page.getByLabel(/初始止损价/).fill('6990');
  await page.getByRole('button', { name: '添加一腿' }).click();
  const fills = [['BUY', '2', '7000', '1'], ['BUY', '2', '7004', '2'], ['SELL', '4', '7012', '2']] as const;
  for (const [idx, [action, qty, price, fee]] of fills.entries()) {
    const leg = idx + 1;
    await page.getByLabel(`第 ${leg} 腿时间`, { exact: true }).fill(`2026-06-08T10:0${leg}`);
    await page.getByRole('group', { name: `第 ${leg} 腿方向`, exact: true }).getByRole('button', { name: action, exact: true }).click();
    await page.getByLabel(`第 ${leg} 腿手数`, { exact: true }).fill(qty);
    await page.getByLabel(`第 ${leg} 腿价格`, { exact: true }).fill(price);
    await page.getByLabel(`第 ${leg} 腿手续费`, { exact: true }).fill(fee);
  }
  await page.locator('.ix-preview').getByText('$100.00', { exact: true }).waitFor();
  await page.locator('.ix-submit-summary').getByText('+1.95R', { exact: true }).waitFor();
  const fillsSaved = await submit(page.getByRole('button', { name: '保存交易', exact: true }), '/intraday/trades', 'POST');
  assert.equal(fillsSaved.data.trades[0].initial_risk_1r, '100');
  assert.equal(fillsSaved.data.trades[0].realized_r, '1.95');
  await open('journal', '?jview=sheet');
  await page.getByRole('button', { name: /在当前表格页记一笔/ }).click();
  const quick = page.getByRole('dialog');
  await quick.getByLabel('品种').selectOption('MES');
  for (const [label, value] of [['手数', '1'], ['入场均价', '100'], ['出场均价', '110']] as const) await quick.getByLabel(label, { exact: true }).fill(value);
  await quick.getByRole('status').getByText(/手续费 \$1\.70.*\$48\.30/).waitFor();
  const quickSaved = await submit(quick.getByRole('button', { name: '保存到工作表' }), '/intraday/trades', 'POST');
  assert.ok(!Object.hasOwn(quickSaved.input, 'total_fees') && !Object.hasOwn(quickSaved.input, 'net_pnl'));
  assert.equal(quickSaved.data.trades[0].total_fees, '1.7');
  assert.equal(quickSaved.data.trades[0].net_pnl, '48.3');

  });

  const { savedMulti } = await test.step("T06-01: multi-image entry upload, history 38-field dossier, and inline QuickEdit round-trip", async () => {


  // T06-01: Multi-image upload on #entry -> post-save deep-link to #history?expand=<id> ->
  // 38-field dossier renders all images -> inline QuickEdit updates stop/grade while preserving
  // every attachment and exact net_pnl.
  await open('entry');
  await page.getByRole('button', { name: /QUICK/ }).click();
  const fileInput = page.locator('.att-editor input[type="file"]');
  await fileInput.setInputFiles([
    { name: 'htf.png', mimeType: 'image/png', buffer: tinyPNG(20, 90, 180) },
    { name: 'struct-5m.png', mimeType: 'image/png', buffer: tinyPNG(30, 160, 90) },
    { name: 'entry-1m.png', mimeType: 'image/png', buffer: tinyPNG(200, 80, 50) },
  ]);
  await page.locator('.att-thumb.is-done').nth(2).waitFor();
  await page.getByLabel('第 1 张图注').fill('1M 突破回踩入场点');
  await page.getByLabel('入场均价', { exact: true }).fill('6300');
  await page.getByLabel('出场均价', { exact: true }).fill('6320');
  const savedMulti = (await submit(page.getByRole('button', { name: '保存交易', exact: true }), '/intraday/trades', 'POST')).data.trades[0];
  assert.equal(savedMulti.attachment_count, 3);
  assert.equal(savedMulti.attachments.length, 3);

  await page.getByRole('button', { name: /在交易历史展开核对/ }).click();
  const multiDossier = page.locator(`article[aria-labelledby="dz-${savedMulti.id}"]`);
  await multiDossier.waitFor();
  await multiDossier.getByRole('heading', { name: '多图胶片 · 3 张' }).waitFor();
  await multiDossier.getByRole('button', { name: '内联快编' }).click();
  const quickForm = page.getByRole('form', { name: /内联快编/ });
  await quickForm.getByLabel('初始止损价').fill('6290');
  const updatedMulti = (await submit(quickForm.getByRole('button', { name: '保存快编' }), `/intraday/trades/${savedMulti.id}`, 'PUT')).data.trades[0];
  assert.equal(updatedMulti.attachments.length, 3);
  assert.equal(updatedMulti.net_pnl, savedMulti.net_pnl);
  assert.equal(updatedMulti.initial_stop_price, '6290');

    return { savedMulti };
  });

  await test.step("T06-02: Cmd+K command palette and analytics -> history -> journal trade deep-link", async () => {


  // T06-02: Cmd/Ctrl+K command palette + #analytics -> #history -> #journal?trade= cross-page linkage.
  await page.keyboard.press('Control+k');
  const cmdDlg = page.locator('dialog[open]');
  await cmdDlg.waitFor();
  await page.keyboard.press('Escape');
  await assert.rejects(() => cmdDlg.waitFor({ state: 'visible', timeout: 500 }));

  await open('analytics');
  await page.getByLabel('统计区间').getByRole('button', { name: '全部', exact: true }).click();
  const drillBtn = page.getByRole('button', { name: /看 \d+ 笔/ }).first();
  await drillBtn.waitFor();
  await drillBtn.click();
  await page.waitForFunction(() => window.location.hash === '#history');
  await open('journal', `?date=${savedMulti.trading_day}&wb=${book}&jview=day&trade=${savedMulti.id}`);
  await page.locator(`[id*="${savedMulti.id}"], article, section`).first().waitFor();

  });

  const { historicalBefore } = await test.step("T07-01a: Cmd+K new trade clears ?edit, aborts the in-flight edit load and saves as a new trade", async () => {


  // T07-01 (a): Cmd+K 「新建一笔交易」 drops ?edit and edit mode together. Two cases: a loaded edit form, and
  // an edit whose GET is still in flight (it must be aborted, not applied after the switch).
  const newTradeFromPalette = async () => {
    await page.keyboard.press('Control+k');
    await page.locator('dialog[open]').getByRole('option', { name: /新建一笔交易/ }).click();
    await page.waitForFunction(() => !new URLSearchParams(window.location.search).has('edit'));
  };
  const assertNewTradeMode = async () => {
    await page.getByRole('heading', { name: '交易录入', exact: true }).waitFor();
    await page.getByRole('button', { name: '保存交易', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '编辑交易', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '保存修改', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '放弃编辑', exact: true }).count(), 0);
  };
  const historicalBefore = await api('GET', `/intraday/trades/${historical.id}`);
  await open('entry', `?edit=${historical.id}`);
  await page.getByRole('heading', { name: '编辑交易', exact: true }).waitFor();
  await page.getByRole('button', { name: '保存修改', exact: true }).waitFor();
  await newTradeFromPalette();
  await assertNewTradeMode();
  await page.getByRole('button', { name: /QUICK/ }).click();
  await waitValue(page.getByLabel('入场均价', { exact: true }), '');
  await page.getByLabel('入场均价', { exact: true }).fill('6300');
  await page.getByLabel('出场均价', { exact: true }).fill('6305');
  const afterSwitch = await submit(page.getByRole('button', { name: '保存交易', exact: true }), '/intraday/trades', 'POST');
  assert.notEqual(afterSwitch.data.trades[0].id, historical.id);
  assert.deepEqual(await api('GET', `/intraday/trades/${historical.id}`), historicalBefore, 'the previously edited trade must stay untouched');

  const tradePattern = `**/api/v1/intraday/trades/${historical.id}`;
  let releaseTrade!: () => void, markTradeRequested!: () => void;
  const heldTrade = new Promise<void>((resolve) => { releaseTrade = resolve; });
  const tradeRequested = new Promise<void>((resolve) => { markTradeRequested = resolve; });
  const holdTrade = async (route: Route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    markTradeRequested();
    try {
      const upstream = await route.fetch();
      await heldTrade;
      await route.fulfill({ response: upstream });
    } catch { /* the page aborted this read; nothing left to answer */ }
  };
  await page.route(tradePattern, holdTrade);
  try {
    await open('entry', `?edit=${historical.id}`);
    await tradeRequested;
    await page.getByText('正在读取待编辑交易…', { exact: true }).waitFor();
    const aborted = page.waitForEvent('requestfailed', (request) => request.url().endsWith(`/intraday/trades/${historical.id}`));
    await newTradeFromPalette();
    await aborted;
    await assertNewTradeMode();
  } finally {
    releaseTrade();
  }
  await page.unroute(tradePattern, holdTrade);
  await assertNewTradeMode();

    return { historicalBefore };
  });

  const { urlParam } = await test.step("T07-01b: popstate (back / forward) restores date and workbook exactly as the URL says", async () => {


  // T07-01 (b): back / forward (popstate) restores the shell date and workbook from the URL.
  const otherBook = (await api('GET', '/journal/workbooks')).find((w: { name: string; id: string }) => w.name === '另一张审查工作表').id;
  const topBook = page.locator('.topbar select.workbook-control');
  const topDate = page.locator('.topbar button[aria-label="日期"]');
  const urlParam = (key: string) => page.evaluate((k) => new URLSearchParams(window.location.search).get(k), key);
  await open('journal', `?jview=day&date=${dayB}&wb=${otherBook}`);
  await waitValue(topBook, otherBook);
  await waitText(topDate, dayB);
  await page.locator('#sidebar').getByRole('link', { name: '交易历史' }).click();
  await page.waitForFunction(() => window.location.hash === '#history');
  await topBook.selectOption('');
  const historicalDay = historicalBefore.trading_day;
  await page.getByRole('button', { name: `展开 MES ${historicalDay} 明细` }).click();
  await page.getByRole('button', { name: `打开 ${historicalDay.slice(5)} 复盘` }).click();
  await page.waitForFunction(() => window.location.hash === '#journal');
  await waitValue(topBook, book);
  await waitText(topDate, historicalDay);
  await page.goBack();
  await page.waitForFunction(() => window.location.hash === '#history');
  await waitValue(topBook, '');
  assert.equal(await urlParam('wb'), null);
  await page.goBack();
  await page.waitForFunction(() => window.location.hash === '#journal');
  await waitText(topDate, dayB);
  await waitValue(topBook, otherBook);
  assert.equal(await page.getByRole('tab', { name: /另一张审查工作表/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await urlParam('date'), dayB);
  assert.equal(await urlParam('wb'), otherBook);
  await page.goForward();
  await page.goForward();
  await page.waitForFunction(() => window.location.hash === '#journal');
  await waitText(topDate, historicalDay);
  await waitValue(topBook, book);

    return { urlParam };
  });

  await test.step("T08-01a: #history scrolls as a page, the header sticks to the viewport and an opened dossier lands fully on screen", async () => {


  // T08-01 (a): #history is a natural page scroll. Filters and summary leave the viewport, the table header
  // sticks to the viewport top, and the table box itself never scrolls vertically.
  for (let i = 0; i < 30; i++) {
    const minute = String(i).padStart(2, '0');
    await api('POST', '/intraday/trades', {
      mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: i % 2 ? 'SHORT' : 'LONG', opened_at: `2026-07-01T14:${minute}:00Z`,
      trading_day: '2026-07-01', total_qty: '1', avg_entry_price: '6300', avg_exit_price: i % 2 ? '6296' : '6304', initial_stop_price: i % 2 ? '6305' : '6295',
    });
  }
  await open('history');
  const historyTable = page.locator('.ix-history-table');
  await page.locator('tr.ix-row').nth(25).waitFor();
  await page.waitForFunction(() => document.querySelector('.ix-history-table')?.getAttribute('data-fit') === 'true');
  const boxModel = () => historyTable.evaluate((el) => ({ overflowY: getComputedStyle(el).overflowY, scrollH: el.scrollHeight, clientH: el.clientHeight }));
  const box = await boxModel();
  assert.ok(!['auto', 'scroll'].includes(box.overflowY), `history table must not be a vertical scroller: ${box.overflowY}`);
  assert.ok(box.scrollH <= box.clientH + 1, `history table has an inner vertical scroll: ${box.scrollH} > ${box.clientH}`);
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.waitForFunction(() => window.scrollY >= 499);
  for (const selector of ['.ix-history-filters', '.ix-history-summary']) {
    const rect = await page.locator(selector).boundingBox();
    assert.ok(rect && rect.y < 0 && rect.y + rect.height <= 0, `${selector} must scroll out above the viewport: ${JSON.stringify(rect)}`);
  }
  const headCell = page.locator('.ix-history-table thead th').first();
  const stuck = await headCell.boundingBox();
  assert.ok(stuck && Math.abs(stuck.y) <= 2, `history header must stick to the viewport top: ${JSON.stringify(stuck)}`);
  // Opening a row whose dossier would run past the window parks the row right under the sticky header.
  await page.evaluate(() => window.scrollTo(0, 0));
  const lowRow = page.locator('tr.ix-row').nth(8);
  await lowRow.locator('td').nth(1).click();
  await page.locator('.ix-detail-row article.dz').waitFor();
  await page.waitForFunction(() => {
    const row = document.querySelector('tr.ix-row.is-open');
    const head = document.querySelector('.ix-history-table thead th');
    if (!row || !head || window.scrollY === 0) return false;
    return Math.abs(head.getBoundingClientRect().y) <= 2 && Math.abs(row.getBoundingClientRect().y - head.getBoundingClientRect().bottom) <= 4;
  });
  const dossier = await page.locator('.ix-detail-row').boundingBox();
  assert.ok(dossier && dossier.y + dossier.height <= 1000, `the opened dossier must fit on one screen: ${JSON.stringify(dossier)}`);

  });

  await test.step("T08-01b: theme and R/$ pills flip on a click anywhere, including the already-active glyph", async () => {


  // T08-01 (b): topbar binary switches are one button each; any click flips the value, even on the active glyph.
  const html = page.locator('html');
  const themeToggle = page.locator('.topbar .pill-toggle[aria-label^="界面主题"]');
  const unitToggle = page.locator('.topbar .pill-toggle[aria-label^="计价单位"]');
  const clickSide = async (toggle: Locator, side: string | null) => {
    const rect = await toggle.boundingBox();
    assert.ok(rect, 'toggle must be visible');
    await toggle.click({ position: { x: side === 'start' ? 8 : rect.width - 8, y: rect.height / 2 } });
  };
  assert.equal(await html.getAttribute('data-theme'), 'light');
  assert.equal(await page.locator('.topbar .pill-toggle').count(), 2);
  await clickSide(themeToggle, 'start'); // the sun half, already active in light mode
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.locator('.topbar .pill-toggle[aria-label^="界面主题"]:enabled:not([aria-busy])').waitFor();
  await clickSide(themeToggle, 'end'); // the moon half, already active in dark mode
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  assert.equal((await api('GET', '/settings/app-prefs')).theme, 'light');
  const unitBefore = (await api('GET', '/settings/app-prefs')).unit;
  const activeSide = await unitToggle.getAttribute('data-active');
  await page.locator('.topbar .pill-toggle[aria-label^="计价单位"]:enabled:not([aria-busy])').waitFor();
  await clickSide(unitToggle, activeSide); // the highlighted unit itself
  await page.waitForFunction((side) => document.querySelector('.topbar .pill-toggle[aria-label^="计价单位"]')?.getAttribute('data-active') !== side, activeSide);
  assert.notEqual((await api('GET', '/settings/app-prefs')).unit, unitBefore);
  await page.locator('.topbar .pill-toggle[aria-label^="计价单位"]:enabled:not([aria-busy])').waitFor();
  await clickSide(unitToggle, activeSide === 'start' ? 'end' : 'start');
  await page.waitForFunction((side) => document.querySelector('.topbar .pill-toggle[aria-label^="计价单位"]')?.getAttribute('data-active') === side, activeSide);
  assert.equal((await api('GET', '/settings/app-prefs')).unit, unitBefore);

  });

  await test.step("T08-01c: selects keep a chevron gutter; #entry direction splits 50/50 with long green and short red", async () => {


  // T08-01 (c): native selects carry the chevron with a real end gutter; the entry direction control splits
  // its track 50/50 and shows long green / short red.
  for (const selector of ['.topbar select.workbook-control', '.ix-history-filters select.ix-select']) {
    const style = await page.locator(selector).first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { appearance: cs.appearance, padEnd: parseFloat(cs.paddingRight), image: cs.backgroundImage };
    });
    assert.equal(style.appearance, 'none', `${selector} must drop the native arrow`);
    assert.ok(style.padEnd >= 30, `${selector} needs a chevron gutter: ${style.padEnd}px`);
    assert.ok(style.image.includes('svg'), `${selector} must draw the shared chevron`);
  }
  await open('entry');
  await page.getByRole('button', { name: /QUICK/ }).click();
  const direction = page.locator('fieldset.ix-seg[aria-label="方向"]');
  const segment = await direction.evaluate((track) => {
    const cs = getComputedStyle(track);
    const inner = track.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const widths = [...track.querySelectorAll(':scope > button')].map((b) => b.getBoundingClientRect().width);
    return { inner, widths, gap: parseFloat(cs.columnGap) || 0 };
  });
  assert.equal(segment.widths.length, 2);
  assert.ok(Math.abs(segment.widths[0]! - segment.widths[1]!) <= 1, `long / short must be equal halves: ${segment.widths}`);
  assert.ok(Math.abs(segment.widths[0]! + segment.widths[1]! + segment.gap - segment.inner) <= 1, `long / short must fill the track: ${JSON.stringify(segment)}`);
  const tokenColor = (token: string) => page.evaluate((name) => {
    const probe = document.createElement('i');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, token);
  const longButton = direction.getByRole('button', { name: /做多/ });
  const shortButton = direction.getByRole('button', { name: /做空/ });
  // Segments animate background-color, so wait for the settled colour instead of sampling mid-transition.
  const settles = async (button: Locator, prop: 'backgroundColor' | 'color', expected: string) => {
    const handle = await button.elementHandle();
    await page.waitForFunction(({ el, key, value }) => el !== null && getComputedStyle(el)[key] === value, { el: handle, key: prop, value: expected })
      .catch(async () => assert.fail(`${prop} never became ${expected}: ${await button.evaluate((el, key) => getComputedStyle(el)[key], prop)}`));
    await handle?.dispose();
  };
  await longButton.click();
  await settles(longButton, 'backgroundColor', await tokenColor('--positive'));
  await settles(longButton, 'color', await tokenColor('--on-positive'));
  await shortButton.click();
  await settles(shortButton, 'backgroundColor', await tokenColor('--negative'));
  await settles(shortButton, 'color', await tokenColor('--on-negative'));
  await page.mouse.move(0, 0);
  await settles(longButton, 'backgroundColor', 'rgba(0, 0, 0, 0)');

  });

  const { ovStats } = await test.step("T09-01a: stats_only workbook parity, >200 full-set HistorySummary, and R-mode valid_r_count denominator", async () => {


  // T09-01 (a): stats_only workbook parity, >200 pagination full-set HistorySummary, and R-mode valid_r_count denominator.
  const simBook = await api('POST', '/journal/workbooks', { name: '模拟沙盒不计统计', kind: 'SIM', include_in_stats: false, is_archived: false, sort_order: 99 });
  await api('POST', '/intraday/trades', {
    mode: 'QUICK', workbook_id: simBook.id, symbol: 'MNQ', direction: 'LONG', opened_at: '2026-07-02T14:00:00Z',
    trading_day: '2026-07-02', total_qty: '1', avg_entry_price: '20000', avg_exit_price: '20100', net_pnl: '9999.00',
  });
  // Seed enough LIVE trades so total exceeds PAGE=200 and verify HistorySummary reports all matched trades, not just 200.
  for (let i = 0; i < 180; i++) {
    const hh = String(14 + Math.floor(i / 60)).padStart(2, '0');
    const mm = String(i % 60).padStart(2, '0');
    await api('POST', '/intraday/trades', {
      mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', opened_at: `2026-07-03T${hh}:${mm}:00Z`,
      trading_day: '2026-07-03', total_qty: '1', avg_entry_price: '6300', avg_exit_price: '6302', initial_stop_price: '6298', net_pnl: '10.00',
    });
  }
  const ovStats = await api('GET', '/analytics/overview?unit=%24');
  await open('history');
  await page.locator('.topbar select.workbook-control').selectOption('');
  await page.waitForFunction((expected) => {
    const dds = [...document.querySelectorAll('.ix-history-summary dd')].map((el) => el.textContent?.trim());
    return dds[0] === String(expected);
  }, ovStats.kp_is.trade_count);
  assert.ok(ovStats.kp_is.trade_count > 205, `expected >205 live trades, got ${ovStats.kp_is.trade_count}`);
  assert.equal(await page.locator('tr.ix-row').count(), 200, 'table renders first 200-row page while summary reflects full matched set');
  await page.getByRole('button', { name: '含模拟/演练表', exact: true }).click();
  await page.waitForFunction((expected) => {
    const dds = [...document.querySelectorAll('.ix-history-summary dd')].map((el) => el.textContent?.trim());
    return dds[0] === String(expected);
  }, ovStats.kp_is.trade_count + 1);
  await page.getByRole('button', { name: '含模拟/演练表', exact: true }).click();
  await open('analytics');
  await page.locator('.topbar .pill-toggle[aria-label^="计价单位"]:enabled:not([aria-busy])').click();
  const ovR = await api('GET', '/analytics/overview?unit=R');
  await page.waitForFunction((validR) => (document.querySelector('.an-formula')?.textContent || '').includes(`/${validR}`), ovR.kp_is.valid_r_count);
  const formulaText = await page.locator('.an-formula').innerText();
  assert.ok(formulaText.includes(`/${ovR.kp_is.valid_r_count}`), `R-mode formula must divide by valid_r_count (${ovR.kp_is.valid_r_count}): ${formulaText}`);
  assert.ok(!formulaText.includes(`/${ovR.kp_is.trade_count}`) || ovR.kp_is.valid_r_count === ovR.kp_is.trade_count, 'R-mode formula must not divide by total trade_count when missing-R trades exist');
  await page.locator('.topbar .pill-toggle[aria-label^="计价单位"]:enabled:not([aria-busy])').click();
  await page.waitForFunction(() => document.querySelector('.topbar .pill-toggle[aria-label^="计价单位"]')?.getAttribute('data-active') === 'end');

    return { ovStats };
  });

  await test.step("T09-01c: InfoTip focus/Escape, DatePopover dialog keyboard dismissal, and zero native chart title obstruction", async () => {


  // T09-01 (c): InfoTip keyboard focus + Escape, DateFieldPopover interaction, and zero native canvas title obstruction.
  await open('stocks-overview');
  await page.locator('.pf-tchart-host').first().waitFor();
  assert.equal(await page.locator('.pf-tchart-host').first().getAttribute('title'), null, 'stock time chart host must not carry an obstructing native title');
  const firstTipBtn = page.locator('.dd-infotip-btn').first();
  await firstTipBtn.focus();
  await page.locator('.dd-infotip-bubble[role="tooltip"]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dd-infotip-bubble[role="tooltip"]'));

  await open('journal', `?jview=day&date=${dayA}&wb=${book}`);
  const topDateBtn = page.locator('.topbar button[aria-label="日期"]');
  await topDateBtn.click();
  const dateDialog = page.getByRole('dialog', { name: '日期' });
  await dateDialog.waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dd-date-pop'));

  });

  await test.step("T09-01d: 375px zero-overflow & fixed drawer, 1440x900 above-the-fold fit, and 3440px form vs dashboard width hierarchy", async () => {


  // T09-01 (d): Multi-viewport invariants across 375x812 (zero overflow, modal drawer, lesson input width), 1440x900 (fold & single-row KPIs), and 3440x1440 (narrow forms vs wide dashboards).
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [h, q] of [['overview', ''], ['journal', `?jview=day&date=${dayA}&wb=${book}`], ['stocks-overview', ''], ['stocks-holdings', ''], ['stocks-performance', ''], ['stocks-activities', ''], ['settings', '']] as const) {
    await open(h, q);
    await page.waitForLoadState('networkidle');
    const w = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.equal(w.scroll, w.inner, `#${h} overflowed horizontally at 375px: ${JSON.stringify(w)}`);
  }
  // Verify mobile drawer does not push .topbar off-screen, and #journal lesson input has usable width at 375px.
  await open('journal', `?jview=day&date=${dayA}&wb=${book}`);
  const navBtn = page.locator('.topbar button[aria-controls="sidebar"]').first();
  if (await navBtn.count()) {
    await navBtn.click();
    const topbarY = await page.locator('.topbar').evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const sidePos = await page.locator('#sidebar').evaluate((el) => getComputedStyle(el).position);
    assert.equal(topbarY, 0, `mobile drawer must not push topbar down: top=${topbarY}`);
    assert.equal(sidePos, 'fixed', `mobile sidebar must be a fixed overlay drawer: ${sidePos}`);
    await page.keyboard.press('Escape');
  }
  const addLessonBtn = page.getByRole('button', { name: /添加教训|新增教训/ });
  if (await addLessonBtn.count()) {
    await addLessonBtn.first().click();
    const lessonW = await page.locator('.jr-lesson input').first().evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(lessonW >= 180, `375px lesson input must remain wide enough to type: ${lessonW}px`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await open('overview');
  await page.locator('.ix-equity canvas, .ix-equity .ix-empty').first().waitFor();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const ovFold = await page.evaluate(() => {
    const eq = document.querySelector('.ix-equity')?.getBoundingClientRect();
    const cal = document.querySelector('.ix-calendar')?.getBoundingClientRect();
    return { eqBottom: eq?.bottom ?? 9999, calBottom: cal?.bottom ?? 9999 };
  });
  assert.ok(ovFold.eqBottom <= 900 && ovFold.calBottom <= 900, `#overview main cards must fit above 900px fold at 1440x900: ${JSON.stringify(ovFold)}`);

  await open('stocks-overview');
  await page.locator('.pf-kpi').nth(5).waitFor();
  const kpiTops = await page.evaluate(() => [...document.querySelectorAll('.pf-kpi')].slice(0, 6).map((el) => Math.round(el.getBoundingClientRect().top)));
  assert.ok(Math.max(...kpiTops) - Math.min(...kpiTops) <= 4, `#stocks-overview 6 KPIs must stay on a single row at 1440x900: ${JSON.stringify(kpiTops)}`);

  await page.setViewportSize({ width: 3440, height: 1440 });
  await open('settings');
  const settingsW = await page.locator('#page-content').evaluate((el) => Math.round(el.getBoundingClientRect().width));
  await open('overview');
  const overviewW = await page.locator('#page-content').evaluate((el) => Math.round(el.getBoundingClientRect().width));
  assert.ok(settingsW <= 1300, `#settings should cap at comfortable reading width on 3440px: ${settingsW}px`);
  assert.ok(overviewW > settingsW + 400, `dashboard #overview should expand wider than form/settings on 3440px: ${overviewW}px vs ${settingsW}px`);
  await page.setViewportSize({ width: 1440, height: 1000 });

  });

  await test.step("T09-02a: #history expand keeps stats_only scope, DatePopover traps/restores focus & supports open-ended ranges, and InfoTip is hoverable", async () => {


  // T09-02 (a): #history row expand preserves stats_only scope (zero list refetch), DatePopover focus trap/restore + open-ended ranges, and InfoTip hover persistence.
  await open('history');
  await page.locator('.topbar select.workbook-control').selectOption('');
  await page.waitForFunction((expected) => {
    const dds = [...document.querySelectorAll('.ix-history-summary dd')].map((el) => el.textContent?.trim());
    return dds[0] === String(expected);
  }, ovStats.kp_is.trade_count);
  let historyListFetches = 0;
  const countListFetch = (req: Request) => {
    const u = req.url();
    if (u.includes('/api/v1/intraday/trades?') || u.endsWith('/api/v1/intraday/trades')) historyListFetches += 1;
  };
  page.on('request', countListFetch);
  try {
    await page.locator('tr.ix-row').first().locator('td').nth(1).click();
    await page.locator('.ix-detail-row article.dz').waitFor();
    assert.ok((await urlParam('expand')) !== null, 'expanding a row must record expand=<id> in URL');
    assert.equal(historyListFetches, 0, `expanding a row must not refetch the history list: ${historyListFetches}`);
    const countAfterExpand = await page.locator('.ix-history-summary dd').first().textContent();
    assert.equal(countAfterExpand?.trim(), String(ovStats.kp_is.trade_count), 'expanding a row must keep stats_only matched count without mixing SIM trades');
    await page.locator('tr.ix-row').first().locator('td').nth(1).click();
    await page.waitForFunction(() => !document.querySelector('.ix-detail-row'));
  } finally {
    page.off('request', countListFetch);
  }

  // Open-ended DateRangePopover: start-only ("2026-07-03 起") and end-only ("至 2026-07-01").
  const rangeTrigger = page.locator('button[aria-label="交易日期区间"]');
  await rangeTrigger.click();
  const rangeDlg = page.getByRole('dialog', { name: '交易日期区间' });
  await rangeDlg.waitFor();
  await page.waitForFunction(() => document.querySelector('.dd-date-pop')?.contains(document.activeElement));
  // Navigate calendar to 2026-07 if needed, pick 2026-07-03 as start-only, and click 应用.
  while (!(await rangeDlg.locator('strong').filter({ hasText: '2026 年 07 月' }).count())) {
    const curTitle = await rangeDlg.locator('.dd-date-nav strong').innerText();
    await rangeDlg.getByRole('button', { name: curTitle < '2026 年 07 月' ? '下个月' : '上个月' }).click();
  }
  await rangeDlg.getByRole('button', { name: '2026-07-03', exact: true }).click();
  await rangeDlg.getByRole('button', { name: '应用', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.dd-date-pop'));
  assert.equal(await urlParam('from'), '2026-07-03');
  assert.equal(await urlParam('to'), null, 'start-only range must keep end date open');
  assert.ok(await rangeTrigger.evaluate((el) => el === document.activeElement), 'closing DateRangePopover via Apply must restore focus to trigger');

  await rangeTrigger.click();
  await rangeDlg.waitFor();
  await rangeDlg.getByRole('button', { name: '清空开始日期' }).click();
  await rangeDlg.locator('.dd-date-slot-select', { hasText: '结束日期' }).click();
  await rangeDlg.getByRole('button', { name: '2026-07-01', exact: true }).click();
  await rangeDlg.getByRole('button', { name: '应用', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.dd-date-pop'));
  assert.equal(await urlParam('from'), null, 'end-only range must keep start date open');
  assert.equal(await urlParam('to'), '2026-07-01');
  await page.getByRole('button', { name: '清空交易日期区间' }).click();
  assert.equal(await urlParam('to'), null);

  // DateFieldPopover focus trap (Tab stays inside dialog) & Escape restores focus; InfoTip remains open when hovering bubble.
  await open('journal', `?jview=day&date=${dayA}&wb=${book}`);
  const topDateTrigger = page.locator('.topbar button[aria-label="日期"]');
  await topDateTrigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: '日期' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.dd-date-pop')?.contains(document.activeElement));
  assert.equal(await page.locator('.dd-date-pop').getByRole('button', { name: dayA, exact: true }).getAttribute('aria-pressed'), 'true');
  for (let i = 0; i < 18; i++) {
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => Boolean(document.querySelector('.dd-date-pop')?.contains(document.activeElement))), 'Tab focus must stay trapped inside open DateFieldPopover');
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dd-date-pop'));
  assert.ok(await topDateTrigger.evaluate((el) => el === document.activeElement), 'Escape must restore focus to DateFieldPopover trigger');

  await open('stocks-overview');
  const tipBtn = page.locator('.dd-infotip-btn').first();
  await page.clock.install();
  await tipBtn.hover();
  const bubble = page.locator('.dd-infotip-bubble[role="tooltip"]');
  await bubble.waitFor();
  const bBox = await bubble.boundingBox();
  assert.ok(bBox, 'InfoTip bubble must have geometry');
  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.clock.fastForward(180);
  assert.equal(await bubble.count(), 1, 'InfoTip bubble must stay open while pointer hovers inside tooltip content');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dd-infotip-bubble[role="tooltip"]'));

  });

});
