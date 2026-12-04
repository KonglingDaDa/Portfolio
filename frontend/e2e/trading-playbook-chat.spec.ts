import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { test, expect, tinyPNG } from './helpers/harness';

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a valid multi-entry .docx ZIP with Heading1/paragraphs AND an embedded media PNG that must be skipped. */
function buildSampleDocx(): Buffer {
  const entries: { name: string; data: Buffer }[] = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>', 'utf8'),
    },
    {
      name: 'word/document.xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 风险管理与执行复盘</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>每笔交易入场前写下止损位置与放弃条件；连续止损后先暂停复盘，再决定是否继续交易。</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>情形</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>处置原则</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr><w:tc><w:p><w:r><w:t>DOCX_STREAM_TOKEN_9921</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>等待确认信号后再入场</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        '</w:body></w:document>',
        'utf8',
      ),
    },
    {
      name: 'word/media/chart_ignored.png',
      data: tinyPNG(24, 96, 180),
    },
  ];

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const localBlock = Buffer.concat([local, nameBuf, compressed]);
    locals.push(localBlock);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += localBlock.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

test('trading-playbook-docx-vision-and-day-chat', async ({ page, app, ui, ai }) => {
  const { api, base } = app;
  const { open, setZen, submit, closeModal } = ui;
  const { mockURL, upstreamRequests } = ai;

  await api('PUT', '/settings/ai', {
    base_url: mockURL,
    model: 'deepseek-v4-pro',
    max_tokens: 8192,
    jev: { enabled: true, base_url: mockURL, model: 'jev-latest' },
  });

  await test.step('P1-01: empty-by-default playbook, free-form save, tag sync and intraday-only injection', async () => {
    const empty = await api('GET', '/settings/trading-playbook');
    assert.deepEqual(empty, { enabled: true, name: '', chart_platform: '', primary_symbols: [], core_logic: '', review_focus: '', custom_setup_tags: [], custom_mistake_tags: [] });

    await open('settings', '?tab=playbook');
    const panel = page.getByTestId('playbook-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('我的交易系统');
    await expect(panel).toContainText('待填写 · 填入内容保存后自动注入日内 AI');
    for (const id of ['playbook-name', 'playbook-chart-platform', 'playbook-symbol-input', 'playbook-core-logic', 'playbook-review-focus', 'playbook-setup-tag-input', 'playbook-mistake-tag-input']) {
      await expect(page.getByTestId(id)).toHaveValue('');
    }
    await expect(panel.getByRole('listitem')).toHaveCount(0);
    await expect(page.getByTestId('playbook-save-btn')).toBeDisabled();
    await expect(page.getByTestId('playbook-clear-btn')).toHaveCount(0);

    await page.getByTestId('playbook-name').fill('E2E 通用日内系统');
    await page.getByTestId('playbook-chart-platform').fill('TradingView');
    const symbols = page.getByTestId('playbook-symbol-input');
    await symbols.fill('mes, aapl');
    await symbols.press('Enter');
    await page.getByTestId('playbook-core-logic').fill('1. 只在趋势明确时顺势入场\n2. 入场前写好止损与放弃条件\n3. 盈亏比至少 1:2，单笔风险不超过账户 1%');
    await page.getByTestId('playbook-review-focus').fill('- 区分计划内止损与违纪亏损\n- 检查连亏后是否放大仓位');
    const setupInput = page.getByTestId('playbook-setup-tag-input');
    await setupInput.fill('E2E 自定义入场');
    await setupInput.press('Enter');
    const mistakeInput = page.getByTestId('playbook-mistake-tag-input');
    await mistakeInput.fill('E2E 自定义违纪');
    await mistakeInput.press('Enter');
    await expect(panel).toContainText('已启用 · 自动注入日内诊断、审阅与追问');

    const saved = await submit(page.getByTestId('playbook-save-btn'), '/settings/trading-playbook', 'PUT');
    assert.equal(saved.data.name, 'E2E 通用日内系统');
    assert.deepEqual(saved.data.primary_symbols, ['MES', 'AAPL']);
    assert.ok(saved.data.core_logic.startsWith('1. 只在趋势明确时顺势入场'));
    assert.ok(saved.data.review_focus.includes('区分计划内止损与违纪亏损'));
    assert.deepEqual(saved.data.custom_setup_tags, ['E2E 自定义入场']);
    assert.deepEqual(saved.data.custom_mistake_tags, ['E2E 自定义违纪']);
    await expect(page.getByTestId('playbook-save-btn')).toBeDisabled();

    // Reload proves the server, not the form, is the source of truth.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('playbook-core-logic')).toHaveValue(saved.data.core_logic);

    await open('entry');
    await expect(page.locator('body')).toContainText('E2E 自定义入场');

    const tagTrade = (await api('POST', '/intraday/trades', { mode: 'QUICK', workbook_id: 'wb_default_live', symbol: 'MES', direction: 'LONG',
      trading_day: '2026-07-14', opened_at: '2026-07-14T14:00:00Z', total_qty: '1', avg_entry_price: '5500', avg_exit_price: '5501' })).trades[0];
    await open('journal', '?jview=sheet');
    await page.getByRole('button', { name: /打开 2026-07-14 .*MES 单笔复盘/ }).click();
    const setupGroup = page.getByRole('group', { name: '我的交易系统 · 战法标签' });
    await expect(setupGroup.getByRole('button', { name: 'E2E 自定义入场' })).toBeVisible();
    await expect(page.locator('.jr-tag-check', { hasText: 'E2E 自定义违纪' })).toBeVisible();
    await closeModal();

    const beforeDraft = upstreamRequests.length;
    const draft = await api('POST', '/ai/diagnose-trade', { trade_id: tagTrade.id });
    assert.equal(draft.trade_id, tagTrade.id);
    const draftCall = upstreamRequests.slice(beforeDraft).find((r) => r.path === '/v1/chat/completions');
    assert.ok(draftCall?.body.messages.find((m) => m.role === 'system')?.content.includes('<personal_trading_playbook>'), 'intraday draft must inject the playbook');
    assert.ok(draftCall?.raw.includes('E2E 通用日内系统'));

    const account = await api('POST', '/stocks/accounts', { name: 'Playbook isolation', currency: 'USD' });
    await api('POST', '/stocks/activities', { account_id: account.id, activity_type: 'BUY', symbol: 'AAPL', occurred_at: '2026-07-01T14:00:00Z', qty: '1', price: '200', fee: '1', net_amount: '-201' });
    const beforeStocks = upstreamRequests.length;
    await api('POST', '/ai/audit-stocks', { account_id: account.id });
    const stockCall = upstreamRequests.slice(beforeStocks).find((r) => r.path === '/v1/chat/completions');
    assert.ok(stockCall, 'stock audit must reach the model');
    assert.ok(!stockCall.raw.includes('personal_trading_playbook') && !stockCall.raw.includes('E2E 通用日内系统'), 'stock audit must never see the intraday playbook');
  });

  await test.step('P1-02: generic .docx import with media skipping, idempotent re-import and no attachment files', async () => {
    await open('settings', '?tab=memory');
    await expect(page.getByRole('button', { name: /内置|一键导入/ })).toHaveCount(0);
    await expect(page.locator('body')).toContainText('导入 .docx 文档 / 读书笔记');

    const listAttachments = async () => {
      try { return await readdir(join(app.state, 'attachments'), { recursive: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    };
    const attachmentsBefore = await listAttachments();
    const docxFile = {
      name: '通用读书笔记_验证.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: buildSampleDocx(),
    };
    await page.getByTestId('import-docx-input').setInputFiles(docxFile);
    const docxRes = await submit(page.getByTestId('import-docx-submit'), '/memory/import-docx', 'POST');
    assert.ok(docxRes.data.imported >= 1);

    const searchHits = await api('GET', '/memory/search?q=DOCX_STREAM_TOKEN_9921&kind=BOOK_NOTE');
    assert.equal(searchHits.hits.length, 1);
    assert.ok(searchHits.hits[0].entry.title.includes('通用读书笔记 验证'));
    assert.ok(searchHits.hits[0].entry.title.includes('第一章 风险管理与执行复盘'));
    assert.ok(searchHits.hits[0].entry.content_md.includes('等待确认信号后再入场'));

    await page.getByTestId('import-docx-input').setInputFiles(docxFile);
    const again = await submit(page.getByTestId('import-docx-submit'), '/memory/import-docx', 'POST');
    assert.equal(again.data.imported, 0, 're-importing the same document must be idempotent');
    assert.ok(again.data.skipped >= 1);
    assert.equal((await api('GET', '/memory/search?q=DOCX_STREAM_TOKEN_9921&kind=BOOK_NOTE')).hits.length, 1);
    assert.deepEqual(await listAttachments(), attachmentsBefore, 'embedded word/media images must never land in attachments/');
  });

  await test.step('P1-03: Vision flashcard image extraction & Zen-mode outbound image block', async () => {
    await open('settings', '?tab=patterns');
    await setZen(true);
    await page.getByRole('button', { name: /一键拆卡/ }).click();
    const modal = page.locator('dialog[open]');
    await expect(modal).toBeVisible();

    await modal.getByTestId('extract-card-image-input').setInputFiles({
      name: 'pattern-card.png',
      mimeType: 'image/png',
      buffer: tinyPNG(48, 128, 96),
    });
    await expect(modal.locator('.st-vision-preview img')).toBeVisible();

    const submitExtract = modal.getByRole('button', { name: /开始拆卡/ });
    await expect(submitExtract).toBeDisabled();
    const cardsBefore = await api('GET', '/settings/pattern-cards');
    const reqCountBefore = upstreamRequests.length;
    const rawBlock = await fetch(`${base}/api/v1/ai/extract-pattern-card`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '', attachment_id: 'att_nonexistent_checked_after_zen' }),
    });
    assert.equal(rawBlock.status, 400);
    assert.equal(upstreamRequests.length, reqCountBefore, 'Zen mode must never send image bytes upstream');

    await closeModal();
    await setZen(false);
    await page.getByRole('button', { name: /一键拆卡/ }).click();
    await expect(modal).toBeVisible();
    await modal.getByTestId('extract-card-image-input').setInputFiles({
      name: 'pattern-card.png',
      mimeType: 'image/png',
      buffer: tinyPNG(48, 128, 96),
    });
    await expect(modal.locator('.st-vision-preview img')).toBeVisible();
    await expect(submitExtract).toBeEnabled();
    const extracted = await submit(submitExtract, '/ai/extract-pattern-card', 'POST');
    assert.equal(extracted.data.cards.length, 1);
    assert.ok(extracted.data.cards[0].attachment_id);
    assert.equal(extracted.data.cards[0].title, '图卡识图：区间假突破');

    await submit(modal.getByRole('button', { name: /保存选中 1 张入库/ }), '/settings/pattern-cards', 'POST');
    const cardsAfter = await api('GET', '/settings/pattern-cards');
    assert.equal(cardsAfter.length, cardsBefore.length + 1);
    const createdCard = cardsAfter.find((c: { title: string }) => c.title === '图卡识图：区间假突破');
    assert.ok(createdCard?.attachment_id);
    await closeModal();
  });

  await test.step('P1-04: Inline Journal Multi-Turn Free Chat, playbook injection, reasoning strip, Zen isolation & two-step clear', async () => {
    const book = 'wb_default_live';
    const chatDay = '2026-07-15';
    const mkTrade = (openTime: string, closeTime: string, entry: string, exit: string, stop: string, target: string, net: string) =>
      api('POST', '/intraday/trades', {
        mode: 'QUICK',
        workbook_id: book,
        symbol: 'MES',
        direction: 'LONG',
        trading_day: chatDay,
        opened_at: `${chatDay}T${openTime}Z`,
        closed_at: `${chatDay}T${closeTime}Z`,
        total_qty: '2',
        avg_entry_price: entry,
        avg_exit_price: exit,
        initial_stop_price: stop,
        target_price: target,
        total_fees: '2.50',
        net_pnl: net,
        notes_md: '未等确认信号提前入场被止损',
      });
    await mkTrade('13:35:00', '13:42:00', '5500.00', '5496.00', '5496.00', '5504.00', '-42.50');
    await mkTrade('13:50:00', '13:58:00', '5500.25', '5496.25', '5496.25', '5504.25', '-42.50');
    await mkTrade('14:10:00', '14:25:00', '5498.00', '5494.00', '5494.00', '5502.00', '-42.50');

    await open('journal', `?jview=day&date=${chatDay}&workbook=${book}`);
    const chatCard = page.getByTestId('day-free-chat-card');
    await expect(chatCard).toBeVisible();
    const position = await chatCard.evaluate((el) => getComputedStyle(el).position);
    assert.notEqual(position, 'fixed');

    const reqBeforeTurn1 = upstreamRequests.length;
    const quickBtn = chatCard.getByRole('button', { name: '对照我的交易系统，逐笔复盘今天最关键的一单', exact: true });
    await submit(quickBtn, '/ai/day-chat', 'POST');
    await expect(chatCard).toContainText('教练复盘解答');
    await expect(chatCard.getByLabel('引用书目章节')).toBeVisible();
    await expect(chatCard.locator('details.jr-chat-reason')).toContainText('查看思考摘要');

    const turn1Upstream = upstreamRequests.slice(reqBeforeTurn1).find((r) => r.path === '/v1/chat/completions');
    assert.ok(turn1Upstream, 'Turn 1 must hit chat completions');
    const turn1System = turn1Upstream.body.messages.find((m) => m.role === 'system')?.content ?? '';
    assert.ok(turn1System.includes('<personal_trading_playbook>'), 'Day chat system prompt must inject the custom playbook');
    assert.ok(turn1System.includes('只在趋势明确时顺势入场'), 'Free-form core logic must reach the model verbatim');

    const reqBeforeTurn2 = upstreamRequests.length;
    const input = chatCard.getByTestId('day-chat-input');
    await input.fill('第 3 笔止损后马上原位重进，下次应该怎么改？');
    const turn2Wait = page.waitForResponse((res) => res.url().includes('/api/v1/ai/day-chat') && res.request().method() === 'POST');
    await input.press('Enter');
    assert.equal((await turn2Wait).status(), 200);
    await expect(chatCard.locator('article.jr-chat-turn')).toHaveCount(2);

    const turn2Upstream = upstreamRequests.slice(reqBeforeTurn2).find((r) => r.path === '/v1/chat/completions');
    assert.ok(turn2Upstream);
    assert.ok(!turn2Upstream.raw.includes('DAY_CHAT_REASONING_SENTINEL'), 'Prior turn reasoning summary must be stripped on resend');
    assert.ok(turn2Upstream.raw.includes('教练复盘解答'), 'Prior turn answer_md must be preserved in multi-turn context');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('day-free-chat-card').locator('article.jr-chat-turn')).toHaveCount(2);

    // R1 P1-1: unsent plaintext draft containing money must be wiped from DOM when switching to Zen mode
    await input.fill('未发送草稿包含明文净亏 $99887.65');
    await setZen(true);
    await expect(page.getByTestId('day-chat-input')).toHaveValue('');
    assert.ok(!(await page.locator('body').innerText()).includes('99887.65'), 'Zen switch must wipe unsent chat draft');
    await expect(chatCard.locator('article.jr-chat-turn')).toHaveCount(0);
    const reqBeforeZenChat = upstreamRequests.length;
    await input.fill('隐私模式下复盘今天的三笔节奏与 1:2 规则');
    await submit(chatCard.getByTestId('day-chat-send'), '/ai/day-chat', 'POST');
    await expect(chatCard.locator('article.jr-chat-turn')).toHaveCount(1);
    for (const r of upstreamRequests.slice(reqBeforeZenChat)) {
      for (const secret of ['5500.00', '5496.00', '-42.50', '42.5', '$']) {
        assert.ok(!r.raw.includes(secret), `Zen chat leaked ${secret} in ${r.path}`);
      }
      if (r.path === '/v1/chat/completions') {
        const zenSystem = r.body.messages.find((m) => m.role === 'system')?.content ?? '';
        assert.ok(zenSystem.includes('<personal_trading_playbook>') && zenSystem.includes('1:2') && zenSystem.includes('1%'), 'Zen keeps dimensionless playbook notation such as 1:2 and 1%');
      }
    }

    await setZen(false);
    await expect(chatCard.locator('article.jr-chat-turn')).toHaveCount(2);
    const clearBtn = chatCard.getByTestId('day-chat-clear');
    await clearBtn.click();
    await expect(clearBtn).toContainText('确认清空本日对话？');
    const delWait = page.waitForResponse((res) => res.url().includes('/api/v1/ai/day-chat') && res.request().method() === 'DELETE');
    await clearBtn.click();
    assert.equal((await delWait).status(), 204);
    await expect(chatCard.locator('article.jr-chat-turn')).toHaveCount(0);
  });
});
