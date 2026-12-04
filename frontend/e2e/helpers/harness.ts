import { test as baseTest, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { createMockAI } from './mock-ai';
import { browserHelpers } from './browser';
export { tinyPNG } from './png';
export { expect };
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** PORTFOLIO_E2E_BINARY lets a run target a scratch build instead of the live bin/portfolio. */
export async function startPortfolio(
  binary = process.env.PORTFOLIO_E2E_BINARY || join(root, 'bin', process.platform === 'win32' ? 'portfolio.exe' : 'portfolio'),
  extraEnv?: NodeJS.ProcessEnv,
) {
  const state = await mkdtemp(join(tmpdir(), 'portfolio-e2e-'));
  const child = spawn(binary, ['--addr', '127.0.0.1:0', '--state-dir', state], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
  const lines = createInterface({ input: child.stderr });
  let log = '';
  child.stderr.on('data', (data) => { log += data.toString(); });
  const exited = new Promise<void>((resolveExit) => child.once('close', () => resolveExit()));
  async function close() {
    // Overlay builds record the PID of each replacement engine, so cleanup also reaches
    // a detached watchdog successor after the initial process has exited.
    try {
      const pid = Number(await readFile(join(state, 'test-pid'), 'utf8'));
      if (Number.isInteger(pid) && pid > 1) process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 5_000);
    try { await exited; } finally { clearTimeout(forceKill); }
    lines.close();
    await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  try {
    const base = await new Promise<string>((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error(`Portfolio never announced readiness:\n${log}`)), 15_000);
      const fail = (error: Error) => { clearTimeout(timer); reject(error); };
      child.once('error', fail);
      child.once('exit', (code) => fail(new Error(`Portfolio startup exit ${code}:\n${log}`)));
      lines.on('line', (line) => {
        const url = line.match(/url=(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if (url) { clearTimeout(timer); resolveReady(url); }
      });
    });
    const api = async (method: string, path: string, body?: unknown): Promise<any> => {
      const response = await fetch(`${base}/api/v1${path}`, {
        method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      });
      const data = await response.json();
      assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
      return data;
    };
    return { base, state, api, close, log: () => log };
  } catch (error) { await close(); throw error; }
}
export type Portfolio = Awaited<ReturnType<typeof startPortfolio>>;
export const test = baseTest.extend<{ app: Portfolio; ai: Awaited<ReturnType<typeof createMockAI>>; ui: ReturnType<typeof browserHelpers> }>({
  app: async ({}, use) => {
    const app = await startPortfolio();
    try { await use(app); } finally { await app.close(); }
  },
  ai: async ({}, use) => {
    const ai = await createMockAI();
    try { await use(ai); } finally { await ai.close(); expect(ai.upstreamErrors).toEqual([]); }
  },
  ui: async ({ page, app }, use) => {
    const ui = browserHelpers(page, app.base);
    try { await use(ui); } finally {
      // Let released HTTP gates finish before Playwright closes the context.
      await page.unrouteAll({ behavior: 'wait' });
      expect(ui.errors).toEqual([]);
    }
  },
});

/** Baseline shared by the migrated domains, recreated in every isolated process. */
export async function seedBaseline(app: Portfolio) {
  const { api } = app;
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
  return { book, dayA, dayB, historical, account, stock };
}
