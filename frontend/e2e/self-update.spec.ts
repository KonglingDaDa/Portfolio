import { test, expect } from '@playwright/test';
import { startPortfolio } from './helpers/harness';
import { browserHelpers } from './helpers/browser';
import { createMockAI } from './helpers/mock-ai';
import { createUpdateRelease } from './helpers/update-release';
import { seedRichTrade } from './helpers/fixtures';

// Both transitions use a real signed release, self-check, watchdog and replacement
// engine. The only substitutes are the external release and AI HTTP servers.
test('signed update UI blocks active AI, rolls back a crash, then upgrades without ledger loss', async ({ page }) => {
  test.setTimeout(240_000);
  const release = await createUpdateRelease();
  const ai = await createMockAI();
  const app = await startPortfolio(release.install);
  const ui = browserHelpers(page, app.base);
  // The decorative pill has pointer-events:none; its hit area belongs to the
  // settings link underneath. Click the actual on-screen badge coordinates.
  const clickUpdateBadge = async () => {
    const box = await page.getByTestId('nav-settings-update').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  };
  try {
    const rich = await seedRichTrade(app);
    const tradeBefore = await app.api('GET', `/intraday/trades/${rich.trade.id}`);
    const initial = await app.api('GET', '/health');
    expect(initial.version).toBe('v0.1.0');
    await app.api('PATCH', '/settings/update', { auto_download: false, auto_apply_idle: false, check_interval_hours: 0 });
    const badAsset = await release.publish('bad');
    await ui.open('settings', '?tab=update');
    await page.getByRole('button', { name: '立即检查更新', exact: true }).click();
    await expect(page.getByTestId('nav-settings-update')).toHaveText('有新版', { timeout: 25_000 });
    await page.locator('#sidebar').getByRole('link', { name: '统计总览', exact: true }).click();
    await clickUpdateBadge();
    await expect(page).toHaveURL(/#settings$/);
    await expect(page.getByRole('tab', { name: '软件更新', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: '下载并验签', exact: true }).click();
    await expect(page.getByTestId('nav-settings-update')).toHaveText('新版就绪', { timeout: 30_000 });
    const card = page.getByTestId('update-release');
    await expect(card).toContainText('v0.2.0');
    await expect(card).toContainText(new Intl.NumberFormat('en-US').format(badAsset.size));
    await expect(card.locator('.st-up-hash')).toHaveAttribute('title', badAsset.sha256);
    await expect(card.getByText('Ed25519 签名已核验', { exact: true })).toBeVisible();
    await expect(card.getByText('替身自检通过', { exact: true })).toBeVisible();

    await app.api('PUT', '/settings/ai', { base_url: ai.mockURL, model: 'deepseek-v4-pro', max_tokens: 8192 });
    let releaseDay!: () => void;
    let allStarted!: () => void;
    const pending = new Promise<void>((resolve) => { releaseDay = resolve; });
    const started = new Promise<void>((resolve) => { allStarted = resolve; });
    const sections = new Set<string>();
    ai.sseDayGates.set('2026-07-10', {
      markStarted(section: string) { sections.add(section); if (sections.size === 3) allStarted(); },
      waitRelease: () => pending, release: () => releaseDay(),
    });
    await ui.open('journal', '?jview=day&date=2026-07-10&wb=wb_default_live');
    await page.getByRole('button', { name: 'AI 诊断本日', exact: true }).click();
    await started;
    await clickUpdateBadge();
    const blocked = page.waitForResponse((response) => response.url().endsWith('/settings/update/apply'));
    await page.getByRole('button', { name: '立即重启并完成更新', exact: true }).click();
    expect((await blocked).status()).toBe(409);
    await expect(page.getByText('暂时不能重启更新', { exact: true })).toBeVisible();
    expect((await app.api('GET', '/health')).instance_id).toBe(initial.instance_id);
    releaseDay();
    await expect(page.getByTestId('nav-journal-ai-running')).toHaveCount(0);
    ai.sseDayGates.clear();

    const applying = page.waitForResponse((response) => response.url().endsWith('/settings/update/apply'));
    await page.getByRole('button', { name: '立即重启并完成更新', exact: true }).click();
    expect((await applying).status()).toBe(202);
    await expect(page.getByText('新版本未通过启动检查，已自动回退', { exact: true })).toBeVisible({ timeout: 35_000 });
    await expect(page.getByTestId('update-current-version')).toHaveText('v0.1.0');
    const rolled = await app.api('GET', '/settings/update');
    expect(rolled.last_outcome.kind).toBe('ROLLED_BACK');
    expect(rolled.last_outcome.message).toBeTruthy();
    await expect(page.locator('.st-up-outcome')).toContainText(rolled.last_outcome.message);
    expect(rolled.instance_id).not.toBe(initial.instance_id);
    expect(await app.api('GET', `/intraday/trades/${rich.trade.id}`)).toEqual(tradeBefore);
    await page.getByRole('button', { name: '知道了', exact: true }).click();
    await expect(page.getByText('新版本未通过启动检查，已自动回退', { exact: true })).toHaveCount(0);
    expect((await app.api('GET', '/settings/update')).last_outcome.kind).toBe('NONE');

    const goodAsset = await release.publish('good');
    await page.getByRole('button', { name: '立即检查更新', exact: true }).click();
    await expect(page.getByRole('button', { name: '下载并验签', exact: true })).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: '下载并验签', exact: true }).click();
    await expect(page.getByTestId('nav-settings-update')).toHaveText('新版就绪', { timeout: 30_000 });
    await expect(card.locator('.st-up-hash')).toHaveAttribute('title', goodAsset.sha256);
    const navigated = page.waitForEvent('load');
    await page.getByRole('button', { name: '立即重启并完成更新', exact: true }).click();
    await navigated;
    // The real reload resets the tab; re-enter through the public settings tab control.
    await page.getByRole('tab', { name: '软件更新', exact: true }).click();
    await expect(page.getByTestId('update-current-version')).toHaveText('v0.2.0', { timeout: 35_000 });
    await expect(page.getByText('更新成功', { exact: true })).toBeVisible();
    const upgraded = await app.api('GET', '/health');
    expect(upgraded.version).toBe('v0.2.0');
    expect(upgraded.instance_id).not.toBe(rolled.instance_id);
    expect((await app.api('GET', '/settings/update')).last_outcome.kind).toBe('SUCCEEDED');
    expect(await app.api('GET', `/intraday/trades/${rich.trade.id}`)).toEqual(tradeBefore);
    expect(ui.errors).toEqual([]);
    expect(ai.upstreamErrors).toEqual([]);
  } finally {
    for (const gate of ai.sseDayGates.values()) gate.release();
    await page.goto('about:blank');
    await app.close(); await ai.close(); await release.close();
  }
});
