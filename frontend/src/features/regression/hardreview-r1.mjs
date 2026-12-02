// Run from the repository root after ./scripts/verify.sh:
// PLAYWRIGHT_MODULE=/path/to/playwright-core CHROMIUM_EXECUTABLE=/path/to/chromium \
//   node frontend/src/features/regression/hardreview-r1.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import { createServer } from 'node:http';

// Only the external AI boundary is simulated. Browser -> Go -> SQLite -> HTTP stays real.
const upstreamRequests = [], upstreamErrors = [];
const reasoningSentinel = 'PRIVATE_REASONING_MUST_NEVER_RENDER';
let chapterGate = null;
const sseDayGates = new Map();
const mockAI = createServer(async (request, response) => {
  try {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const record = { path: request.url, raw, body, auth: request.headers.authorization ?? '' };
    upstreamRequests.push(record);
    let result;
    if (request.url === '/v1/tools/search') {
      assert.equal(typeof body.query, 'string');
      assert.ok([...body.query].length >= 1 && [...body.query].length <= 128, `DeepSeek search query exceeded 128 runes: ${body.query.length}`);
      assert.equal(body.need_content, true);
      result = {
        results: [{
          rerank_score: 2.6,
          title: 'FOMC Macro Release',
          url: 'https://federalreserve.gov/newsevents/pressreleases/monetary20260701a.htm',
          snippet: 'FOMC policy statement summary.',
          summary: 'Federal Reserve maintained policy rate band with data-dependent guidance.',
          content: 'Official Federal Reserve release content before regular close.',
          date: '2026-07-01T18:00:00Z',
          authority: 4,
        }],
      };
    } else if (request.url === '/v1/systemone') {
      assert.equal(body.model, 'jev-latest');
      result = { answers: Object.fromEntries(Object.entries(body.questions).map(([id, q]) => [id,
        q.type === 'choice' ? { choice: Object.keys(q.criteria)[0], confidence: 0.99 }
          : q.type === 'noul' ? { noul: /injection|^inj_/.test(id) ? 0.01 : 0.99 } : { score: 0.95 }])) };
    } else {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(body.model, 'deepseek-v4-pro');
      const system = body.messages.find((m) => m.role === 'system').content;
      const user = body.messages.find((m) => m.role === 'user').content;
      const connection = system.includes('connection test');
      const evidence = connection ? {} : JSON.parse(user);
      const section = system.match(/（(OVERVIEW_CONCLUSION|EXECUTION_DISCIPLINE|KEY_TRADES)）/)?.[1];
      record.section = section;
      assert.equal(body.max_tokens, connection ? 512 : 8192);
      const draftOf = (t) => ({ trade_id: t.id, expected_revision: t.revision, evidence: '成交记录与已保存心得',
        insufficient_evidence: false, notes_md: 'AI 单笔心得：核对实际成交顺序。', lesson_summary_md: 'AI 单笔总结：补全执行记录。',
        setup_tags: ['回踩'], mistake_tags: [], grade: 'B', plan_adherence: 'UNRATED' });
      let output;
      if (connection) output = { ok: true };
      else if (section) {
        const t = evidence.trades[0];
        assert.ok(t?.id, 'diagnosis needs real ledger evidence');
        output = { market_phases: [], market_phases_insufficient_evidence: true, worked_items: [], didnt_items: [],
          lessons: [], suggested_pattern_ids: [], reflection_prompts: [], execution_notes: [], trade_drafts: [] };
        if (section === 'OVERVIEW_CONCLUSION') Object.assign(output, {
          grade_comment: 'AI 评级：核对实际执行。',
          executive_summary: t.net_pnl ? `已核实净收益 $${t.net_pnl}；已记录 ${t.realized_r}R，样本占比 50%。` : `隐私复盘：已记录 ${t.realized_r}R，样本占比 50%。`,
          edge_note: '优势：保留成交记录。', danger_note: '风险：检查缺失的执行证据。',
          lessons: [{ title: '核对成交', action: '复盘时逐项核对执行记录。', trade_id: t.id }],
          reflection_prompts: [{ question: '成交顺序与心得是否一致？', evidence: '已保存分批成交。', trade_id: t.id, facet: 'legs' }],
        });
        if (section === 'EXECUTION_DISCIPLINE') output.execution_notes = [{ category: '出场与利润保护', comment: '核对出场记录与复盘描述。', trade_id: t.id }];
        if (section === 'KEY_TRADES') output.trade_drafts = [draftOf(t)];
        if (chapterGate) await chapterGate(section);
      } else if (system.includes('交易记录审阅助手')) output = { trade_drafts: evidence.trades.map(draftOf) };
      else if (system.includes('CSV 映射')) output = { column_mapping: { symbol: 'Symbol', executed_at: 'Time', action: 'Side', qty: 'Qty', price: 'Price', account: 'Account' }, date_time_zone: 'America/New_York', warnings: [] };
      else if (system.includes('结构化读书卡片')) output = { cards: [{ title: '止损后反手复盘', category: '执行复盘', summary: '止损后秒反手与逆价亏损加仓需分别记录证据。', book_name: '', chapter_ref: '', print_page: '', pdf_page: '', is_book_explicit: false, attachment_id: null }], warnings: [] };
      else if (system.includes('五个复盘维度')) output = { summary: '五维体检：已核对当前筛选范围。', findings: [{ title: '记录完整度', detail: '继续补录缺失的复盘标签。' }], lessons: [{ title: '补全标签', action: '逐笔核对未填写项。' }], insufficient_evidence: false };
      else if (system.includes('当前组合记录')) output = { summary: '组合体检：已核对当前账户。', findings: [{ title: '计划完整度', detail: '核对未填写的计划字段。' }], insufficient_evidence: false };
      else throw new Error(`Unexpected AI prompt: ${system.slice(0, 180)}`);
      const sseGate = !connection && evidence.trading_day ? sseDayGates.get(evidence.trading_day) : null;
      if (sseGate) {
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
        const sseChunk = (delta, finish = '') => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
        response.write(sseChunk({ reasoning_content: `正在推演 ${evidence.trading_day} ${section} 费用 $\n 195.00\n继续分析结构与风控链… ` }));
        const fullJson = JSON.stringify(output);
        const half = Math.floor(fullJson.length / 2);
        response.write(sseChunk({ content: fullJson.slice(0, half) }));
        sseGate.markStarted(section);
        await sseGate.waitRelease();
        response.write(sseChunk({ content: fullJson.slice(half) }, 'stop'));
        response.end('data: [DONE]\n\n');
        return;
      }
      result = { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: reasoningSentinel,
        content: '```json\n' + JSON.stringify(output) + '\n```' } }] };
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result));
  } catch (error) {
    upstreamErrors.push(error.message);
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: error.message }));
  }
});

