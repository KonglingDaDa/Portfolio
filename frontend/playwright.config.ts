import { defineConfig, chromium } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Prefer the browser installed by this Playwright release. Offline developer machines
// may already have a compatible Chromium cached by another Playwright release.
function executablePath(): string | undefined {
  if (process.env.CHROMIUM_EXECUTABLE) return process.env.CHROMIUM_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return undefined;
  const cache = join(homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const version of readdirSync(cache).filter((v) => v.startsWith('chromium-')).sort().reverse()) {
    for (const dir of ['chrome-linux64', 'chrome-linux']) {
      const binary = join(cache, version, dir, 'chrome');
      if (existsSync(binary)) return binary;
    }
  }
  return undefined;
}

const browserPath = executablePath();
export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  timeout: 180_000,
  expect: { timeout: 8_000 },
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || (process.env.CI ? 'test-results' : join(tmpdir(), 'portfolio-playwright-results')),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'on-first-retry', viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce',
    launchOptions: browserPath ? { executablePath: browserPath } : {},
  },
});
