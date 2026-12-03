import { readFile } from 'node:fs/promises';
import { test, expect } from './helpers/harness';
import { seedReview } from './helpers/fixtures';
import { readZip } from './helpers/zip';

for (const [label, format] of [['导出 Markdown 包', 'markdown'], ['导出 Notion 导入包', 'notion']] as const) {
  test(`${format}: browser download contains daily review prose and original images`, async ({ app, page, ui }) => {
    const fixture = await seedReview(app);
    await ui.open('journal', `?jview=day&date=${fixture.day}&wb=wb_default_live`);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: label, exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`portfolio-${format}-day-${fixture.day}.zip`);
    const filename = await download.path();
    expect(filename).not.toBeNull();
    const files = readZip(await readFile(filename!));
    const markdown = [...files].filter(([name]) => name.endsWith('.md'));
    expect(markdown.length).toBeGreaterThan(0);
    const text = markdown.map(([, bytes]) => bytes.toString('utf8')).join('\n');
    for (const expected of ['完整备份评级正文', '导出总览正文', '复盘手记正文：逐笔核对实际成交。', fixture.day, 'MES']) expect(text).toContain(expected);
    const images = [...files].filter(([name]) => /\.(png|jpg|webp)$/i.test(name));
    expect(images).toHaveLength(3);
    for (const image of fixture.attachments) {
      const response = await fetch(`${app.base}/api/v1/attachments/${image.attachment_id}`);
      expect(response.status).toBe(200);
      const original = Buffer.from(await response.arrayBuffer());
      expect(images.some(([, bytes]) => bytes.equals(original))).toBe(true);
    }
    // Every Markdown image link resolves inside the downloaded archive.
    for (const [, bytes] of markdown) {
      for (const match of bytes.toString('utf8').matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
        expect([...files.keys()].some((name) => match[1]!.endsWith(name) || name.endsWith(match[1]!))).toBe(true);
      }
    }
  });
}