function tinyPNG(r, g, b) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    return c >>> 0;
  });
  const chunk = (type, data) => {
    const t = Buffer.from(type);
    const body = Buffer.concat([t, data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.from([0, r, g, b, r ^ 17, g ^ 31, b ^ 47]);
  const idat = deflateSync(Buffer.concat([row, row]));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const state = await mkdtemp(join(tmpdir(), 'portfolio-hardreview-'));
const child = spawn('./bin/portfolio', ['--addr', '127.0.0.1:0', '--state-dir', state], {
  stdio: ['ignore', 'ignore', 'pipe'],
});
const exited = once(child, 'exit');
const lines = createInterface({ input: child.stderr });
let browser;
try {
  mockAI.listen(0, '127.0.0.1');
  await once(mockAI, 'listening');
  const mockURL = `http://127.0.0.1:${mockAI.address().port}/v1`;
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Portfolio binary never announced readiness')), 10_000);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Portfolio exited at startup: ${code}`)));
    lines.on('line', (line) => {
      const url = line.match(/url=(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });
  const api = async (method, path, body) => {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    const data = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
    return data;
  };
  const book = 'wb_default_live';
  const dayA = '2026-06-03', dayB = '2026-06-04';
  await api('POST', '/journal/workbooks', { name: '另一张审查工作表', kind: 'DRILL' });
  const historical = (await api('POST', '/intraday/trades', {
    mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', opened_at: '2026-06-01T14:00:00.4321Z',
    trading_day: dayA, total_qty: '1', avg_entry_price: '6321.987654', avg_exit_price: '6333.987654',
    total_fees: '89.87654321', net_pnl: '4321.987654321', notes_md: 'original historical trade',
  })).trades[0];
  const account = await api('POST', '/stocks/accounts', { name: 'Review fixture', currency: 'USD' });
  const stock = await api('POST', '/stocks/activities', {
    account_id: account.id, activity_type: 'BUY', symbol: 'AAPL', occurred_at: '2026-06-02T14:00:00Z',
    qty: '1', price: '374.654321', fee: '8.12567', net_amount: '-382.779991',
  });
  await api('PUT', `/stocks/accounts/${account.id}/position-plans/AAPL`, { stop_price: '292.123456', target_price: '435.654321', notes_md: 'plan' });

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const open = async (hash, query = '') => {
    await page.goto(`${base}/${query}#${hash}`, { waitUntil: 'domcontentloaded' });
    await page.locator('#page-title').waitFor();
  };
  const waitValue = async (locator, expected) => {
    await locator.waitFor();
    const handle = await locator.elementHandle();
    await page.waitForFunction(({ el, value }) => el.isConnected && el.value === value, { el: handle, value: expected });
    await handle.dispose();
  };
  const waitText = async (locator, expected) => {
    await locator.waitFor();
    const handle = await locator.elementHandle();
    await page.waitForFunction(({ el, value }) => el.isConnected && (el.textContent || '').includes(value), { el: handle, value: expected });
    await handle.dispose();
  };
  const eye = page.getByRole('button', { name: '隐私模式', exact: true });
  const waitZen = (enabled) => page.locator(`button[aria-label="隐私模式"][aria-pressed="${enabled}"]:enabled`).waitFor({ state: 'attached' });
  const setZen = async (enabled) => {
    await page.locator('button[aria-label="隐私模式"]:enabled').waitFor({ state: 'attached' });
    if (await eye.getAttribute('aria-pressed') !== String(enabled)) await eye.click();
    await waitZen(enabled);
  };
  const privacyCards = page.getByText('已隐藏历史金额编辑项', { exact: false });
  const closeModal = () => page.keyboard.press('Escape');
  const apiPath = (resource, method) => (request) => new URL(request.url()).pathname === `/api/v1${resource}` && request.method() === method;
  const submit = async (button, resource, method) => {
    const predicate = apiPath(resource, method);
    const [sent, result] = await Promise.all([
      page.waitForRequest(predicate),
      page.waitForResponse((res) => predicate(res.request())),
      button.click(),
    ]);
    const data = await result.json();
    assert.ok(result.ok(), JSON.stringify(data));
    return { input: sent.postDataJSON(), data };
  };
  const noAmountsInDOM = async (amounts) => {
    const strings = await page.evaluate(() => [document.body.textContent,
      ...Array.from(document.querySelectorAll('input,textarea,select'), (el) => el.value),
      ...Array.from(document.querySelectorAll('[value],[title],[aria-label],[placeholder],[aria-description]'), (el) =>
        ['value', 'title', 'aria-label', 'placeholder', 'aria-description'].map((key) => el.getAttribute(key))).flat(),
    ].filter(Boolean).join('\n').replaceAll(',', ''));
    for (const amount of amounts) {
      const number = String(amount).replace(/^-/, '');
      for (const variant of new Set([number, Number(number).toFixed(2)])) assert.ok(!strings.includes(variant), `Unmasked DOM value: ${variant}`);
    }
  };

  // P1-04: switch dates while a stale draft is mounted; switch workbook on the same date as well.
  await open('journal', `?jview=day&date=${dayA}`);
  const comment = page.getByRole('textbox', { name: '评级点评' });
  const waitComment = async (value) => {
    await page.getByRole('button', { name: /^(完成)?编辑评级点评$/ }).waitFor();
    const edit = page.getByRole('button', { name: '编辑评级点评', exact: true });
    if (await edit.count()) await edit.click();
    await waitValue(comment, value);
  };
  const pickDay = (day) => page.locator(`.jr-week [title^="${day} "]`).click();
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
  let releaseSave, markSaveCommitted;
  const heldSave = new Promise((resolve) => { releaseSave = resolve; });
  const saveCommitted = new Promise((resolve) => { markSaveCommitted = resolve; });
  const holdSave = async (route) => {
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
  console.log('PASS P1-04: drafts and a delayed save response stay scoped to the original date and workbook');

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
  console.log('PASS P1-05: both editors preserve the trading day and exact amount; clearing the day derives it again');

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
  const fills = [['BUY', '2', '7000', '1'], ['BUY', '2', '7004', '2'], ['SELL', '4', '7012', '2']];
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
  for (const [label, value] of [['手数', '1'], ['入场均价', '100'], ['出场均价', '110']]) await quick.getByLabel(label, { exact: true }).fill(value);
  await quick.getByRole('status').getByText(/手续费 \$1\.70.*\$48\.30/).waitFor();
  const quickSaved = await submit(quick.getByRole('button', { name: '保存到工作表' }), '/intraday/trades', 'POST');
  assert.ok(!Object.hasOwn(quickSaved.input, 'total_fees') && !Object.hasOwn(quickSaved.input, 'net_pnl'));
  assert.equal(quickSaved.data.trades[0].total_fees, '1.7');
  assert.equal(quickSaved.data.trades[0].net_pnl, '48.3');
  console.log('PASS P1-01/02/03: both entry forms agree with the HTTP ledger for defaults, manual net and first-fill R');

  // Stock editors are inline (no dialogs since T05). Delay a real PATCH response so an inline
  // editor opens with actual amounts before React receives the new privacy preference; the
  // editor must then be swapped for the privacy notice (removed, not styled hidden).
  const closeEditor = () => page.keyboard.press('Escape');
  const toggleWhileEditorOpens = async (show, read, value, amounts) => {
    const pattern = '**/api/v1/settings/app-prefs';
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const handler = async (route) => {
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
  console.log('PASS R2-P1: stock activity note edit preserves exact subsecond/DST timestamp and FIFO realized PnL');

  // T05-01: ?focus=<account>:<SYMBOL> (via the #stocks-positions alias) switches to that account,
  // unfolds the inline dossier and leaves no right-side drawer or modal behind.
  await open('stocks-positions', `?focus=${account.id}:AAPL`);
  await aaplDossier.waitFor();
  assert.equal(await aaplToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('dialog[open], .pf-dialog--drawer').count(), 0);
  console.log('PASS T05-01: focus deep link auto-expands the inline dossier (no drawer)');

  // T05-02: an oversell in the inline 减仓 form is rejected by dry-run with the ledger's own
  // message, shown in place, and nothing is written.
  const posted = [];
  const watchPosts = (request) => { if (apiPath('/stocks/activities', 'POST')(request)) posted.push(request.url()); };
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
  console.log('PASS T05-02: dry-run oversell shows the inventory error inline and writes nothing');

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
  console.log('PASS T05-03: privacy mode keeps ruler / treemap / chart labels percentage-only on all four stock pages');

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
  console.log('PASS T06-01: multi-image entry upload, history 38-field dossier, and inline QuickEdit round-trip');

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
  console.log('PASS T06-02: Cmd+K command palette and analytics -> history -> journal trade deep-link');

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
  let releaseTrade, markTradeRequested;
  const heldTrade = new Promise((resolve) => { releaseTrade = resolve; });
  const tradeRequested = new Promise((resolve) => { markTradeRequested = resolve; });
  const holdTrade = async (route) => {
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
  console.log('PASS T07-01a: Cmd+K new trade clears ?edit, aborts the in-flight edit load and saves as a new trade');

  // T07-01 (b): back / forward (popstate) restores the shell date and workbook from the URL.
  const otherBook = (await api('GET', '/journal/workbooks')).find((w) => w.name === '另一张审查工作表').id;
  const topBook = page.locator('.topbar select.workbook-control');
  const topDate = page.locator('.topbar button[aria-label="日期"]');
  const urlParam = (key) => page.evaluate((k) => new URLSearchParams(window.location.search).get(k), key);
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
  console.log('PASS T07-01b: popstate (back / forward) restores date and workbook exactly as the URL says');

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
  let releaseDryRun, markDryRun;
  const heldDryRun = new Promise((resolve) => { releaseDryRun = resolve; });
  const dryRunRequested = new Promise((resolve) => { markDryRun = resolve; });
  const holdDryRun = async (route) => {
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
  console.log('PASS T07-01c: dry-run hides the stale 1-share impact while the 2-share replay is pending, then shows only the new result');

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
  console.log('PASS T08-01a: #history scrolls as a page, the header sticks to the viewport and an opened dossier lands fully on screen');

  // T08-01 (b): topbar binary switches are one button each; any click flips the value, even on the active glyph.
  const html = page.locator('html');
  const themeToggle = page.locator('.topbar .pill-toggle[aria-label^="界面主题"]');
  const unitToggle = page.locator('.topbar .pill-toggle[aria-label^="计价单位"]');
  const clickSide = async (toggle, side) => {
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
  console.log('PASS T08-01b: theme and R/$ pills flip on a click anywhere, including the already-active glyph');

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
  assert.ok(Math.abs(segment.widths[0] - segment.widths[1]) <= 1, `long / short must be equal halves: ${segment.widths}`);
  assert.ok(Math.abs(segment.widths[0] + segment.widths[1] + segment.gap - segment.inner) <= 1, `long / short must fill the track: ${JSON.stringify(segment)}`);
  const tokenColor = (token) => page.evaluate((name) => {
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
  const settles = async (button, prop, expected) => {
    const handle = await button.elementHandle();
    await page.waitForFunction(({ el, key, value }) => getComputedStyle(el)[key] === value, { el: handle, key: prop, value: expected })
      .catch(async () => assert.fail(`${prop} never became ${expected}: ${await button.evaluate((el, key) => getComputedStyle(el)[key], prop)}`));
    await handle.dispose();
  };
  await longButton.click();
  await settles(longButton, 'backgroundColor', await tokenColor('--positive'));
  await settles(longButton, 'color', await tokenColor('--on-positive'));
  await shortButton.click();
  await settles(shortButton, 'backgroundColor', await tokenColor('--negative'));
  await settles(shortButton, 'color', await tokenColor('--on-negative'));
  await page.mouse.move(0, 0);
  await settles(longButton, 'backgroundColor', 'rgba(0, 0, 0, 0)');
  console.log('PASS T08-01c: selects keep a chevron gutter; #entry direction splits 50/50 with long green and short red');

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
  console.log('PASS T09-01a: stats_only workbook parity, >200 full-set HistorySummary, and R-mode valid_r_count denominator');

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
  console.log('PASS T09-01b: stock closed realized parity, multi-account unplanned signal, 1-click deposit preselect, and independent buy/sell filter');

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
  console.log('PASS T09-01c: InfoTip focus/Escape, DatePopover dialog keyboard dismissal, and zero native chart title obstruction');

  // T09-01 (d): Multi-viewport invariants across 375x812 (zero overflow, modal drawer, lesson input width), 1440x900 (fold & single-row KPIs), and 3440x1440 (narrow forms vs wide dashboards).
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [h, q] of [['overview', ''], ['journal', `?jview=day&date=${dayA}&wb=${book}`], ['stocks-overview', ''], ['stocks-holdings', ''], ['stocks-performance', ''], ['stocks-activities', ''], ['settings', '']]) {
    await open(h, q);
    await page.waitForTimeout(120);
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
  await page.waitForTimeout(200);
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
  console.log('PASS T09-01d: 375px zero-overflow & fixed drawer, 1440x900 above-the-fold fit, and 3440px form vs dashboard width hierarchy');

  // T09-02 (a): #history row expand preserves stats_only scope (zero list refetch), DatePopover focus trap/restore + open-ended ranges, and InfoTip hover persistence.
  await open('history');
  await page.locator('.topbar select.workbook-control').selectOption('');
  await page.waitForFunction((expected) => {
    const dds = [...document.querySelectorAll('.ix-history-summary dd')].map((el) => el.textContent?.trim());
    return dds[0] === String(expected);
  }, ovStats.kp_is.trade_count);
  let historyListFetches = 0;
  const countListFetch = (req) => {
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
  await tipBtn.hover();
  const bubble = page.locator('.dd-infotip-bubble[role="tooltip"]');
  await bubble.waitFor();
  const bBox = await bubble.boundingBox();
  assert.ok(bBox, 'InfoTip bubble must have geometry');
  await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
  await page.waitForTimeout(180);
  assert.equal(await bubble.count(), 1, 'InfoTip bubble must stay open while pointer hovers inside tooltip content');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.dd-infotip-bubble[role="tooltip"]'));
  console.log('PASS T09-02a: #history expand keeps stats_only scope, DatePopover traps/restores focus & supports open-ended ranges, and InfoTip is hoverable');

  // T09-02 (b): PerformancePage DRIP parity in both views, interleaved account-switch anti-mixing guard, and ActivitiesPage stale inert keyboard isolation.
  await open('stocks-performance');
  await page.locator('.pf-cmd-account select').selectOption(account.id);
  const incomeCard = page.locator('article.pf-card').filter({ has: page.locator('h2', { hasText: /^被动收入/ }) });
  await incomeCard.getByText('$40.00').waitFor();
  await incomeCard.getByRole('button', { name: '按标的', exact: true }).click();
  await incomeCard.locator('.pf-chart').waitFor();
  assert.ok((await incomeCard.innerText()).includes('$40.00'), 'IncomeCard symbol mode must keep TTM $40.00 including zero-cash DRIP');

  // Hold symbol-activities endpoint while switching to account2 ($0 dividends): IncomeCard must show Skeleton (never mix account1 bars with account2 $0 TTM).
  let releaseIncActs, markIncActs;
  const heldIncActs = new Promise((r) => { releaseIncActs = r; });
  const incActsRequested = new Promise((r) => { markIncActs = r; });
  const holdIncActs = async (route) => {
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
  let releaseLedger, markLedger;
  const heldLedger = new Promise((r) => { releaseLedger = r; });
  const ledgerRequested = new Promise((r) => { markLedger = r; });
  const holdLedger = async (route) => {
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
  console.log('PASS T09-02b: PerformancePage DRIP parity, interleaved account-switch anti-mixing, and ActivitiesPage stale inert Tab isolation');

  // T10-01: configure through the UI, then cross the real HTTP AI boundary.
  await open('settings');
  await page.getByRole('tab', { name: 'AI 与界面偏好', exact: true }).click();
  const mainAI = page.locator('article.pf-card').filter({ has: page.getByRole('heading', { name: /主推理 \/ 对话模型/ }) });
  await mainAI.getByLabel('Base URL', { exact: false }).fill(mockURL);
  await mainAI.getByLabel('模型名称', { exact: true }).fill('deepseek-v4-pro');
  await mainAI.getByLabel('最大输出 Token（max_tokens）', { exact: true }).fill('8192');
  await submit(mainAI.getByRole('button', { name: '保存配置', exact: true }), '/settings/ai', 'PUT');
  const connection = await submit(mainAI.getByRole('button', { name: '测试连通性', exact: true }), '/settings/ai/test', 'POST');
  assert.equal(connection.data.reachable, true);
  await api('PUT', '/settings/ai', { jev: { enabled: true, base_url: mockURL, model: 'jev-latest' } });
  const aiDay = '2026-07-10';
  const checklist = '<!-- entry-checklist -->\n- [x] 已核对初始止损';
  const aiTrade = (await api('POST', '/intraday/trades', {
    ...fillsSaved.input, trading_day: aiDay,
    execution_legs: fillsSaved.input.execution_legs.map((leg) => ({ ...leg, executed_at: leg.executed_at.replace('2026-06-08', aiDay) })),
    notes_md: `手写成交心得：入场均价 $7002，净收益 ⟦$:195⟧。\n\n${checklist}`,
    attachments: savedMulti.attachments.map((a) => ({ attachment_id: a.attachment_id, category: a.category, caption: a.caption, sort_order: a.sort_order })),
  })).trades[0];
  const aiDayPath = `/journal/workbooks/${book}/days/${aiDay}`;
  const openAIDay = () => open('journal', `?jview=day&date=${aiDay}&workbook=${book}`);
  await openAIDay();
  await waitComment('');
  const handwritten = '手写评级：必须保留我的原始判断。';
  await comment.fill(handwritten);
  await submit(page.getByRole('button', { name: '保存本日复盘', exact: true }).first(), aiDayPath, 'PUT');
  const diagnose = async (concurrent = false) => {
    const start = upstreamRequests.length;
    const sections = ['OVERVIEW_CONCLUSION', 'EXECUTION_DISCIPLINE', 'KEY_TRADES'];
    // Every chapter must reach the external server before any response is released.
    const waiting = [];
    if (concurrent) chapterGate = (section) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Chapter concurrency barrier timed out: ${section}`)), 5000);
      waiting.push({ section, release: () => { clearTimeout(timer); resolve(); } });
      if (waiting.length === 3) waiting.forEach((entry) => entry.release());
    });
    const responses = sections.map((section) => page.waitForResponse((res) => apiPath('/ai/diagnose-day', 'POST')(res.request()) && res.request().postDataJSON().section === section));
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    try {
      for (const response of await Promise.all(responses)) {
        const data = await response.json();
        assert.equal(response.status(), 200, JSON.stringify(data));
        assert.ok(data.run_id);
        assert.equal(data.jev_used, true, data.jev_degraded_reason);
      }
      await page.getByText(/AI 诊断完成 3\/3 章/).waitFor();
      if (concurrent) assert.deepEqual(waiting.map((entry) => entry.section).sort(), [...sections].sort());
    } finally {
      chapterGate = null;
      waiting.forEach((entry) => entry.release());
    }
    return upstreamRequests.slice(start);
  };
  await diagnose(true);
  await page.locator('.jr-ai-tag').first().waitFor();
  await waitValue(comment, handwritten);
  await page.getByRole('group', { name: '评级点评 的 AI 建议', exact: true }).waitFor();
  assert.ok(!(await page.locator('body').innerText()).includes(reasoningSentinel));
  const noteCount = await page.locator('.jr-note-item').count();
  assert.equal(noteCount, 1);
  await diagnose();
  assert.equal(await page.locator('.jr-note-item').count(), noteCount, 'repeat diagnosis must merge categories, never append duplicates');
  const persistedRun = (await api('GET', aiDayPath)).latest_ai_run;
  assert.ok(persistedRun?.output?.trade_drafts.some((draft) => draft.trade_id === aiTrade.id));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.jr-ai-status').filter({ hasText: /上次诊断/ }).waitFor();
  await page.getByRole('button', { name: '填入上次诊断的空白字段', exact: true }).click();
  await page.locator('.jr-ai-tag').first().waitFor();
  await waitText(page.locator('.jr-comment-card'), handwritten);
  assert.equal((await api('GET', aiDayPath)).latest_ai_run.run_id, persistedRun.run_id);
  await submit(page.getByRole('button', { name: '保存本日复盘', exact: true }).first(), aiDayPath, 'PUT');
  console.log('PASS T10-01: DeepSeek reasoning/fenced JSON, concurrent chapters, handwritten protection, category merge and durable ai_runs');

  // T10-02: the intercepted bytes are the actual Go -> upstream HTTP body, not browser mocks.
  const summary = page.locator('.jr-ai-field').filter({ has: page.getByRole('button', { name: '编辑Executive Summary', exact: true }) });
  await summary.locator('.tx-num.is-money').waitFor();
  const clearSummary = await summary.innerText();
  assert.ok(clearSummary.includes('$'));
  await setZen(true);
  await summary.locator('.tx-num.is-money.is-masked').waitFor();
  assert.equal(await summary.locator('.tx-num.is-money:not(.is-masked)').count(), 0);
  assert.equal(await summary.locator('.tx-num.is-money').innerText(), '$••••');
  assert.ok(!/⟦\$:|\$[+−-]?\d/.test(await summary.innerText()), 'AI prose must contain no raw money markers or dollar amounts');
  assert.ok((await summary.innerText()).includes('1.95R') && (await summary.innerText()).includes('50%'));
  await setZen(false);
  await summary.locator('.tx-num.is-money:not(.is-masked)').waitFor();
  assert.ok((await summary.innerText()).includes('$195.00'));
  await setZen(true);
  const privateRequests = await diagnose();
  assert.equal(privateRequests.filter((request) => request.path === '/v1/chat/completions').length, 3);
  assert.ok(privateRequests.some((request) => request.path === '/v1/systemone'));
  for (const request of privateRequests) {
    for (const secret of [aiTrade.net_pnl, aiTrade.avg_entry_price, aiTrade.avg_exit_price, ...historicalAmounts, '$']) {
      assert.ok(!request.raw.includes(secret), `Privacy leak ${secret} in ${request.path}`);
    }
  }
  assert.ok(!/⟦\$:|\$[+−-]?\d/.test(await summary.innerText()));
  await setZen(false);
  console.log('PASS T10-02: captured upstream bytes contain no money/prices/dollar signs; AI money chips mask and restore while R/% stay visible');

  // T10-03: narrow PATCH and stale optimistic lock preserve every execution and image byte-for-byte.
  const beforeReview = await api('GET', `/intraday/trades/${aiTrade.id}`);
  const patched = await api('PATCH', `/intraday/trades/${aiTrade.id}/review`, {
    expected_revision: beforeReview.revision, lesson_summary_md: '手写经验总结：核对成交顺序。', setup_tags: ['回踩'], mistake_tags: ['复盘待核对'],
  });
  assert.equal(patched.revision, beforeReview.revision + 1);
  assert.equal(patched.lesson_summary_md, '手写经验总结：核对成交顺序。');
  assert.deepEqual(patched.setup_tags, ['回踩']);
  assert.deepEqual(patched.mistake_tags, ['复盘待核对']);
  for (const key of ['executions', 'attachments', 'notes_md', 'net_pnl', 'avg_entry_price', 'avg_exit_price']) assert.deepEqual(patched[key], beforeReview[key], `${key} changed in review PATCH`);
  assert.ok(patched.notes_md.includes(checklist));
  const conflict = await fetch(`${base}/api/v1/intraday/trades/${aiTrade.id}/review`, { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_revision: beforeReview.revision, lesson_summary_md: 'stale overwrite' }) });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await api('GET', `/intraday/trades/${aiTrade.id}`), patched, '409 must leave the whole trade unchanged');
  await openAIDay();
  const timeline = page.locator(`#jr-trade-${aiTrade.id}`);
  await timeline.locator('.jr-tl-row').click();
  await timeline.getByRole('heading', { name: '交易心得', exact: true }).waitFor();
  await timeline.getByRole('heading', { name: '经验总结', exact: true }).waitFor();
  await waitText(timeline.locator('.tx-note-card.is-lesson'), patched.lesson_summary_md);
  assert.equal(await timeline.locator('.tx-note-card:not(.is-lesson) .tx-num.is-money').count(), 2, 'both bare dollars and marked amounts must render as chips');
  await setZen(true);
  assert.equal(await timeline.locator('.tx-note-card:not(.is-lesson) .tx-num.is-money.is-masked').count(), 2);
  await noAmountsInDOM([aiTrade.avg_entry_price, aiTrade.net_pnl]);
  await setZen(false);
  await page.locator('#jr-reflect-0 .jr-reflect-jump').click();
  await page.locator(`#jr-trade-${aiTrade.id}.is-focused .jr-tl-row[aria-expanded="true"]`).waitFor();
  await page.getByRole('group', { name: '返回复盘结论', exact: true }).waitFor();
  await page.getByRole('button', { name: '回到 05 复盘结论', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'jr-reflect-0');
  assert.equal(await page.locator('.jr-backpill').count(), 0);
  console.log('PASS T10-03: review PATCH/409 preserves legs/images/checklist, 02 dual cards and 05 trade jump/return focus');

  // T10-04: real ultrawide layout measurements, content-driven rich/bare dossiers.
  await page.setViewportSize({ width: 3440, height: 1440 });
  assert.equal(await page.locator('.jr-seq').count(), 1);
  const journalWidth = await page.locator('#page-content').evaluate((el) => el.getBoundingClientRect().width);
  await open('history', `?expand=${aiTrade.id}`);
  const richDossier = page.locator(`article[aria-labelledby="dz-${aiTrade.id}"]`);
  await richDossier.locator('.dz-fills tbody tr').nth(2).waitFor();
  const historyWidth = await page.locator('#page-content').evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(historyWidth > journalWidth + 400, `history ${historyWidth}px vs journal ${journalWidth}px`);
  assert.equal(await richDossier.locator('.dz-lower[data-legs="1"][data-notes="1"][data-media="1"]').count(), 1);
  const overflow = await richDossier.locator('.dz-legs').evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth }));
  assert.ok(overflow.scroll <= overflow.client + 1, `multi-leg table overflows: ${JSON.stringify(overflow)}`);
  const bareTrade = (await api('POST', '/intraday/trades', { mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', opened_at: `${aiDay}T16:00:00Z`,
    total_qty: '1', avg_entry_price: '6500', avg_exit_price: '6501' })).trades[0];
  await open('history', `?expand=${bareTrade.id}`);
  const bareDossier = page.locator(`article[aria-labelledby="dz-${bareTrade.id}"]`);
  await bareDossier.getByRole('group', { name: '待补全复盘', exact: true }).waitFor();
  assert.equal(await bareDossier.locator('.dz-lower, .dz-fills, .dz-media').count(), 0);
  assert.ok((await bareDossier.locator('.dz-todo').boundingBox()).height <= 64);
  // Exercise standalone draft generation too (all three Jev answer types).
  const singleDraft = await submit(bareDossier.getByRole('button', { name: 'AI 起草本笔', exact: true }), '/ai/diagnose-trade', 'POST');
  assert.equal(singleDraft.data.trade_id, bareTrade.id);
  await waitText(bareDossier, 'AI 单笔心得');
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log('PASS T10-04: ultrawide history/journal width hierarchy, multi-leg Bento fit, compact bare trade, one daily PnL sparkline');

  // T10-05: Chinese FTS -> Jev, reference SSRF, CSV, book cards and both audits.
  await open('settings');
  await page.getByRole('tab', { name: '知识库与长期记忆', exact: true }).click();
  await page.locator('summary').filter({ hasText: '批量导入原书 / 读书笔记 Markdown' }).click();
  await page.getByLabel('书名 / 合集标题', { exact: true }).fill('回归执行笔记');
  await page.getByLabel('Markdown 正文', { exact: false }).fill('## 执行复盘\n止损后秒反手需要核对成交顺序；逆价亏损加仓需要补全当时的决策证据。');
  const imported = await submit(page.getByRole('button', { name: '导入知识库', exact: true }), '/memory/import-markdown', 'POST');
  assert.ok(imported.data.imported > 0);
  await page.getByRole('searchbox', { name: '关键词', exact: true }).fill('反手');
  const searchResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/memory/search' && new URL(res.url()).searchParams.get('q') === '反手');
  const searchStart = upstreamRequests.length;
  await page.getByRole('button', { name: '检索', exact: true }).click();
  const search = await (await searchResponse).json();
  assert.equal(search.jev_used, true, search.jev_degraded_reason);
  assert.ok(search.hits.some((hit) => hit.entry.content_md.includes('止损后秒反手')));
  assert.ok(upstreamRequests.slice(searchStart).some((request) => request.path === '/v1/systemone'));
  await page.getByText('已经 Jev 重排', { exact: true }).waitFor();
  await waitText(page.locator('.st-hits'), '止损后秒反手');
  const ssrf = await fetch(`${base}/api/v1/ai/fetch-reference`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://127.0.0.1:8791/api/v1/health', trading_day: aiDay }) });
  const ssrfBody = await ssrf.json();
  assert.equal(ssrf.status, 400, JSON.stringify(ssrfBody));
  await open('entry');
  await page.getByRole('tab', { name: '交割单 CSV 批量导入', exact: true }).click();
  const csv = 'Symbol,Time,Side,Qty,Price,Account\nMES,2026-07-10 10:00:00,BUY,1,6500,987654321012345678\nMES,2026-07-10 10:05:00,SELL,1,6501,987654321012345678';
  await page.locator('input[type="file"][accept=".csv,.txt,text/csv"]').setInputFiles({ name: 't10.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const csvStart = upstreamRequests.length;
  const mapped = await submit(page.getByRole('button', { name: 'AI 智能识别表头映射', exact: true }), '/ai/suggest-csv-mapping', 'POST');
  assert.equal(mapped.input.sample_rows[0][5], '***', 'browser must redact account before calling Go');
  assert.equal(mapped.data.column_mapping.account, 'Account');
  const csvRequest = upstreamRequests.slice(csvStart).find((request) => request.path === '/v1/chat/completions');
  assert.ok(csvRequest && !csvRequest.raw.includes('987654321012345678'));
  // The browser emits ***, then Go reduces every sample cell to a format-only token.
  assert.equal(JSON.parse(csvRequest.body.messages.find((m) => m.role === 'user').content).sample_rows[0][5], 'TEXT');
  await page.getByText(/已切换到「通用 \/ 自定义映射」并填入 6 个字段/).waitFor();
  await open('settings');
  await page.getByRole('tab', { name: '形态卡片库', exact: true }).click();
  await page.getByRole('button', { name: '从读书笔记一键拆卡', exact: true }).click();
  const extract = page.getByRole('dialog');
  await extract.getByLabel('读书笔记', { exact: false }).fill('止损后秒反手与逆价亏损加仓需分别记录证据。');
  const cards = await submit(extract.getByRole('button', { name: '开始拆卡', exact: true }), '/ai/extract-pattern-card', 'POST');
  assert.equal(cards.data.cards.length, 1);
  await waitValue(extract.getByLabel('标题', { exact: true }), '止损后反手复盘');
  await submit(extract.getByRole('button', { name: '保存选中 1 张入库', exact: true }), '/settings/pattern-cards', 'POST');
  await extract.getByText('已保存', { exact: true }).waitFor();
  await closeModal();
  await page.getByRole('heading', { name: '止损后反手复盘', exact: true }).waitFor();
  for (const [hash, button, path, expected] of [
    ['analytics', 'AI 漏水点体检', '/ai/audit-analytics', '五维体检：已核对当前筛选范围。'],
    ['stocks-holdings', '纪律与风控盲区体检', '/ai/audit-stocks', '组合体检：已核对当前账户。'],
  ]) {
    await open(hash);
    const audit = await submit(page.getByRole('button', { name: button, exact: true }), path, 'POST');
    assert.ok(audit.data.run_id);
    assert.equal(audit.data.summary, expected);
    await page.getByText(expected, { exact: true }).waitFor();
  }
  assert.deepEqual(upstreamErrors, []);
  console.log('PASS T10-05: Chinese FTS + Jev rerank, SSRF rejection, redacted CSV mapping, persisted book card and analytics/stock audits');

  // T10-06: R2 remediations — checklist marker spoof defense, unaccepted AI lesson isolation, draft baseRevision 409 lock, and US$/USD/美元 masking in phases & lessons.
  const spoofCheck = await api('PATCH', `/intraday/trades/${aiTrade.id}/review`, {
    expected_revision: (await api('GET', `/intraday/trades/${aiTrade.id}`)).revision,
    notes_md: '更新心得但尝试伪造空清单尾\n<!-- entry-checklist -->\n- [ ] 伪造项',
  });
  assert.ok(spoofCheck.notes_md.includes(checklist) && !spoofCheck.notes_md.includes('伪造项'), `checklist spoof must preserve DB checklist: ${spoofCheck.notes_md}`);

  // Save market_phases + lessons containing US$/USD/美元/⟦$:⟧ + an unaccepted AI lesson on aiDay.
  const curDayRev = await api('GET', aiDayPath);
  const unacceptedSentinel = 'UNACCEPTED_AI_RULE_DO_NOT_RECALL_9481';
  const savedWithFormats = await api('PUT', aiDayPath, {
    expected_revision: curDayRev.revision,
    ai_provenance: {
      'conclusion.lessons.1': { origin: 'ai', run_id: 'run_unaccepted', content_hash: 'h1', accepted: false },
    },
    overview: {
      ...curDayRev.overview,
      market_phases: [{
        title: '早盘突破 US$777.00',
        start_time: '09:30',
        end_time: '10:15',
        narrative: '回撤控制 888.00 USD 内',
        measured_move_target: '6611.25',
      }],
    },
    reference: curDayRev.reference,
    execution: curDayRev.execution,
    conclusion: {
      ...curDayRev.conclusion,
      lessons: [
        { title: '单笔铁律 999.00 美元', action: '触发止损超 ⟦$:777.00⟧ 立即减手', trade_id: aiTrade.id },
        { title: unacceptedSentinel, action: '未确认草稿不应进入次日历史承诺' },
      ],
    },
    scratchpad: curDayRev.scratchpad,
  });

  // Verify next-day diagnosis never receives unaccepted AI lessons in prior_commitments / memory.recent_lessons.
  const nextDay = '2026-07-13';
  await api('POST', '/intraday/trades', { mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', opened_at: `${nextDay}T14:00:00Z`, total_qty: '1', avg_entry_price: '6510', avg_exit_price: '6512', net_pnl: '10.00' });
  const nextDiagStart = upstreamRequests.length;
  const nextDiag = await api('POST', '/ai/diagnose-day', { workbook_id: book, trading_day: nextDay, section: 'OVERVIEW_CONCLUSION' });
  assert.equal(nextDiag.jev_used, true, nextDiag.jev_degraded_reason);
  for (const req of upstreamRequests.slice(nextDiagStart)) {
    assert.ok(!req.raw.includes(unacceptedSentinel), `unaccepted AI lesson leaked into next-day upstream payload: ${req.path}`);
  }

  // Verify DayView baseRevision lock across navigation when another session bumps server revision.
  await open('journal', `?jview=day&date=${aiDay}&wb=${book}`);
  await waitComment(handwritten);
  await comment.fill('会话 A 本地未保存草稿');
  await page.locator('.jr-savebar[data-visible="true"]').waitFor();
  // Session B saves a newer revision on the server while Session A navigates away and back.
  await api('PUT', aiDayPath, {
    expected_revision: savedWithFormats.revision,
    ai_provenance: savedWithFormats.ai_provenance,
    overview: { ...savedWithFormats.overview, grade_comment: '会话 B 已落库新版本' },
    reference: savedWithFormats.reference,
    execution: savedWithFormats.execution,
    conclusion: savedWithFormats.conclusion,
    scratchpad: savedWithFormats.scratchpad,
  });
  await page.locator('#sidebar').getByRole('link', { name: '统计总览', exact: true }).click();
  await page.locator('.ix-equity canvas, .ix-equity .ix-empty').first().waitFor();
  await page.locator('#sidebar').getByRole('link', { name: '复盘日志', exact: true }).click();
  await page.getByText(/已恢复本日未保存的草稿，但服务端已有新版本/).waitFor();
  const conflictSaveResp = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(aiDayPath) && res.request().method() === 'PUT');
  await page.locator('.jr-savebar button').click();
  assert.equal((await conflictSaveResp).status(), 409, 'stale restored draft must send original baseRevision and hit 409 instead of overwriting Session B');
  assert.equal((await api('GET', aiDayPath)).overview.grade_comment, '会话 B 已落库新版本');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /重载最新内容/ }).first().click();
  await waitText(page.locator('.jr-comment-card'), '会话 B 已落库新版本');
  console.log('PASS T10-06: checklist spoof guard, unaccepted AI lesson isolation, draft baseRevision 409 lock, and multi-format USD zen masking');

  // T10-07: DeepSeek search API (auto main-key reuse + <=128 rune batching), reasoning_effort UI,
  // full-width shallow-height AILiveStreamWindow (tool + thinking + content), cross-page persistence,
  // prior-day dependency warning modal, and parallel Tue/Wed independent execution.
  await open('settings');
  await page.getByRole('tab', { name: 'AI 与界面偏好', exact: true }).click();
  await mainAI.locator('#ai-main-key').fill('fixture-only-deepseek-key');
  await submit(mainAI.getByRole('button', { name: '保存配置', exact: true }), '/settings/ai', 'PUT');
  await mainAI.getByRole('button', { name: /精炼快速/ }).waitFor();
  assert.equal(await mainAI.getByRole('button', { name: /精炼快速/ }).getAttribute('aria-pressed'), 'true');
  const searchDetails = page.locator('details.st-module').filter({ hasText: '受控白名单联网搜索' });
  if ((await searchDetails.getAttribute('open')) === null) await searchDetails.locator('summary').click();
  await searchDetails.getByRole('button', { name: 'DeepSeek 搜索', exact: true }).click();
  const searchEnable = searchDetails.locator('input[type="checkbox"]');
  if (!(await searchEnable.isChecked())) await searchEnable.check();
  await searchDetails.locator('input[type="url"]').fill(mockURL);
  await submit(searchDetails.getByRole('button', { name: '保存模块', exact: true }), '/settings/ai', 'PUT');
  await searchDetails.getByText(/复用主模型/).first().waitFor();
  const dsSearchStart = upstreamRequests.length;
  await submit(searchDetails.getByRole('button', { name: '测试连通性', exact: true }), '/settings/ai/test', 'POST');
  await searchDetails.getByText('连通成功').waitFor();
  const dsSearchCalls = upstreamRequests.slice(dsSearchStart).filter((r) => r.path === '/v1/tools/search');
  assert.ok(dsSearchCalls.length >= 2 && dsSearchCalls.length <= 8, `expected batched DeepSeek /v1/tools/search calls, got ${dsSearchCalls.length}`);
  assert.ok(dsSearchCalls.every((r) => r.auth === 'Bearer fixture-only-deepseek-key'), 'DeepSeek search must reuse saved main API key');
  // Turn search back off for default sweep isolation.
  await searchEnable.uncheck();
  await submit(searchDetails.getByRole('button', { name: '保存模块', exact: true }), '/settings/ai', 'PUT');

  const tueDay = '2026-07-14', wedDay = '2026-07-15';
  await api('POST', '/intraday/trades', { mode: 'QUICK', workbook_id: book, symbol: 'MES', direction: 'LONG', opened_at: `${tueDay}T14:00:00Z`, total_qty: '1', avg_entry_price: '6520', avg_exit_price: '6524', net_pnl: '20.00', realized_r: '1.00' });
  await api('POST', '/intraday/trades', { mode: 'QUICK', workbook_id: book, symbol: 'MNQ', direction: 'SHORT', opened_at: `${wedDay}T14:30:00Z`, total_qty: '1', avg_entry_price: '21010', avg_exit_price: '21000', net_pnl: '20.00', realized_r: '1.25' });

  const makeDayGate = () => {
    let releaseFn;
    const waitP = new Promise((r) => { releaseFn = r; });
    const started = new Set();
    let allStartedFn;
    const allStarted = new Promise((r) => { allStartedFn = r; });
    return {
      markStarted(sec) { started.add(sec); if (started.size >= 3) allStartedFn(); },
      waitAllStarted: () => allStarted,
      waitRelease: () => waitP,
      release: () => releaseFn(),
    };
  };
  const tueGate = makeDayGate();
  const wedGate = makeDayGate();
  sseDayGates.set(tueDay, tueGate);
  sseDayGates.set(wedDay, wedGate);
  try {
    await open('journal', `?jview=day&date=${tueDay}&workbook=${book}`);
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    await tueGate.waitAllStarted();

    const streamWin = page.getByTestId('ai-live-stream-window');
    await streamWin.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="ai-live-stream-window"]');
      const txt = el?.textContent ?? '';
      return txt.includes('工具') && txt.includes('思考') && txt.includes('输出');
    }, null, { timeout: 6000 });
    const streamBox = await streamWin.boundingBox();
    assert.ok(streamBox && streamBox.width >= 500 && streamBox.height <= 96, `expected wide shallow stream ticker, got ${JSON.stringify(streamBox)}`);
    const pe = await streamWin.evaluate((el) => getComputedStyle(el).pointerEvents);
    assert.equal(pe, 'none', 'live stream window must be non-interactive / non-expandable');

    // P1-1 regression: toggling Zen ON both on-page and off-page (remount) after "$\n 195.00\n" must leave zero plaintext amounts!
    await setZen(true);
    await page.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="ai-live-stream-window"]')?.textContent ?? '';
      return !txt.includes('195.00');
    }, null, { timeout: 4000 });
    await setZen(false);
    await page.locator('#sidebar').getByRole('link', { name: '统计总览', exact: true }).click();
    await setZen(true);
    await page.locator('#sidebar').getByRole('link', { name: '复盘日志', exact: true }).click();
    await streamWin.waitFor({ state: 'visible' });
    assert.ok(!(await streamWin.innerText()).includes('195.00'), 'remounting stream window in Zen must purge pre-Zen plaintext');
    await setZen(false);

    // Navigate away across pages (#statistics -> #stocks-overview -> #settings) and back via SPA sidebar:
    await page.locator('#sidebar').getByRole('link', { name: '统计总览', exact: true }).click();
    await page.getByTestId('nav-journal-ai-running').waitFor({ state: 'visible' });
    assert.equal((await page.getByTestId('nav-journal-ai-running').innerText()).trim(), '诊断中');
    await page.locator('#sidebar').getByRole('link', { name: '设置与数据中心', exact: true }).click();
    assert.equal(await page.getByTestId('nav-journal-ai-running').isVisible(), true);
    await page.locator('#sidebar').getByRole('link', { name: '复盘日志', exact: true }).click();
    await page.getByRole('button', { name: /取消/ }).first().waitFor({ state: 'visible' });
    await streamWin.waitFor({ state: 'visible' });

    // Switch to Wednesday (2026-07-15) while Tuesday (2026-07-14) is still diagnosing -> dependency dialog must prompt!
    await page.locator('.jr-week button').filter({ hasText: '15' }).first().click();
    await page.getByText(wedDay).first().waitFor();
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    const depDialog = page.getByTestId('prior-day-dependency-dialog');
    await depDialog.waitFor({ state: 'visible' });
    assert.ok((await depDialog.innerText()).includes(tueDay), 'dependency dialog must cite running Tuesday');
    await page.getByTestId('confirm-parallel-diagnose').click();
    await wedGate.waitAllStarted();
    await page.waitForFunction(() => document.querySelector('[data-testid="nav-journal-ai-running"]')?.textContent?.includes('2天诊断中'));

    // Release Tuesday in the background while viewing Wednesday; Tuesday merges into draftCache without interrupting Wednesday!
    tueGate.release();
    await page.waitForFunction(() => document.querySelector('[data-testid="nav-journal-ai-running"]')?.textContent?.trim() === '诊断中');
    assert.equal(await streamWin.isVisible(), true, 'Wednesday stream must remain active after Tuesday finishes');

    // Release Wednesday; live stream window must immediately unmount and leave zero reasoning text in DOM!
    wedGate.release();
    await page.getByText('AI 诊断完成 3/3 章').waitFor();
    assert.equal(await streamWin.count(), 0, 'live stream window must unmount when diagnosis finishes');
    assert.equal(await page.getByTestId('nav-journal-ai-running').count(), 0);
    assert.ok(!(await page.locator('body').innerText()).includes('正在推演'), 'transient thinking text must not remain after completion');

    // Switch back to Tuesday and verify background-merged purple AI drafts are waiting intact!
    await page.locator('.jr-week button').filter({ hasText: '14' }).first().click();
    await page.locator('.jr-ai-tag').first().waitFor();

    // P1-2 & P1-3 regression: on a day with an existing saved latest_ai_run (wedDay), starting a background/remote run,
    // cancelling it (awaiting server cancel confirmation), and immediately re-running must NEVER backfill old run on cancel
    // and must let the fresh rerun complete cleanly without delayed-cancel collision!
    await page.locator('.jr-week button').filter({ hasText: '15' }).first().click();
    await page.getByText(wedDay).first().waitFor();
    // Clear any unsaved AI draft on wedDay so executive_summary is blank while latest_ai_run exists on server:
    const cleanWed = await api('GET', `/journal/workbooks/${book}/days/${wedDay}`);
    assert.ok(cleanWed.latest_ai_run?.id, 'wedDay must have an existing historical latest_ai_run');
    await open('journal', `?jview=day&date=${wedDay}&workbook=${book}`);
    assert.equal(await page.locator('.jr-ai-tag').count(), 0, 'fresh reload starts with zero unaccepted AI tags');

    const cancelGate = makeDayGate();
    sseDayGates.set(wedDay, cancelGate);
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    if (await page.getByTestId('prior-day-dependency-dialog').isVisible().catch(() => false)) {
      await page.getByTestId('confirm-parallel-diagnose').click();
    }
    await cancelGate.waitAllStarted();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByText(/已取消 AI 诊断/).waitFor();
    assert.equal(await page.locator('.jr-ai-tag').count(), 0, 'cancelled diagnosis must never backfill historical latest_ai_run');

    // Immediate rerun right after cancel must succeed cleanly on a new JobID!
    sseDayGates.delete(wedDay);
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    if (await page.getByTestId('prior-day-dependency-dialog').isVisible().catch(() => false)) {
      await page.getByTestId('confirm-parallel-diagnose').click();
    }
    await page.getByText('AI 诊断完成 3/3 章').waitFor();
    await page.locator('.jr-ai-tag').first().waitFor();
  } finally {
    tueGate.release();
    wedGate.release();
    sseDayGates.clear();
  }
  console.log('PASS T10-07: DeepSeek search key reuse, live Tool+Thinking+Content ticker, cross-page persistence, prior-day prompt & parallel Tue/Wed runs');

  // Final privacy sweep includes the newly persisted AI drafts and expanded trade content.
  const sweepAmounts = [...historicalAmounts, ...stockAmounts, aiTrade.net_pnl, aiTrade.avg_entry_price, aiTrade.avg_exit_price, '777.00', '888.00', '999.00', '6611.25'];
  for (const hash of ['journal', 'history', 'analytics', 'stocks-holdings', 'stocks-overview', 'stocks-performance', 'stocks-activities']) {
    const query = hash === 'journal' ? `?jview=day&date=${aiDay}&workbook=${book}` : hash === 'history' ? `?expand=${aiTrade.id}` : '';
    await open(hash, query);
    await page.waitForLoadState('networkidle');
    await setZen(true);
    const showSweepContent = async () => {
      if (hash === 'journal') await page.locator(`#jr-trade-${aiTrade.id} .jr-tl-row`).click();
      if (hash === 'analytics' || hash === 'stocks-holdings') {
        await submit(page.locator('button.ai-trigger').filter({ hasText: hash === 'analytics' ? 'AI 漏水点体检' : '纪律与风控盲区体检' }),
          hash === 'analytics' ? '/ai/audit-analytics' : '/ai/audit-stocks', 'POST');
        await page.getByText(hash === 'analytics' ? '五维体检：已核对当前筛选范围。' : '组合体检：已核对当前账户。', { exact: true }).waitFor();
      }
    };
    await showSweepContent();
    await noAmountsInDOM(sweepAmounts);
    await page.reload({ waitUntil: 'networkidle' });
    await showSweepContent();
    await noAmountsInDOM(sweepAmounts);
    await setZen(false);
  }
  assert.deepEqual(errors, []);
  console.log('PASS P1-06: whole-document scan of text, DOM values and accessibility attributes in both privacy toggle orders');
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await exited.catch(() => undefined);
  // The Go transport can keep its upstream socket alive until process shutdown.
  await new Promise((resolve) => {
    mockAI.close(resolve);
    mockAI.closeAllConnections();
  });
  lines.close();
  await rm(state, { recursive: true, force: true });
}
