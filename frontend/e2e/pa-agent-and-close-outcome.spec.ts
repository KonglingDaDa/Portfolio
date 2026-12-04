import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test as baseTest, expect } from '@playwright/test';
import { startPortfolio } from './helpers/harness';
import { browserHelpers } from './helpers/browser';
import { createMockAI } from './helpers/mock-ai';
import { readZip } from './helpers/zip';

async function startSteppableYahoo() {
  let barCount = 35;
  const requests: string[] = [];
  // Anchor 6 hours before now on a 5m boundary so all 35..37 bars sit inside the latest window and are already closed
  const baseUnix = Math.floor((Date.now() - 6 * 3600_000) / 300_000) * 300;
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    if (!req.url?.startsWith('/v8/finance/chart/')) {
      res.writeHead(404).end();
      return;
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const interval = u.searchParams.get('interval') ?? '5m';
    const timestamps: number[] = [];
    const open: number[] = [], high: number[] = [], low: number[] = [], close: number[] = [], volume: number[] = [];
    if (interval === '60m' || interval === '1d') {
      const step = interval === '1d' ? 86400 : 3600;
      const count = 30;
      const endAligned = Math.floor(baseUnix / step) * step;
      const startTs = endAligned - count * step;
      for (let i = 0; i < count; i++) {
        timestamps.push(startTs + i * step);
        const o = 5460 + i * 1.5;
        open.push(o);
        high.push(o + 6);
        low.push(o - 4);
        close.push(o + 3);
        volume.push(8000 + i * 120);
      }
    } else {
      for (let i = 0; i < barCount; i++) {
        timestamps.push(baseUnix + i * 300);
        const o = 5500 + i * 0.5;
        open.push(o);
        high.push(o + 2.5);
        low.push(o - 1.5);
        close.push(o + 1.0);
        volume.push(1000 + i * 20);
      }
      // Inject a Yahoo-style sub-bucket trailing quote (+35s, zero range/vol) in the final closed 5m bucket:
      // marketdata must merge it into the bucket rather than storing a duplicate flat K1 ghost bar.
      const lastOpen = baseUnix + (barCount - 1) * 300;
      const lastClose = 5500 + (barCount - 1) * 0.5 + 1.0;
      timestamps.push(lastOpen + 35);
      open.push(lastClose);
      high.push(lastClose);
      low.push(lastClose);
      close.push(lastClose);
      volume.push(0);
    }
    const regularMarketTime = baseUnix + barCount * 300;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      chart: {
        error: null,
        result: [{ meta: { regularMarketTime }, timestamp: timestamps, indicators: { quote: [{ open, high, low, close, volume }] } }],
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
    advance(delta: number) { barCount += delta; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

baseTest('five-option-close-outcome-canonical-winrate-and-pa-agent-workbench', async ({ page }) => {
  const yahoo = await startSteppableYahoo();
  const ai = await createMockAI();
  const app = await startPortfolio(undefined, { PORTFOLIO_YAHOO_CHART_URL: yahoo.url });
  const ui = browserHelpers(page, app.base);

  try {
    const book = 'wb_default_live';
    const day = '2026-07-21';

    await app.api('PUT', '/settings/ai', {
      base_url: ai.mockURL,
      api_key: 'sk-test-agent-e2e',
      model: 'deepseek-v4-pro',
      max_tokens: 8192,
      reasoning_effort: 'low',
    });

    await baseTest.step('M1: Five-option CloseOutcome UI, open-trade guard, and canonical win-rate across pages', async () => {
      // 1) Create Trade 1 (-$100 STOP_LOSS) directly via #entry UI selecting 止损 capsule
      await ui.open('entry', `?wb=${book}`);
      const outcomeSelect = page.getByTestId('entry-close-outcome');
      await expect(outcomeSelect).toBeVisible();
      const stopRadio = outcomeSelect.locator('[data-outcome="STOP_LOSS"]');
      await stopRadio.click();
      await expect(stopRadio).toHaveAttribute('aria-checked', 'true');

      // Switch to EXECUTIONS with 1 open leg -> CloseOutcomeSelect disables with 平仓后可选
      await page.getByRole('button', { name: '分批成交 EXECUTIONS', exact: true }).click();
      await page.getByRole('button', { name: '删除第 2 腿', exact: true }).click();
      await page.getByLabel('第 1 腿价格').fill('5500');
      await expect(outcomeSelect).toHaveAttribute('aria-disabled', 'true');
      await expect(outcomeSelect).toContainText('平仓后可选');

      // Seed exact canonical trio (-$100 STOP_LOSS, -$3.40 fee-negative BREAKEVEN, +$200 TRAIL_PROFIT) + 1 OPEN trade
      await app.api('POST', '/intraday/trades', {
        mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', trading_day: day,
        opened_at: `${day}T13:35:00Z`, closed_at: `${day}T13:42:00Z`,
        total_qty: '2', avg_entry_price: '5510.00', avg_exit_price: '5500.00', initial_stop_price: '5500.00',
        net_pnl: '-100.00', close_outcome: 'STOP_LOSS',
      });
      await app.api('POST', '/intraday/trades', {
        mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', trading_day: day,
        opened_at: `${day}T14:00:00Z`, closed_at: `${day}T14:08:00Z`,
        total_qty: '2', avg_entry_price: '5512.00', avg_exit_price: '5512.00', initial_stop_price: '5507.00',
        total_fees: '3.40', net_pnl: '-3.40', close_outcome: 'BREAKEVEN',
      });
      await app.api('POST', '/intraday/trades', {
        mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', trading_day: day,
        opened_at: `${day}T14:30:00Z`, closed_at: `${day}T14:50:00Z`,
        total_qty: '2', avg_entry_price: '5515.00', avg_exit_price: '5535.00', initial_stop_price: '5510.00',
        net_pnl: '200.00', close_outcome: 'TRAIL_PROFIT',
      });
      const openRes = await app.api('POST', '/intraday/trades', {
        mode: 'EXECUTIONS', workbook_id: book, symbol: 'MES',
        execution_legs: [{ executed_at: `${day}T15:10:00Z`, action: 'BUY', qty: '1', price: '5520.00' }],
      });
      const openTrade = openRes.trades[0];
      assert.equal(openTrade.closed_at, null);

      // Verify API rejects non-empty close_outcome on OPEN trade with 400
      const badPatch = await fetch(`${app.base}/api/v1/intraday/trades/${openTrade.id}/review`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ close_outcome: 'BREAKEVEN' }),
      });
      assert.equal(badPatch.status, 400);

      // Verify canonical overview math via API & UI: 1 win + 1 loss + 1 breakeven => 50% win rate, +$96.60 net, max consecutive loss = 1
      const overview = await app.api('GET', `/analytics/overview?workbook_id=${book}`);
      assert.equal(overview.kp_is.wins, 1);
      assert.equal(overview.kp_is.losses, 1);
      assert.equal(overview.kp_is.break_even, 1);
      assert.equal(Number(overview.kp_is.win_rate), 50);
      assert.equal(Number(overview.kp_is.net_pnl), 96.6);
      const breakdown = await app.api('GET', `/analytics/breakdown?workbook_id=${book}&dimension=CLOSE_OUTCOME`);
      assert.equal(breakdown.streaks.max_loss_streak, 1);

      // Verify #statistics QuantPulse (1W 1L on 3 R trades), LastRCard tally (1胜/1负/1平) & AttributionPanel CLOSE_OUTCOME dimension
      await ui.open('statistics', `?wb=${book}`);
      await expect(page.getByRole('region', { name: '盘面脉搏' })).toContainText('1W 1L');
      await page.getByRole('group', { name: '统计区间' }).getByRole('button', { name: '全部', exact: true }).click();
      await expect(page.locator('.ix-rstats')).toContainText('1胜/1负/1平');
      await page.locator('#ix-lastr-tab-attr').click();
      await page.getByRole('group', { name: '归因维度' }).getByRole('button', { name: '平仓结果', exact: true }).click();
      await expect(page.getByRole('button', { name: /平仓结果 推盈：1 笔/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /平仓结果 推保：1 笔/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /平仓结果 止损：1 笔/ })).toBeVisible();

      // Verify #analytics DimensionLeaderboardCard CLOSE_OUTCOME pill
      await ui.open('analytics', `?wb=${book}`);
      await page.getByRole('group', { name: '排行维度' }).getByRole('button', { name: '平仓结果', exact: true }).click();
      const board = page.locator('.an-board');
      await expect(board).toContainText('推盈');
      await expect(board).toContainText('推保');
      await expect(board).toContainText('止损');

      // Verify #journal SheetView capsules & DayView win-rate 50%
      await ui.open('journal', `?wb=${book}`);
      await expect(page.locator('.tx-outcome[data-outcome="TRAIL_PROFIT"]').first()).toContainText('推盈');
      await expect(page.locator('.tx-outcome[data-outcome="BREAKEVEN"]').first()).toContainText('推保');
      await expect(page.locator('.tx-outcome[data-outcome="STOP_LOSS"]').first()).toContainText('止损');

      // Verify #history 「单选」outcome filter popover: title + five coloured chips + 未标记; BREAKEVEN -> 1 row; __UNSET__ -> 0 rows (excludes OPEN trade!)
      await ui.open('history', `?wb=${book}`);
      const filterTrigger = page.getByTestId('history-filter-outcome');
      await expect(filterTrigger).toContainText('平仓结果');
      await filterTrigger.click();
      const filterMenu = page.getByRole('menu', { name: '平仓结果筛选' });
      await expect(filterMenu.locator('.tx-om-title')).toHaveText('单选');
      const filterChips = filterMenu.locator('.tx-om-item[data-outcome] .tx-outcome');
      await expect(filterChips).toHaveText(['止盈', '推盈', '推损', '止损', '推保', '未标记']);
      const chipFills = await filterChips.evaluateAll((els) => els.slice(0, 5).map((el) => getComputedStyle(el).backgroundColor));
      assert.equal(new Set(chipFills).size, 5, `five outcomes need five distinct fills: ${chipFills.join(' | ')}`);
      await filterMenu.locator('[data-outcome="BREAKEVEN"]').click();
      await expect(filterMenu).toHaveCount(0);
      await expect(filterTrigger).toHaveAttribute('data-value', 'BREAKEVEN');
      await expect(filterTrigger.locator('.tx-outcome')).toHaveText('推保');
      await expect(page.locator('tr.ix-row')).toHaveCount(1);
      await expect(page.locator('.ix-history-summary dd').first()).toHaveText('1');
      await filterTrigger.click();
      await expect(filterMenu.locator('[data-outcome="BREAKEVEN"]')).toHaveAttribute('aria-checked', 'true');
      await filterMenu.locator('[data-outcome="__UNSET__"]').click();
      await expect(filterTrigger).toContainText('未标记');
      await expect(page.getByText('没有符合筛选的交易')).toBeVisible();
      // Clear row brings every trade back (3 closed + 1 open).
      await filterTrigger.click();
      await filterMenu.getByRole('menuitem', { name: /全部/ }).click();
      await expect(filterTrigger).toHaveAttribute('data-value', '');
      await expect(page.locator('tr.ix-row')).toHaveCount(4);

      // Filter bar stays a tidy wrap of single-line controls: 「仅缺 R 单」 never stacks into a glyph column.
      const missingChip = page.getByRole('button', { name: '仅缺 R 单', exact: true });
      const chipBox = await missingChip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, ws: getComputedStyle(el).whiteSpace, shrink: getComputedStyle(el).flexShrink };
      });
      assert.ok(chipBox.h <= 40 && chipBox.w > chipBox.h * 1.5, `仅缺 R 单 must be one horizontal line: ${JSON.stringify(chipBox)}`);
      assert.equal(chipBox.ws, 'nowrap');
      assert.equal(chipBox.shrink, '0');
      const squeezed = await page.locator('.ix-history-filters').evaluate((bar) =>
        [...bar.querySelectorAll(':scope > :is(select, button, .dd-date-group), :scope > details > summary')]
          .filter((el) => el.getBoundingClientRect().height > 44 || el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent?.trim()));
      assert.deepEqual(squeezed, [], 'no #history filter control may be squeezed or clipped');
      const moreBox = await page.locator('.ix-more-filters').boundingBox();
      const searchBox = await page.locator('.ix-history-filters .ix-search').boundingBox();
      assert.ok(moreBox && searchBox && moreBox.width < 200, `closed 更多维度 must stay compact: ${JSON.stringify(moreBox)}`);

      // Inline 平仓结果 edit straight from a #history row: the row does not expand, the PATCH lands and the summary follows.
      const unsetRow = page.locator('tr.ix-row', { has: page.locator('[data-testid="history-row-outcome"] .tx-outcome[data-outcome="STOP_LOSS"]') });
      await unsetRow.getByTestId('history-row-outcome').getByRole('button').click();
      const rowMenu = page.getByRole('menu', { name: /平仓结果$/ });
      await expect(rowMenu.locator('.tx-om-title')).toHaveText('单选');
      await expect(rowMenu.locator('[data-outcome="STOP_LOSS"]')).toHaveAttribute('aria-checked', 'true');
      await expect(rowMenu.locator('[data-outcome="__UNSET__"]')).toHaveCount(0);
      const patched = page.waitForResponse((r) => r.url().includes('/review') && r.request().method() === 'PATCH');
      await rowMenu.locator('[data-outcome="TAKE_PROFIT"]').click();
      assert.equal((await patched).status(), 200);
      await expect(page.locator('tr.ix-row.is-open')).toHaveCount(0);
      await expect(page.locator('[data-testid="history-row-outcome"] .tx-outcome[data-outcome="TAKE_PROFIT"]')).toHaveCount(1);
      // 2 wins (TAKE_PROFIT, TRAIL_PROFIT) / 0 losses → 100%; 推保 stays out of the denominator.
      await expect(page.locator('.ix-history-summary')).toContainText('100.0%');
      const persisted = await app.api('GET', `/intraday/trades?workbook_id=${book}&close_outcome=TAKE_PROFIT`);
      assert.equal(persisted.total, 1);
      // Open trades keep a read-only dash.
      const openRow = page.locator('tr.ix-row', { hasText: '持仓中' });
      await expect(openRow.getByTestId('history-row-outcome')).toHaveCount(0);
      const outcomeCol = await page.locator('.ix-history-table thead th').evaluateAll((ths) => ths.findIndex((th) => th.textContent?.trim() === '平仓结果'));
      await expect(openRow.locator('td').nth(outcomeCol)).toHaveText('—');
      // Restore STOP_LOSS through the same inline menu, so later canonical assertions keep the 1W/1L/1BE trio.
      await page.locator('[data-testid="history-row-outcome"] .tx-outcome[data-outcome="TAKE_PROFIT"]').click();
      await page.getByRole('menu', { name: /平仓结果$/ }).locator('[data-outcome="STOP_LOSS"]').click();
      await expect(page.locator('.ix-history-summary')).toContainText('50.0%');
    });

    await baseTest.step('M2: Standalone #agent workbench, local Playbook mounting, two-stage SSE, tree/flow viz, and follow-up chat', async () => {
      // Enable generic local TradingPlaybook + 1 memory entry to verify dynamic mounting
      await app.api('PUT', '/settings/trading-playbook', {
        enabled: true,
        name: '多周期顺势系统',
        primary_symbols: ['MES'],
        core_logic: '顺通道方向等待均线回踩挂限价单，最小盈亏比 1:2。',
        review_focus: '核对是否等待回踩确认，禁止追高市价入场。',
        custom_setup_tags: ['均线回踩'],
        custom_mistake_tags: ['追单入场'],
      });
      await app.api('POST', '/memory/entries', {
        kind: 'BOOK_NOTE',
        symbol: 'MES',
        title: '窄通道回踩纪律 95',
        content_md: '窄通道首次回踩均线优先限价顺势接多，止损放在信号棒外侧。',
        tags: ['MES', '回踩'],
      });

      // Navigate via sidebar link to #agent
      await ui.open('statistics', `?wb=${book}`);
      await page.getByRole('link', { name: '盘面 Agent' }).click();
      await expect(page.locator('#page-title')).toHaveText('盘面 Agent');
      await expect(page.locator('.ag-head-meta')).toContainText('我的交易系统：多周期顺势系统');
      await expect(page.locator('.ag-head-meta')).toContainText('本地知识库 1');
      await expect(page.locator('.ag-head-meta')).toContainText('同品种案例 3');

      // CSV import button is always accessible from toolbar even in PUBLIC mode
      await expect(page.getByTestId('agent-import-csv-btn')).toBeVisible();

      // Refresh market data from mockYahoo (35 closed 5m bars; trailing +35s quote merged without ghost bar)
      await ui.submit(page.getByTestId('agent-refresh-btn'), '/marketdata/fetch', 'POST');
      await expect(page.locator('.ag-head-meta')).toContainText('35 根已收盘');

      // Launch full two-stage SSE run (BALANCED -> proceed -> LIMIT LONG)
      await page.getByTestId('agent-submit-btn').click();
      await expect(page.locator('.ag-stream-state')).toContainText('已完成', { timeout: 12_000 });
      await expect(page.locator('.ag-stream')).toContainText('阶段一 · 思考');
      await expect(page.locator('.ag-stream')).toContainText('阶段二 · 思考');
      // No raw JSON spew in primary stream view; inline ExecutiveCard renders 2-dp RR & clickable K# ref
      await expect(page.locator('.ag-stream')).not.toContainText('"bar_by_bar_summary"');
      const execCard = page.getByTestId('agent-exec-card');
      await expect(execCard).toContainText('2.00');
      await execCard.getByRole('button', { name: /定位依据棒 K1/ }).click();
      await expect(page.getByTestId('agent-chart-focus')).toContainText('已定位 K1');
      // Multi-timeframe HTF resonance strip shows 1h trend + 1d background
      await expect(page.getByTestId('agent-htf-strip')).toContainText('1h');
      await expect(page.getByTestId('agent-htf-strip')).toContainText('1d');

      // Verify DecisionTab (结构与预测: Stage-1 structure + bar-by-bar table + Stage-2 plan)
      await page.getByTestId('agent-tab-decision').click();
      await expect(page.getByTestId('agent-structure')).toContainText('窄通道顺势回踩');
      await expect(page.getByTestId('agent-bar-by-bar')).toContainText('顺势回踩');
      await expect(page.locator('.ag-decision')).toContainText('RR1');
      await expect(page.locator('.ag-decision')).toContainText('回踩 K1 下沿与均线共振位挂限价多单');
      await expect(page.locator('.ag-decision')).toContainText('结合本地启用交易系统与客观结构');

      // Verify unified TreeTab (list mode + chart focus + inline animated SVG flow mode)
      await page.getByTestId('agent-tab-tree').click();
      await expect(page.getByTestId('agent-terminal')).toContainText('回踩均线限价做多');
      await page.getByRole('button', { name: '定位第 1 步节点' }).click();
      await expect(page.locator('#ag-node-GATE-0-G1')).toHaveAttribute('open', '');
      await expect(page.getByTestId('agent-chart-focus')).toContainText('K5');

      await page.getByTestId('agent-tree-mode-viz').click();
      const flow = page.getByTestId('agent-flow-canvas');
      await expect(flow.locator('svg.ag-flow-svg')).toBeVisible();
      await flow.getByRole('button', { name: /波动率与流动性核验/ }).click();
      await expect(page.getByTestId('agent-flow-detail')).toContainText('K5-K1');

      // Multi-turn follow-up chat in StreamTab with default live snapshot refresh (+2 new closed bars)
      yahoo.advance(2);
      await page.getByTestId('agent-tab-stream').click();
      await expect(page.getByTestId('agent-quick-question').first()).toBeVisible();
      await expect(page.getByTestId('agent-chat-refresh')).toBeChecked();
      await page.getByTestId('agent-chat-input').fill('如果下一根棒跌破均线但未破止损怎么处理？');
      await page.getByTestId('agent-chat-send').click();
      await expect(page.locator('.ag-turn-q')).toContainText('追问 1');
      await expect(page.getByTestId('agent-turn-refreshed')).toContainText('+2 根');
      await expect(page.locator('.ag-turn-a')).toContainText('原始锚点');
    });

    await baseTest.step('M3: Incremental +2 bars detection, Stage-1 wait short-circuit, Force Stage-2 rerun, demo replay, full #entry prefill, zen_mode, and backup isolation', async () => {
      // Refresh market view so toolbar switches to live 37-bar cache & offers ⚡ incremental (+2)
      await ui.submit(page.getByTestId('agent-refresh-btn'), '/marketdata/fetch', 'POST');
      await expect(page.locator('.ag-head-meta')).toContainText('37 根已收盘');
      await expect(page.getByTestId('agent-submit-btn')).toContainText('增量');
      await expect(page.getByTestId('agent-full-btn')).toBeVisible();

      // Switch stance to CONSERVATIVE -> mock Stage 1 returns gate_result='wait' -> Stage 2 locally short-circuits!
      const llmCountBefore = ai.upstreamRequests.length;
      await page.getByTestId('agent-stance-select').selectOption('CONSERVATIVE');
      await page.getByTestId('agent-submit-btn').click();
      await expect(page.locator('.ag-stream-state')).toContainText('已完成', { timeout: 12_000 });
      await expect(page.locator('.ag-stream-state')).toContainText('增量 +2 根');
      await expect(page.locator('.ag-stream-state')).toContainText('阶段二已本地短路');
      assert.equal(ai.upstreamRequests.length - llmCountBefore, 1, 'Stage-1 wait must short-circuit without calling Stage-2 LLM');
      // Verify carried overlay levels, watch points, mounted evidence on wait, and Force Stage-2 button
      await page.getByTestId('agent-tab-decision').click();
      await expect(page.locator('.ag-decision')).toContainText('延续上轮挂单');
      await expect(page.locator('.ag-decision')).toContainText('观察收盘能否站上阻力');
      await expect(page.locator('.ag-prices')).not.toContainText('—');
      await expect(page.getByTestId('agent-prefill-entry')).toHaveCount(0);
      await page.getByTestId('agent-tab-debug').click();
      await expect(page.getByTestId('agent-mounted-context')).toContainText('窄通道回踩纪律 95');

      // Click ⚡ 强制深入阶段二推演 on the short-circuited run -> streams Stage 2 without re-running Stage 1!
      await page.getByTestId('agent-tab-stream').click();
      const beforeForce = ai.upstreamRequests.length;
      await page.getByTestId('agent-force-stage2-btn').click();
      await expect(page.getByTestId('agent-prefill-entry')).toBeVisible({ timeout: 12_000 });
      await expect(page.locator('.ag-stream-state')).not.toContainText('阶段二已本地短路');
      assert.equal(ai.upstreamRequests.length - beforeForce, 1, 'Force Stage-2 must invoke exactly one Stage-2 LLM request');

      // Switch to HistoryTab, run frame-by-frame Demo Replay on first trade-plan run, then load it & prefill #entry
      await page.getByTestId('agent-tab-history').click();
      await expect(page.locator('.ag-runs li')).toHaveCount(2);
      await page.getByTestId('agent-demo-replay-btn').last().click();
      await expect(page.getByText(/正在逐帧回放/)).toBeVisible();
      await expect(page.getByTestId('agent-chat-input')).toBeDisabled();
      await page.getByRole('button', { name: '退出演示' }).click();

      await page.getByTestId('agent-tab-history').click();
      await page.getByRole('button', { name: '载入查看' }).last().click();
      await expect(page.getByTestId('agent-prefill-entry')).toBeVisible();

      // Test Zen Mode unmounts follow-up draft textarea, masks prices ('••••'), and strips price numbers from #entry prefill handoff
      await page.getByTestId('agent-tab-stream').click();
      await page.getByTestId('agent-chat-input').fill('未发送草稿金额 999123.45');
      await ui.setZen(true);
      await expect(page.getByTestId('agent-chat-input')).toHaveCount(0);
      await expect(page.getByTestId('agent-chat-zen-lock')).toBeVisible();
      await ui.noAmountsInDOM(['999123.45']);
      await page.getByTestId('agent-tab-debug').click();
      await expect(page.getByTestId('agent-mounted-context')).not.toContainText('95');
      await page.getByTestId('agent-tab-decision').click();
      await expect(page.locator('.ag-prices')).toContainText('••••');
      await page.getByTestId('agent-prefill-entry').click();
      await expect(page.locator('#page-title')).toHaveText('交易录入');
      await expect(page.getByLabel('入场均价')).toHaveValue('');

      // Return to #agent, disable Zen Mode, and verify full price prefill into #entry
      await page.getByRole('link', { name: '盘面 Agent' }).click();
      await ui.setZen(false);
      await page.getByTestId('agent-tab-history').click();
      await page.getByRole('button', { name: '载入查看' }).last().click();
      await page.getByTestId('agent-prefill-entry').click();
      await expect(page.locator('#page-title')).toHaveText('交易录入');
      await expect(page.getByLabel('入场均价')).not.toHaveValue('');
      await expect(page.getByLabel(/初始止损价/)).not.toHaveValue('');
      await expect(page.getByLabel(/目标价/)).not.toHaveValue('');
      await expect(page.getByRole('button', { name: 'Tight Channel', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'Always In Long', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: '限价单 Limit', exact: true })).toHaveAttribute('aria-pressed', 'true');
      const prefilledEntry = await page.getByLabel('入场均价').inputValue();
      assert.ok(prefilledEntry.length > 0);
      await expect(page.getByLabel(/交易心得/)).toContainText('回踩 K1 下沿');
      // Reverse privacy sequence (P1-3): toggling Zen ON after normal prefill wipes prices, notes, and banner in place!
      await ui.setZen(true);
      await expect(page.getByLabel('入场均价')).toHaveValue('');
      await expect(page.getByLabel(/初始止损价/)).toHaveValue('');
      await expect(page.getByLabel(/目标价/)).toHaveValue('');
      await expect(page.getByLabel(/交易心得/)).toHaveValue('');
      await expect(page.getByTestId('entry-agent-prefill')).toHaveCount(0);
      await ui.noAmountsInDOM([prefilledEntry]);
      await ui.setZen(false);

      // Verify Backup .zip excludes derived pa_agent.db while preserving ledger.db
      const zipRes = await fetch(`${app.base}/api/v1/settings/backup`);
      assert.equal(zipRes.status, 200);
      const entries = readZip(Buffer.from(await zipRes.arrayBuffer()));
      const names = [...entries.keys()];
      assert.ok(names.some((n) => n.endsWith('ledger.db')), `Expected ledger.db in backup zip, got: ${names.join(', ')}`);
      assert.ok(!names.some((n) => n.includes('pa_agent')), `pa_agent.db must not be included in backup zip: ${names.join(', ')}`);
    });
  } finally {
    await ui.setZen(false).catch(() => {});
    await app.close();
    await ai.close();
    await yahoo.close();
    expect(ui.errors).toEqual([]);
    expect(ai.upstreamErrors).toEqual([]);
  }
});
