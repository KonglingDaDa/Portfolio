import assert from 'node:assert/strict';
import { test, seedBaseline } from './helpers/harness';
import type { Locator, Request, Route } from '@playwright/test';

// Each domain owns a fresh Go process, database and browser context. Steps preserve
// the original hardreview assertion IDs and timing barriers for trace navigation.
test('stocks-fifo-privacy', async ({ page, app, ui }) => {
  const { api } = app;
  const { account, stock } = await seedBaseline(app);
  const { open, waitValue, eye, waitZen, setZen, privacyCards, apiPath, submit, noAmountsInDOM } = ui;
  const { stockAmounts, aaplDossier, aaplToggle } = await test.step("R2-P1: stock activity note edit preserves exact subsecond/DST timestamp and FIFO realized PnL", async () => {


  // Stock editors are inline (no dialogs since T05). Delay a real PATCH response so an inline
  // editor opens with actual amounts before React receives the new privacy preference; the
  // editor must then be swapped for the privacy notice (removed, not styled hidden).
  const closeEditor = () => page.keyboard.press('Escape');
  const toggleWhileEditorOpens = async (show: () => Promise<void>, read: Locator, value: string, amounts: string[]) => {
    const pattern = '**/api/v1/settings/app-prefs';
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const handler = async (route: Route) => {
      if (route.request().method() !== 'PATCH') { await route.continue(); return; }
      const upstream = await route.fetch();
      await held;
      await route.fulfill({ response: upstream });
    };
    await page.route(pattern, handler);
    try {
      await eye.click();
      try {
        await show();
        await waitValue(read, value);
      } finally {
        release();
      }
      await waitZen(true);
    } finally {
      await page.unroute(pattern, handler);
    }
    await privacyCards.first().waitFor();
    assert.equal(await read.count(), 0);
    await noAmountsInDOM(amounts);
    await closeEditor();
    await setZen(false);
  };
  const stockAmounts = [stock.price, stock.fee, stock.net_amount, '292.123456', '435.654321'];
  await open('stocks-activities');
  const activityEdit = page.getByRole('button', { name: /^编辑 .*买入/ });
  const stockPrice = page.getByRole('region', { name: /^编辑流水 / }).getByLabel('成交价（USD）', { exact: true });
  await toggleWhileEditorOpens(() => activityEdit.click(), stockPrice, stock.price, stockAmounts);
  await setZen(true);
  assert.ok(await activityEdit.isDisabled());
  await noAmountsInDOM(stockAmounts);
  await setZen(false);
  // Holdings: the row keeps its "手动改价 AAPL" button, which now unfolds the inline dossier's quote form.
  const aaplDossier = page.getByRole('region', { name: 'AAPL 持仓档案' });
  const aaplToggle = page.getByRole('button', { name: '展开 AAPL 档案', exact: true });
  const expandAAPL = async () => { if (await aaplToggle.getAttribute('aria-expanded') !== 'true') await aaplToggle.click(); };
  await open('stocks-holdings');
  await toggleWhileEditorOpens(() => page.getByRole('button', { name: '手动改价 AAPL', exact: true }).click(),
    aaplDossier.getByLabel('收盘价（USD）', { exact: true }), stock.price, stockAmounts);
  await open('stocks-holdings');
  await toggleWhileEditorOpens(expandAAPL, aaplDossier.getByLabel(/计划止损价（USD）/), '292.123456', stockAmounts);
  // Round 2 P1 regression: editing only notes on a stock activity MUST preserve exact seconds,
  // subseconds, and DST repeated-hour fold without reordering FIFO lots or altering Realized PnL.
  const fifoAcc = await api('POST', '/stocks/accounts', { name: 'FIFO Timestamp Precision', currency: 'USD' });
  await api('POST', '/stocks/activities', {
    account_id: fifoAcc.id, activity_type: 'BUY', symbol: 'MSFT', occurred_at: '2026-11-01T05:30:10.125Z', // 01:30:10 EDT (fold 1)
    qty: '1', price: '100', fee: '0', net_amount: '-100', notes_md: 'lot1',
  });
  const lot2 = await api('POST', '/stocks/activities', {
    account_id: fifoAcc.id, activity_type: 'BUY', symbol: 'MSFT', occurred_at: '2026-11-01T05:30:20.875Z', // 01:30:20.875 EDT (same minute!)
    qty: '1', price: '200', fee: '0', net_amount: '-200', notes_md: 'lot2-before',
  });
  await api('POST', '/stocks/activities', {
    account_id: fifoAcc.id, activity_type: 'SELL', symbol: 'MSFT', occurred_at: '2026-11-01T15:01:00Z',
    qty: '1', price: '300', fee: '0', net_amount: '300', notes_md: 'sell1',
  });
  const beforeHold = (await api('GET', `/stocks/holdings?account_id=${fifoAcc.id}&status=OPEN`))[0];
  assert.equal(beforeHold.realized_pnl, '200');
  assert.equal(beforeHold.cost_basis, '200');

  await open('stocks-activities');
  await page.reload();
  await page.getByLabel('股票账户').selectOption(fifoAcc.id);
  const editLot2 = page.locator('tr', { hasText: 'lot2-before' }).getByRole('button', { name: /^编辑 / });
  await editLot2.click();
  const editDlg = page.getByRole('region', { name: /^编辑流水 / });
  await editDlg.getByText('未改动将精确保留', { exact: false }).waitFor();
  await editDlg.getByLabel(/备注/).fill('lot2-note-updated');
  const putDone = submit(editDlg.getByRole('button', { name: '保存修改' }), `/stocks/activities/${lot2.id}`, 'PUT');
  const updatedLot2 = (await putDone).data;
  assert.equal(updatedLot2.occurred_at, '2026-11-01T05:30:20.875Z');
  assert.equal(updatedLot2.notes_md, 'lot2-note-updated');

  const afterHold = (await api('GET', `/stocks/holdings?account_id=${fifoAcc.id}&status=OPEN`))[0];
  assert.equal(afterHold.realized_pnl, '200');
  assert.equal(afterHold.cost_basis, '200');

    return { stockAmounts, aaplDossier, aaplToggle };
  });

  await test.step("T05-01: focus deep link auto-expands the inline dossier (no drawer)", async () => {


  // T05-01: ?focus=<account>:<SYMBOL> (via the #stocks-positions alias) switches to that account,
  // unfolds the inline dossier and leaves no right-side drawer or modal behind.
  await open('stocks-positions', `?focus=${account.id}:AAPL`);
  await aaplDossier.waitFor();
  assert.equal(await aaplToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('dialog[open], .pf-dialog--drawer').count(), 0);

  });

  await test.step("T05-02: dry-run oversell shows the inventory error inline and writes nothing", async () => {


  // T05-02: an oversell in the inline 减仓 form is rejected by dry-run with the ledger's own
  // message, shown in place, and nothing is written.
  const posted: string[] = [];
  const watchPosts = (request: Request) => { if (apiPath('/stocks/activities', 'POST')(request)) posted.push(request.url()); };
  page.on('request', watchPosts);
  await aaplDossier.getByRole('button', { name: '减仓', exact: true }).click();
  const sellForm = page.getByRole('region', { name: '减仓 AAPL' });
  await sellForm.getByLabel('股数', { exact: true }).fill('5');
  await sellForm.getByRole('alert').filter({ hasText: /only 1 are available/ }).waitFor();
  page.off('request', watchPosts);
  assert.deepEqual(posted, []);
  const unchanged = (await api('GET', `/stocks/holdings?account_id=${account.id}&status=OPEN`))[0];
  assert.equal(unchanged.qty, '1');
  assert.equal((await api('GET', `/stocks/activities?account_id=${account.id}`)).total, 1);

  });

  await test.step("T05-03: privacy mode keeps ruler / treemap / chart labels percentage-only on all four stock pages", async () => {


  // T05-03: in privacy mode the new money surfaces (price ruler, treemap, sparkline, weight bar,
  // charts) expose percentages only, and the whole-document scan stays clean on every stock page.
  await setZen(true);
  for (const hash of ['stocks-holdings', 'stocks-overview', 'stocks-performance', 'stocks-activities']) {
    await open(hash);
    await page.waitForLoadState('networkidle');
    if (hash !== 'stocks-activities') await page.locator('[role="img"][aria-label]').first().waitFor();
    const labels = await page.$$eval('[role="img"][aria-label]', (els) => els.map((el) => el.getAttribute('aria-label') ?? ''));
    for (const label of labels) assert.ok(!/\$\s?\d/.test(label), `${hash}: amount in chart label: ${label}`);
    await noAmountsInDOM(stockAmounts);
  }
  assert.ok(await page.getByRole('button', { name: '记一笔', exact: true }).first().isDisabled());
  await setZen(false);

  });

  await test.step("T07-01c: dry-run hides the stale 1-share impact while the 2-share replay is pending, then shows only the new result", async () => {


  // T07-01 (c): changing the sell quantity hides the old dry-run result at once; the held second
  // response is the only one ever shown for 2 shares.
  await api('POST', '/stocks/activities', {
    account_id: account.id, activity_type: 'BUY', symbol: 'AAPL', occurred_at: '2026-06-05T14:00:00Z',
    qty: '2', price: '380', fee: '0', net_amount: '-760',
  });
  await open('stocks-holdings', `?focus=${account.id}:AAPL`);
  await aaplDossier.waitFor();
  await aaplDossier.getByRole('button', { name: '减仓', exact: true }).click();
  const sellRegion = page.getByRole('region', { name: '减仓 AAPL' });
  const impact = sellRegion.locator('.pf-impact');
  const sellQty = sellRegion.getByLabel('股数', { exact: true });
  await sellQty.fill('1');
  await impact.locator('.pf-impact-lots').filter({ hasText: /^FIFO 扣减：2026-06-02 批 1 股（[^；]*$/ }).waitFor();
  const dryRunPattern = '**/api/v1/stocks/activities/dry-run';
  let releaseDryRun!: () => void, markDryRun!: (qty: string) => void;
  const heldDryRun = new Promise<void>((resolve) => { releaseDryRun = resolve; });
  const dryRunRequested = new Promise<string>((resolve) => { markDryRun = resolve; });
  const holdDryRun = async (route: Route) => {
    markDryRun(route.request().postDataJSON().input.qty);
    try {
      const upstream = await route.fetch();
      await heldDryRun;
      await route.fulfill({ response: upstream });
    } catch { /* superseded by a newer input */ }
  };
  await page.route(dryRunPattern, holdDryRun);
  try {
    await sellQty.fill('2');
    // Before the debounce even fires, the one-share result is gone.
    await impact.getByText('正在重算 FIFO 影响…', { exact: true }).waitFor();
    assert.equal(await impact.locator('.pf-impact-lots, .pf-impact-fact').count(), 0);
    assert.equal(await dryRunRequested, '2');
    // While the second response is held, still nothing from the first one.
    assert.equal(await impact.getByText('正在重算 FIFO 影响…', { exact: true }).count(), 1);
    assert.equal(await impact.locator('.pf-impact-lots, .pf-impact-fact').count(), 0);
    assert.equal(await impact.getAttribute('aria-busy'), 'true');
  } finally {
    releaseDryRun();
  }
  await impact.locator('.pf-impact-lots').filter({ hasText: /2026-06-02 批 1 股.*；2026-06-05 批 1 股/ }).waitFor();
  await page.unroute(dryRunPattern, holdDryRun);
  assert.equal(await impact.getByText('正在重算 FIFO 影响…', { exact: true }).count(), 0);
  assert.equal(await impact.getAttribute('aria-busy'), 'false');

  });

  const { account2 } = await test.step("T09-01b: stock closed realized parity, multi-account unplanned signal, 1-click deposit preselect, and independent buy/sell filter", async () => {


  // T09-01 (b): Stock cross-page parity (closed realized PnL, DRIP income, multi-account unplanned signal, 1-click deposit, independent buy/sell filter).
  const account2 = await api('POST', '/stocks/accounts', { name: 'DCA Secondary', currency: 'USD' });
  await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'DEPOSIT', occurred_at: '2026-06-01T12:00:00Z', fee: '0', net_amount: '5000' });
  // Closed MSFT loss (-$50) to verify #stocks-holdings cumulative realized PnL includes closed positions.
  await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'BUY', symbol: 'MSFT', occurred_at: '2026-06-10T14:00:00Z', qty: '1', price: '400', fee: '0', net_amount: '-400' });
  await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'SELL', symbol: 'MSFT', occurred_at: '2026-06-12T14:00:00Z', qty: '1', price: '350', fee: '0', net_amount: '350' });
  // Zero-cash DRIP + withholding TAX on AAPL in June 2026.
  await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'DRIP', symbol: 'AAPL', occurred_at: '2026-06-15T14:00:00Z', qty: '0.1', price: '400', fee: '0', net_amount: '0' });
  await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'TAX', symbol: 'AAPL', occurred_at: '2026-06-15T14:01:00Z', fee: '0', net_amount: '-4' });
  // Account 2 holds AAPL WITHOUT a position plan (while Account 1 AAPL has a plan) + low cash (<10%) in Account 2.
  await api('POST', '/stocks/activities', { account_id: account2.id, activity_type: 'DEPOSIT', occurred_at: '2026-06-16T12:00:00Z', fee: '0', net_amount: '1000' });
  await api('POST', '/stocks/activities', { account_id: account2.id, activity_type: 'BUY', symbol: 'AAPL', occurred_at: '2026-06-16T14:00:00Z', qty: '2', price: '490', fee: '0', net_amount: '-980' });
  await api('PUT', '/stocks/quotes/AAPL', { quote_date: '2026-06-16', close_price: '490', currency: 'USD' });

  const stockOvAll = await api('GET', '/stocks/overview');
  await page.evaluate(() => window.localStorage.setItem('portfolio.stocks.account', ''));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await open('stocks-holdings');
  await page.locator('.pf-sumband').waitFor();
  const sumBandText = await page.locator('.pf-sumband').innerText();
  const expectedRealized = `+$${Number(stockOvAll.realized_pnl).toFixed(2)}`;
  assert.ok(sumBandText.includes(expectedRealized), `holdings summary band must match overview realized PnL including closed MSFT (${expectedRealized}): ${sumBandText}`);
  assert.ok(sumBandText.includes('$40.00'), `holdings summary band must include zero-cash DRIP dividend ($40.00): ${sumBandText}`);

  await open('stocks-overview');
  await page.locator('.pf-signals, .pf-signal-more').first().waitFor();
  const planSummary = page.locator('.pf-signal-more summary', { hasText: /计划提示/ });
  await planSummary.waitFor();
  await planSummary.click();
  await page.locator('.pf-signal.is-plan').filter({ hasText: /AAPL.*DCA Secondary/ }).waitFor();

  // Switch to account2 where cash is $20 / $1000 = 2.0% (< 10%) and click 记入金 -> preselects DEPOSIT!
  await page.locator('.pf-cmd-account select').selectOption(account2.id);
  const depositShortcut = page.locator('.pf-signal.is-cash').getByRole('button', { name: '记入金' });
  await depositShortcut.waitFor();
  await depositShortcut.click();
  await page.waitForFunction(() => window.location.hash === '#stocks-activities');
  await page.locator('.pf-typechips button[aria-pressed="true"]').filter({ hasText: /入金/ }).waitFor();
  // Verify independent Buy / Sell filter buttons in CashBand (no shared 'trade' double-highlight).
  const buyBandBtn = page.locator('.pf-cashband button').filter({ hasText: /买入/ }).first();
  const sellBandBtn = page.locator('.pf-cashband button').filter({ hasText: /卖出/ }).first();
  await buyBandBtn.click();
  assert.equal(await buyBandBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await sellBandBtn.getAttribute('aria-pressed'), 'false');
  await sellBandBtn.click();
  assert.equal(await sellBandBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await buyBandBtn.getAttribute('aria-pressed'), 'false');
  await page.locator('.pf-cmd-account select').selectOption('');

    return { account2 };
  });

  await test.step("T09-02b: PerformancePage DRIP parity, interleaved account-switch anti-mixing, and ActivitiesPage stale inert Tab isolation", async () => {


  // T09-02 (b): PerformancePage DRIP parity in both views, interleaved account-switch anti-mixing guard, and ActivitiesPage stale inert keyboard isolation.
  await open('stocks-performance');
  await page.locator('.pf-cmd-account select').selectOption(account.id);
  const incomeCard = page.locator('article.pf-card').filter({ has: page.locator('h2', { hasText: /^被动收入/ }) });
  await incomeCard.getByText('$40.00').waitFor();
  await incomeCard.getByRole('button', { name: '按标的', exact: true }).click();
  await incomeCard.locator('.pf-chart').waitFor();
  assert.ok((await incomeCard.innerText()).includes('$40.00'), 'IncomeCard symbol mode must keep TTM $40.00 including zero-cash DRIP');

  // Hold symbol-activities endpoint while switching to account2 ($0 dividends): IncomeCard must show Skeleton (never mix account1 bars with account2 $0 TTM).
  let releaseIncActs!: () => void, markIncActs!: () => void;
  const heldIncActs = new Promise<void>((r) => { releaseIncActs = r; });
  const incActsRequested = new Promise<void>((r) => { markIncActs = r; });
  const holdIncActs = async (route: Route) => {
    markIncActs();
    try {
      const res = await route.fetch();
      await heldIncActs;
      await route.fulfill({ response: res });
    } catch { /* aborted or superseded */ }
  };
  await page.route('**/api/v1/stocks/activities*activity_types=DIVIDEND*', holdIncActs);
  try {
    await page.locator('.pf-cmd-account select').selectOption(account2.id);
    await incActsRequested;
    await incomeCard.getByText('$0.00').waitFor();
    assert.equal(await incomeCard.locator('.pf-skeleton').count(), 1, 'IncomeCard must render skeleton instead of mixing previous account symbol bars while acts request is pending');
  } finally {
    releaseIncActs();
  }
  await page.unroute('**/api/v1/stocks/activities*activity_types=DIVIDEND*', holdIncActs);

  // ActivitiesPage: while account switch is pending, stale ledger rows & cashband must be inert against keyboard Tab.
  await page.locator('.pf-cmd-account select').selectOption(account.id);
  await open('stocks-activities');
  await page.getByRole('button', { name: /^编辑 / }).first().waitFor();
  let releaseLedger!: () => void, markLedger!: () => void;
  const heldLedger = new Promise<void>((r) => { releaseLedger = r; });
  const ledgerRequested = new Promise<void>((r) => { markLedger = r; });
  const holdLedger = async (route: Route) => {
    markLedger();
    try {
      const res = await route.fetch();
      await heldLedger;
      await route.fulfill({ response: res });
    } catch { /* aborted or superseded */ }
  };
  await page.route('**/api/v1/stocks/activities*', holdLedger);
  try {
    await page.locator('.pf-cmd-account select').selectOption(account2.id);
    await ledgerRequested;
    await page.locator('.pf-stale[inert]').first().waitFor();
    await page.locator('.pf-cmd-account select').focus();
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press('Tab');
      const inStale = await page.evaluate(() => Boolean(document.activeElement?.closest('.pf-stale')));
      assert.equal(inStale, false, 'Tab focus must never enter inert stale ledger controls during account switch');
    }
  } finally {
    releaseLedger();
  }
  await page.unroute('**/api/v1/stocks/activities*', holdLedger);
  await page.locator('.pf-cmd-account select').selectOption('');

  });

});
