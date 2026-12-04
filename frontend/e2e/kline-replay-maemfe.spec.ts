import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test as baseTest, expect } from '@playwright/test';
import { startPortfolio } from './helpers/harness';
import { browserHelpers } from './helpers/browser';
import { createMockAI } from './helpers/mock-ai';
import { readZip } from './helpers/zip';

async function startMockYahoo() {
  const requests: string[] = [];
  // Generate 5m bars for 2026-07-20 13:00Z .. 16:00Z (09:00 .. 12:00 ET)
  const baseUnix = Math.floor(Date.parse('2026-07-20T13:00:00Z') / 1000);
  const timestamps: number[] = [];
  const open: number[] = [], high: number[] = [], low: number[] = [], close: number[] = [], volume: number[] = [];
  for (let i = 0; i < 36; i++) {
    const ts = baseUnix + i * 300;
    timestamps.push(ts);
    let o = 5500 + i * 0.5;
    let h = o + 3.0;
    let l = o - 2.0;
    let c = o + 1.0;
    // Trade 1 (LONG, 13:30Z..13:50Z => i=6..10): inject exact excursion extremes
    if (i === 7) { l = 5494.5; }
    if (i === 9) { h = 5518.25; c = 5515.0; }
    // Trade 2 (SHORT, 14:15Z..14:35Z => i=15..19): inject exact excursion extremes
    if (i === 16) { h = 5516.75; }
    if (i === 18) { l = 5488.25; c = 5490.0; }
    open.push(o); high.push(h); low.push(l); close.push(c); volume.push(1200 + i * 25);
  }
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (!req.url?.startsWith('/v8/finance/chart/')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      chart: {
        error: null,
        result: [{
          timestamp: timestamps,
          indicators: { quote: [{ open, high, low, close, volume }] },
        }],
      },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

baseTest('kline-replay-csv-priority-maemfe-backfill-privacy-and-backup-isolation', async ({ page }) => {
  const yahoo = await startMockYahoo();
  const ai = await createMockAI();
  const app = await startPortfolio(undefined, { PORTFOLIO_YAHOO_CHART_URL: yahoo.url });
  const ui = browserHelpers(page, app.base);

  try {
    const book = 'wb_default_live';
    const day = '2026-07-20';

    // Trade 1: Multi-leg LONG trade without MAE/MFE (first leg 1 @ 5500, stop 5495 => 1R = 5 * 1 * 5 = $25)
    const longTrade = (await app.api('POST', '/intraday/trades', {
      mode: 'EXECUTIONS',
      workbook_id: book,
      symbol: 'MESZ6',
      trade_style: 'SWING',
      initial_stop_price: '5495.00',
      target_price: '5515.00',
      execution_legs: [
        { executed_at: `${day}T13:31:10Z`, action: 'BUY', qty: '1', price: '5500.00', fee: '0.62' },
        { executed_at: `${day}T13:36:20Z`, action: 'BUY', qty: '1', price: '5502.00', fee: '0.62' },
        { executed_at: `${day}T13:48:40Z`, action: 'SELL', qty: '2', price: '5514.00', fee: '1.24' },
      ],
    })).trades[0];
    assert.equal(longTrade.mae_price, null);
    assert.equal(longTrade.mfe_price, null);

    // Trade 2: QUICK SHORT trade without MAE/MFE (2 @ 5510, stop 5515 => 1R = 5 * 2 * 5 = $50)
    const shortTrade = (await app.api('POST', '/intraday/trades', {
      mode: 'QUICK',
      workbook_id: book,
      symbol: 'MES',
      direction: 'SHORT',
      trading_day: day,
      opened_at: `${day}T14:16:00Z`,
      closed_at: `${day}T14:32:00Z`,
      total_qty: '2',
      avg_entry_price: '5510.00',
      avg_exit_price: '5492.00',
      initial_stop_price: '5515.00',
      target_price: '5490.00',
      total_fees: '2.48',
    })).trades[0];
    assert.equal(shortTrade.mae_price, null);

    await baseTest.step('M1: DayView opens without unsolicited public fetch; CSV import resists public overwrite & skips when overwrite unchecked', async () => {
      await ui.open('journal', `?jview=day&date=${day}&wb=${book}`);
      const card = page.getByTestId('day-kline-replay');
      await expect(card).toBeVisible();
      await expect(card.getByTestId('kline-empty')).toBeVisible();
      assert.equal(yahoo.requests.length, 0, 'Opening DayView must not hit external Yahoo automatically');

      // Import 2 custom CSV rows (including an even deeper low 5493.00 at 09:35 ET = 13:35Z inside Trade 1!)
      await card.getByTestId('kline-import-open-btn').click();
      const csvText = [
        'time,open,high,low,close,volume',
        '2026-07-20 09:35,5503.00,5506.00,5493.00,5504.00,9999',
        '2026-07-20 09:40,5504.00,5508.00,5501.00,5507.00,8888',
      ].join('\n');
      await page.getByTestId('kline-csv-textarea').fill(csvText);
      const importRes1 = await ui.submit(page.getByTestId('kline-csv-submit'), '/marketdata/import-csv', 'POST');
      assert.equal(importRes1.data.inserted, 2);
      await expect(card.locator('canvas').first()).toBeVisible();

      // Re-import with altered values while leaving overwrite checkbox UNCHECKED -> must skip existing CSV rows
      await card.getByTestId('kline-import-open-btn').click();
      await page.getByTestId('kline-csv-textarea').fill([
        'time,open,high,low,close,volume',
        '2026-07-20 09:35,5503.00,5506.00,5400.00,5504.00,1111',
      ].join('\n'));
      const importRes2 = await ui.submit(page.getByTestId('kline-csv-submit'), '/marketdata/import-csv', 'POST');
      assert.equal(importRes2.data.skipped, 1, 'Unchecked overwrite checkbox must protect existing CSV bars');

      // Fetch public Yahoo klines -> must fetch 36 bars and keep the 2 CSV bars untouched
      const fetchRes = await ui.submit(card.getByTestId('kline-fetch-btn'), '/marketdata/fetch', 'POST');
      assert.equal(fetchRes.data.fetched, 36);
      assert.equal(fetchRes.data.kept_csv, 2, 'Public fetch must never overwrite CSV bars');
      await expect(card.getByTestId('kline-flash')).toContainText('保留本地 CSV 2 根');
    });

    await baseTest.step('M2: Auto-backfill computes exact first-leg 1R MAE/MFE across LONG/SHORT trades & stays idempotent', async () => {
      const card = page.getByTestId('day-kline-replay');
      const bf1 = await ui.submit(card.getByTestId('kline-backfill-btn'), '/marketdata/backfill-excursions', 'POST');
      assert.equal(bf1.data.updated, 2);

      // Verify LONG multi-leg trade: CSV low 5493.00 preserved -> MAE = 5493.00 (7 pts / 5 pts = 1.4R), Yahoo high 5518.25 -> MFE = 5518.25 (18.25 / 5 = 3.65R)
      const updatedLong = await app.api('GET', `/intraday/trades/${longTrade.id}`);
      assert.equal(updatedLong.mae_price, '5493');
      assert.equal(updatedLong.mfe_price, '5518.25');
      assert.equal(Number(updatedLong.mae_r).toFixed(2), '1.40');
      assert.equal(Number(updatedLong.mfe_r).toFixed(2), '3.65');

      // Verify SHORT quick trade: entry 5510, stop 5515 (5 pts = 1R); high 5516.75 -> MAE = 5516.75 (1.35R), low 5488.25 -> MFE = 5488.25 (4.35R)
      const updatedShort = await app.api('GET', `/intraday/trades/${shortTrade.id}`);
      assert.equal(updatedShort.mae_price, '5516.75');
      assert.equal(updatedShort.mfe_price, '5488.25');
      assert.equal(Number(updatedShort.mae_r).toFixed(2), '1.35');
      assert.equal(Number(updatedShort.mfe_r).toFixed(2), '4.35');

      // Second backfill without overwrite skips both
      const bf2 = await ui.submit(card.getByTestId('kline-backfill-btn'), '/marketdata/backfill-excursions', 'POST');
      assert.equal(bf2.data.updated, 0);
      assert.equal(bf2.data.skipped, 2);

      // Verify TradeDrawer & History TradeDetailPanel both render compact replay cards
      await page.goto(`${app.base}/?jview=day&date=${day}&wb=${book}&trade=${longTrade.id}&drawer=1#journal`);
      await expect(page.getByTestId('drawer-kline-replay').locator('canvas').first()).toBeVisible();
      await page.keyboard.press('Escape');

      await page.goto(`${app.base}/?expand=${longTrade.id}#history`);
      await page.getByTestId('history-kline-toggle').click();
      await expect(page.getByTestId('history-kline-replay').locator('canvas').first()).toBeVisible();
    });

    await baseTest.step('M3: Zen privacy mode hides all raw prices in K-line replay UI and AI session evidence', async () => {
      await app.api('PUT', '/settings/ai', {
        base_url: ai.mockURL,
        model: 'deepseek-v4-pro',
        max_tokens: 8192,
      });

      await ui.open('journal', `?jview=day&date=${day}&wb=${book}`);
      const card = page.getByTestId('day-kline-replay');
      // Paste raw price CSV draft, close dialog, enable Zen, and reopen dialog -> must lock and wipe all form values!
      await card.getByTestId('kline-import-open-btn').click();
      await page.getByTestId('kline-csv-textarea').fill('time,open,high,low,close\n2026-07-20 10:00,6677.25,6688.50,6655.00,6680.00');
      await page.keyboard.press('Escape');

      await ui.setZen(true);
      await card.getByTestId('kline-import-open-btn').click();
      await expect(page.getByTestId('kline-csv-zen-locked')).toBeVisible();
      await expect(page.getByTestId('kline-csv-textarea')).toHaveCount(0);
      const formValues = await page.locator('textarea, input').evaluateAll((els) =>
        els.map((el) => (el as HTMLInputElement | HTMLTextAreaElement).value),
      );
      for (const val of formValues) {
        for (const secret of ['6677.25', '6688.50', '5500', '5493']) {
          assert.ok(!val.includes(secret), `Zen CSV modal leaked raw price in form value: ${val}`);
        }
      }
      await page.keyboard.press('Escape');
      await expect(card.getByTestId('kline-legend')).toContainText('••••');
      const cardText = await card.innerText();
      for (const secret of ['5500', '5493', '5518.25', '5514', '5510', '5488.25', '$']) {
        assert.ok(!cardText.includes(secret), `Zen K-line replay card leaked ${secret}: ${cardText}`);
      }

      // Run AI day diagnosis under Zen: market_session_bars must reach upstream without prices
      const reqBefore = ai.upstreamRequests.length;
      const diagRes = await app.api('POST', '/ai/diagnose-day', { workbook_id: book, trading_day: day, section: 'OVERVIEW_CONCLUSION' });
      assert.equal(diagRes.zen_redacted, true);
      const chatCall = ai.upstreamRequests.slice(reqBefore).find((r) => r.path === '/v1/chat/completions');
      assert.ok(chatCall, 'Diagnosis must reach mock AI');
      assert.ok(chatCall.raw.includes('market_session_bars'), 'Cached K-lines must supply objective market_session_bars');
      for (const secret of ['5500', '5493', '5518.25', 'open_price', 'close_price', 'high_price', 'low_price']) {
        assert.ok(!chatCall.raw.includes(secret), `Zen AI market_session_bars leaked ${secret}`);
      }
      await ui.setZen(false);
    });

    await baseTest.step('M4: Backup ZIP excludes derived klines.db while marketdata status tracks cached series', async () => {
      const status = await app.api('GET', '/marketdata/status');
      assert.ok(status.total_bars >= 36 && status.db_size_bytes > 0);

      await ui.open('settings', '?tab=backup');
      const dlWait = page.waitForEvent('download');
      await page.getByRole('button', { name: '一键下载完整数据备份 (.zip)', exact: true }).click();
      const dl = await dlWait;
      const dlPath = await dl.path();
      assert.ok(dlPath);
      const zipEntries = [...readZip(await readFile(dlPath)).keys()];
      assert.ok(zipEntries.some((name) => name.endsWith('ledger.db')));
      assert.ok(!zipEntries.some((name) => name.includes('klines.db')), `Backup ZIP must not include klines.db: ${zipEntries.join(', ')}`);
    });
  } finally {
    await page.goto('about:blank');
    await app.close();
    await ai.close();
    await yahoo.close();
    expect(ui.errors).toEqual([]);
    expect(ai.upstreamErrors).toEqual([]);
  }
});
