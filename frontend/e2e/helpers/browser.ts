import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import type { Page, Locator, Request } from '@playwright/test';
export function browserHelpers(page: Page, base: string) {
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const open = async (hash: string, query = '') => {
    await page.goto(`${base}/${query}#${hash}`, { waitUntil: 'domcontentloaded' });
    await page.locator('#page-title').waitFor();
  };
  const waitValue = async (locator: Locator, expected: string) => {
    await expect(locator).toBeVisible();
    await expect(locator).toHaveValue(expected);
  };
  const waitText = async (locator: Locator, expected: string) => {
    await expect(locator).toBeVisible();
    await expect(locator).toContainText(expected);
  };
  const eye = page.getByRole('button', { name: '隐私模式', exact: true });
  const waitZen = (enabled: boolean) => page.locator(`button[aria-label="隐私模式"][aria-pressed="${enabled}"]:enabled`).waitFor({ state: 'attached' });
  const setZen = async (enabled: boolean) => {
    await page.locator('button[aria-label="隐私模式"]:enabled').waitFor({ state: 'attached' });
    if (await eye.getAttribute('aria-pressed') !== String(enabled)) await eye.click();
    await waitZen(enabled);
  };
  const privacyCards = page.getByText('已隐藏历史金额编辑项', { exact: false });
  const closeModal = () => page.keyboard.press('Escape');
  const apiPath = (resource: string, method: string) => (request: Request) => new URL(request.url()).pathname === `/api/v1${resource}` && request.method() === method;
  const submit = async (button: Locator, resource: string, method: string) => {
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
  const noAmountsInDOM = async (amounts: readonly (string | number)[]) => {
    const strings = await page.evaluate(() => [document.body.textContent,
      ...Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select'), (el) => el.value),
      ...Array.from(document.querySelectorAll('[value],[title],[aria-label],[placeholder],[aria-description]'), (el) =>
        ['value', 'title', 'aria-label', 'placeholder', 'aria-description'].map((key) => el.getAttribute(key))).flat(),
    ].filter(Boolean).join('\n').replaceAll(',', ''));
    for (const amount of amounts) {
      const number = String(amount).replace(/^-/, '');
      for (const variant of new Set([number, Number(number).toFixed(2)])) assert.ok(!strings.includes(variant), `Unmasked DOM value: ${variant}`);
    }
  };


return { errors, open, waitValue, waitText, eye, waitZen, setZen, privacyCards, closeModal, apiPath, submit, noAmountsInDOM };
}
