import assert from 'node:assert/strict';
import { test, seedBaseline } from './helpers/harness';
import { seedRichTrade } from './helpers/fixtures';

// Each domain owns a fresh Go process, database and browser context. Steps preserve
// the original hardreview assertion IDs and timing barriers for trace navigation.
test('journal-ai-memory', async ({ page, app, ui, ai }) => {
  const { api, base } = app;
  const { book, stock } = await seedBaseline(app);
  const { errors, open, waitValue, waitText, setZen, closeModal, apiPath, submit, noAmountsInDOM } = ui;

  const { mockURL, upstreamRequests, upstreamErrors, reasoningSentinel, sseDayGates } = ai;
  const rich = await seedRichTrade(app, '2026-06-08');
  const fillsSaved = { input: rich.input, data: rich.data };
  const savedMulti = rich.trade;
  const historicalAmounts = ['4321.987654321', '89.87654321', '6321.987654', '6333.987654'];
  const stockAmounts = [stock.price, stock.fee, stock.net_amount, '292.123456', '435.654321'];
  const comment = page.getByRole('textbox', { name: '评级点评' });
  const waitComment = async (value: string) => {
    await page.getByRole('button', { name: /^(完成)?编辑评级点评$/ }).waitFor();
    const edit = page.getByRole('button', { name: '编辑评级点评', exact: true });
    if (await edit.count()) await edit.click();
    await waitValue(comment, value);
  };
  const { mainAI, aiDay, checklist, aiTrade, aiDayPath, openAIDay, handwritten, diagnose } = await test.step("T10-01: DeepSeek reasoning/fenced JSON, concurrent chapters, handwritten protection, category merge and durable ai_runs", async () => {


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
    attachments: savedMulti.attachments.map((a: { attachment_id: string; category: string; caption: string; sort_order: number }) => ({ attachment_id: a.attachment_id, category: a.category, caption: a.caption, sort_order: a.sort_order })),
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
    const waiting: { section: string; release: () => void }[] = [];
    if (concurrent) ai.chapterGate = (section) => new Promise((resolve, reject) => {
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
      ai.chapterGate = null;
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
  assert.ok(persistedRun?.output?.trade_drafts.some((draft: { trade_id: string }) => draft.trade_id === aiTrade.id));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.jr-ai-status').filter({ hasText: /上次诊断/ }).waitFor();
  await page.getByRole('button', { name: '填入上次诊断的空白字段', exact: true }).click();
  await page.locator('.jr-ai-tag').first().waitFor();
  await waitText(page.locator('.jr-comment-card'), handwritten);
  assert.equal((await api('GET', aiDayPath)).latest_ai_run.run_id, persistedRun.run_id);
  await submit(page.getByRole('button', { name: '保存本日复盘', exact: true }).first(), aiDayPath, 'PUT');

    return { mainAI, aiDay, checklist, aiTrade, aiDayPath, openAIDay, handwritten, diagnose };
  });

  await test.step("T10-02: captured upstream bytes contain no money/prices/dollar signs; AI money chips mask and restore while R/% stay visible", async () => {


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

  });

  await test.step("T10-03: review PATCH/409 preserves legs/images/checklist, 02 dual cards and 05 trade jump/return focus", async () => {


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

  });

  await test.step("T10-04: ultrawide history/journal width hierarchy, multi-leg Bento fit, compact bare trade, one daily PnL sparkline", async () => {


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
  const todoBox = await bareDossier.locator('.dz-todo').boundingBox();
  assert.ok(todoBox && todoBox.height <= 64);
  // Exercise standalone draft generation too (all three Jev answer types).
  const singleDraft = await submit(bareDossier.getByRole('button', { name: 'AI 起草本笔', exact: true }), '/ai/diagnose-trade', 'POST');
  assert.equal(singleDraft.data.trade_id, bareTrade.id);
  await waitText(bareDossier, 'AI 单笔心得');
  await page.setViewportSize({ width: 1440, height: 1000 });

  });

  await test.step("T10-05: Chinese FTS + Jev rerank, SSRF rejection, redacted CSV mapping, persisted book card and analytics/stock audits", async () => {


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
  assert.ok(search.hits.some((hit: { entry: { content_md: string } }) => hit.entry.content_md.includes('止损后秒反手')));
  assert.ok(upstreamRequests.slice(searchStart).some((request) => request.path === '/v1/systemone'));
  await page.getByText('已经 Jev 重排', { exact: true }).waitFor();
  await waitText(page.locator('.st-hits'), '止损后秒反手');
  const ssrf = await fetch(`${base}/api/v1/ai/fetch-reference`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://127.0.0.1:1/api/v1/health', trading_day: aiDay }) });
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
  assert.equal(JSON.parse(csvRequest.body.messages.find((m) => m.role === 'user')!.content).sample_rows[0][5], 'TEXT');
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
  ] as const) {
    await open(hash);
    const audit = await submit(page.getByRole('button', { name: button, exact: true }), path, 'POST');
    assert.ok(audit.data.run_id);
    assert.equal(audit.data.summary, expected);
    await page.getByText(expected, { exact: true }).waitFor();
  }
  assert.deepEqual(upstreamErrors, []);

  });

  await test.step("T10-06: checklist spoof guard, unaccepted AI lesson isolation, draft baseRevision 409 lock, and multi-format USD zen masking", async () => {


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

  });

  await test.step("T10-07: DeepSeek search key reuse, live Tool+Thinking+Content ticker, cross-page persistence, prior-day prompt & parallel Tue/Wed runs", async () => {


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
    let releaseFn!: () => void;
    const waitP = new Promise<void>((r) => { releaseFn = r; });
    const started = new Set<string>();
    let allStartedFn!: () => void;
    const allStarted = new Promise<void>((r) => { allStartedFn = r; });
    return {
      markStarted(sec: string) { started.add(sec); if (started.size >= 3) allStartedFn(); },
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

  });

  await test.step("P1-06: whole-document scan of text, DOM values and accessibility attributes in both privacy toggle orders", async () => {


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

  });

});
