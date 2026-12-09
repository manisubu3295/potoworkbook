// Phase 1 smoke run in a real browser: login, scan a bill, review screen on phone and desktop, settings page.
// Usage: node scripts/smoke-phase1.mjs <bill file> <screenshot dir>
import { chromium } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const file = process.argv[2];
const out = process.argv[3] ?? '.';
fs.mkdirSync(out, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false });

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const errors = [];
async function run(viewport, label, doUpload) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${label} console: ${m.text()}`));
  await page.goto(`${BASE}/login`);
  await page.fill('#email', process.env.SEED_ADMIN_EMAIL ?? 'admin@example.org');
  await page.fill('#password', process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!2026');
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  // first login shows a short tour: screenshot it, then skip
  const skip = page.getByRole('button', { name: 'Skip' });
  if (await skip.isVisible({ timeout: 3000 }).catch(() => false)) {
    await shot(page, `${label}-tour`);
    await skip.click();
  }
  let billUrl = null;
  if (doUpload) {
    await page.goto(`${BASE}/scan`);
    await page.waitForSelector('text=Choose files');
    const skip2 = page.getByRole('button', { name: 'Skip' });
    if (await skip2.isVisible({ timeout: 4000 }).catch(() => false)) {
      await page.waitForTimeout(400);
      await shot(page, `${label}-tour`);
      await skip2.click();
      await page.waitForTimeout(400);
    }
    await shot(page, `${label}-scan-empty`);
    await page.setInputFiles('input[type=file]:not([capture])', file);
    // district / site: pick Kanyakumari and the first site, if not already remembered
    const btn = page.getByRole('button', { name: /Upload and read/ });
    if (await btn.isDisabled()) {
      // pick Kanyakumari, then the first site (or add one), as a user would
      await page.getByRole('button', { name: 'District', exact: true }).click();
      await page.getByPlaceholder('Type to search').fill('Kanyakumari');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Site', exact: true }).click();
      const opts = page.getByRole('option');
      await page.waitForTimeout(800);
      if ((await opts.count()) > 0) await opts.first().click();
      else {
        await page.getByPlaceholder('Type to search').fill('Smoke Test School');
        await page.keyboard.press('Enter');
      }
      await page.waitForTimeout(1200);
    }
    if (await btn.isDisabled()) {
      await shot(page, `${label}-scan-needs-site`);
      throw new Error('Upload button disabled: district/site not preselected (pick them once by hand)');
    }
    await shot(page, `${label}-scan-ready`);
    await btn.click();
    await page.waitForURL(/\/bills\/[^/]+$/, { timeout: 180000 }).catch(async () => {
      await shot(page, `${label}-reading`);
    });
    billUrl = page.url();
  }
  return { ctx, page, billUrl };
}

const desk = await run({ width: 1366, height: 900 }, 'desktop', true);
const billUrl = desk.billUrl;
console.log('bill url', billUrl);
if (billUrl && /\/bills\//.test(billUrl)) {
  await desk.page.waitForSelector('text=Bill details', { timeout: 30000 });
  await desk.page.waitForTimeout(2500);
  await shot(desk.page, 'desktop-review');
  // open the first line and focus qty -> highlight on the image
  await desk.page.locator('ul li button[aria-expanded]').first().click();
  await desk.page.waitForTimeout(800);
  await shot(desk.page, 'desktop-review-line-open');
  const mob = await run({ width: 390, height: 844 }, 'phone', false);
  await mob.page.goto(billUrl);
  await mob.page.waitForSelector('text=Bill details', { timeout: 30000 });
  await mob.page.waitForTimeout(2500);
  await shot(mob.page, 'phone-review-top');
  await mob.page.mouse.wheel(0, 900);
  await mob.page.waitForTimeout(500);
  await shot(mob.page, 'phone-review-lines');
  await mob.page.goto(`${BASE}/bills`);
  await mob.page.waitForTimeout(2000);
  await shot(mob.page, 'phone-bills');
  await mob.page.goto(`${BASE}/scan`);
  await mob.page.waitForTimeout(1500);
  await shot(mob.page, 'phone-scan');
}
await desk.page.goto(`${BASE}/settings/extraction`);
await desk.page.waitForSelector('text=Services', { timeout: 20000 });
await desk.page.waitForTimeout(1500);
await desk.page.screenshot({ path: path.join(out, 'desktop-settings-extraction.png'), fullPage: true });
console.log('errors', JSON.stringify(errors, null, 1));
await browser.close();
