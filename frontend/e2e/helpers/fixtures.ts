import assert from 'node:assert/strict';
import type { Portfolio } from './harness';
import { tinyPNG } from './png';

export async function seedRichTrade(app: Portfolio, day = '2026-07-10') {
  const attachments = [];
  for (const [index, color] of [[20, 90, 180], [30, 160, 90], [200, 80, 50]].entries()) {
    const image = tinyPNG(color[0]!, color[1]!, color[2]!);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(image)], { type: 'image/png' }), `fixture-${index}.png`);
    const response = await fetch(`${app.base}/api/v1/attachments`, { method: 'POST', body: form });
    const attachment = await response.json();
    assert.ok(response.ok, JSON.stringify(attachment));
    attachments.push({ attachment_id: attachment.id, category: 'ENTRY', caption: `实测图片 ${index}`, sort_order: index });
  }
  const input = {
    mode: 'EXECUTIONS', workbook_id: 'wb_default_live', symbol: 'MES', direction: 'LONG', trading_day: day,
    initial_stop_price: '6990', execution_legs: [
      { action: 'BUY', qty: '2', price: '7000', fee: '1', executed_at: `${day}T14:01:00Z` },
      { action: 'BUY', qty: '2', price: '7004', fee: '2', executed_at: `${day}T14:02:00Z` },
      { action: 'SELL', qty: '4', price: '7012', fee: '2', executed_at: `${day}T14:03:00Z` },
    ], attachments,
  };
  const data = await app.api('POST', '/intraday/trades', input);
  return { input, data, trade: data.trades[0], attachments };
}

export async function seedReview(app: Portfolio, day = '2026-07-10') {
  const rich = await seedRichTrade(app, day);
  const path = `/journal/workbooks/wb_default_live/days/${day}`;
  const review = await app.api('GET', path);
  const saved = await app.api('PUT', path, {
    expected_revision: review.revision, ai_provenance: review.ai_provenance,
    reference: review.reference, execution: review.execution, conclusion: review.conclusion,
    overview: { ...review.overview, grade_comment: '完整备份评级正文', executive_summary: '导出总览正文' },
    scratchpad: { markdown: '复盘手记正文：逐笔核对实际成交。' },
  });
  return { ...rich, review: saved, day, path };
}
