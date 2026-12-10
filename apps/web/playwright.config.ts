import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running stack (web, API, worker, extractor, database):
 *   docker compose up -d postgres redis extractor && npm run dev:api && npm run dev:worker && npm run dev:web
 *   npm run test:e2e
 * WEB_URL points elsewhere (for example a staging server). They create their own sites, so they can run
 * against any database that has the seed admin; do not point them at production.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 6 * 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.WEB_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
