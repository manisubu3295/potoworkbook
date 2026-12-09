// Phase 2 smoke run in a real browser, following the client's flow:
// year -> site -> first-time addresses -> Purchase Orders -> upload bill -> check -> quotation step -> PO -> approve.
// Usage: node scripts/smoke-phase2.mjs <bill file> <screenshot dir> [phone|desktop]
import { chromium } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const file = process.argv[2];
const out = process.argv[3] ?? '.';
const phone = process.argv[4] === 'phone';
fs.mkdirSync(out, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(out, `${phone ? 'phone' : 'desk'}-${name}.png`), fullPage: false });
const step = (s) => console.log(`- ${s}`);

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
const skipTour = async () => {
  const skip = page.getByRole('button', { name: 'Skip' });
  if (await skip.isVisible({ timeout: 2500 }).catch(() => false)) await skip.click();
};

try {
  await page.goto(`${BASE}/login`);
  await page.fill('#email', process.env.SEED_ADMIN_EMAIL ?? 'admin@example.org');
  await page.fill('#password', process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!2026');
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
  await skipTour();

  // 1. year: if a year is remembered, change it so the picker is exercised
  await page.waitForSelector('text=/Choose the (site|financial year)/', { timeout: 20000 });
  const change = page.getByRole('button', { name: /Change year/ });
  if (await change.isVisible().catch(() => false)) await change.click();
  await page.waitForSelector('text=Choose the financial year');
  await shot(page, '1-year');
  await page.getByRole('button', { name: /2026–2027/ }).click();
  await page.waitForSelector('text=Choose the site');
  step('year chosen');

  // 2. site: add a new one in Tiruvannamalai so the first-time setup shows
  const siteName = `Arani Smoke ${Date.now() % 100000}`;
  await page.getByRole('button', { name: 'Add site' }).first().click();
  await page.getByLabel('Site name').fill(siteName);
  await page.getByRole('button', { name: 'District', exact: true }).click();
  await page.getByPlaceholder('Type to search').fill('Tiruvannamalai');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Add site' }).click();
  await page.getByRole('link', { name: new RegExp(siteName) }).waitFor();
  await shot(page, '2-sites');
  await page.getByRole('link', { name: new RegExp(siteName) }).click();
  step('site added and opened');

  // 3. first-time addresses
  await page.waitForSelector(`text=Set up ${siteName}`);
  await page.getByLabel('Billing name').fill('Amrita Vidyalayam, Arani');
  await page.getByLabel('Billing address').fill('Amrita Vidyalayam\nArani Road, Arani\nTiruvannamalai 632301');
  await page.getByLabel('Site address').fill('New block, Amrita Vidyalayam campus, Arani 632301');
  await page.getByLabel('Address for bills').fill('Accounts office, Amrita Vidyalayam, Coimbatore 641112');
  await shot(page, '3-setup');
  await page.getByRole('button', { name: 'Save and open the site' }).click();
  await page.waitForSelector('text=Upload bill for a Purchase Order');
  await shot(page, '4-site');
  step('site set up');

  // 4. upload the bill under Purchase Orders
  await page.getByRole('link', { name: /Upload bill for a Purchase Order/ }).click();
  await page.waitForSelector('text=Upload bill for a Purchase Order');
  await page.setInputFiles('input[type=file]:not([capture])', file);
  await shot(page, '5-upload');
  await page.getByRole('button', { name: /Upload and read/ }).click();
  await page.waitForURL(/\/bills\/[^/]+$/, { timeout: 240000 });
  await page.waitForSelector('text=/Grand total/', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await shot(page, '6-check');
  step(`bill read: ${page.url()}`);

  // 5. save the checked bill (accept the printed total if the banner asks)
  const acceptPrinted = page.getByRole('button', { name: /Use printed|Accept printed/ });
  if (await acceptPrinted.isVisible({ timeout: 1000 }).catch(() => false)) await acceptPrinted.click();
  await page.getByRole('button', { name: /save bill/i }).click();
  // a possible-duplicate warning may come back from the server first
  await page.waitForSelector('text=/Bill checked|Possible duplicate bill/', { timeout: 20000 });
  const confirm = page.getByRole('dialog').getByRole('button', { name: /different bill/i });
  if (await confirm.isVisible().catch(() => false)) {
    await shot(page, '6b-duplicate');
    await confirm.click();
  }
  await page.getByRole('link', { name: 'Next: quotations' }).click();
  await page.waitForSelector('text=Quotations received from vendors');
  await shot(page, '7-quotation-step');
  step('quotation step');

  // 6. no quotation, with a reason
  await page.getByLabel('Reason').fill('Emergency purchase at site; only one timber depot nearby');
  await page.getByRole('button', { name: 'Save reason' }).click();
  await page.waitForSelector('text=Quotation step done');
  await page.getByRole('button', { name: 'Create Purchase Order' }).click();
  await page.waitForURL(/\/orders\/[^/]+$/, { timeout: 20000 });
  await page.waitForSelector('text=Send for approval');
  await page.waitForTimeout(800);
  await shot(page, '8-order');
  step(`order draft: ${page.url()}`);

  // 7. edit the reference line, wait for auto-save, preview
  await page.getByLabel('Reference line').fill('With reference to your quotation');
  await page.waitForSelector('text=All changes saved', { timeout: 15000 });
  await page.getByRole('tab', { name: 'Preview' }).click();
  await page.waitForTimeout(2000);
  await shot(page, '9-preview');

  // 8. send for approval and approve
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and number' }).click();
  await page.waitForSelector('text=/AVTM\\/\\d\\d-\\d\\d\\/\\d{4}/', { timeout: 20000 });
  await page.waitForTimeout(1500);
  await shot(page, '10-approved');
  step(`approved: ${await page.locator('h1').innerText()}`);

  // 9. back to the site: the purchase shows as Approved
  await page.getByRole('link', { name: siteName }).click();
  await page.waitForSelector('text=Approved');
  await shot(page, '11-site-after');
  step('site list updated');
} catch (e) {
  console.log(`FAILED: ${e.message.split('\n')[0]}`);
  await shot(page, 'failed');
} finally {
  if (errors.length) console.log(`page errors:\n  ${[...new Set(errors)].slice(0, 10).join('\n  ')}`);
  await browser.close();
}
