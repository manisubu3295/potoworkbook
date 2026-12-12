import { expect, Page, test } from '@playwright/test';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { toLocalIso } from '@pow/core';

/**
 * The main job, end to end, as office staff do it on a phone or a desktop:
 * sign in -> year -> new site and its addresses -> upload a bill under Purchase Orders -> check it ->
 * quotation step -> create the PO -> send for approval -> approve (number given) -> workbook rows ->
 * purchase-file PDF -> workbook report. Uses the synthetic timber bill from /fixtures (no client data).
 */
const BILL = path.resolve(__dirname, '../../../fixtures/files/timber_bill.pdf');
const EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.org';
const PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!2026';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.fill('#email', EMAIL);
  await page.fill('#password', PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  const skip = page.getByRole('button', { name: 'Skip' });
  if (await skip.isVisible({ timeout: 2500 }).catch(() => false)) await skip.click();
}

test('scan to approved PO, workbook and purchase file', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const started = Date.now();
  await signIn(page);

  // 1. year
  await page.waitForSelector('text=/Choose the (site|financial year)/');
  const change = page.getByRole('button', { name: /Change year/ });
  if (await change.isVisible().catch(() => false)) await change.click();
  await page.getByRole('button', { name: /2026–2027/ }).click();
  await expect(page.getByText('Choose the site')).toBeVisible();

  // 2. a new site in Tiruvannamalai, and its first-time addresses
  const siteName = `E2E ${info.project.name} ${Date.now() % 1_000_000}`;
  await page.getByRole('button', { name: 'Add site' }).first().click();
  await page.getByLabel('Site name').fill(siteName);
  await page.getByRole('button', { name: 'District', exact: true }).click();
  await page.getByPlaceholder('Type to search').fill('Tiruvannamalai');
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Add site' }).click();
  await page.getByRole('link', { name: new RegExp(siteName) }).click();
  await expect(page.getByText(`Set up ${siteName}`)).toBeVisible();
  await page.getByLabel('Billing name').fill('Amrita Vidyalayam, Arani');
  await page.getByLabel('Billing address').fill('Amrita Vidyalayam\nArani Road, Arani\nTiruvannamalai 632301');
  await page.getByLabel('Site address').fill('New block, Amrita Vidyalayam campus, Arani 632301');
  await page.getByRole('button', { name: 'Save and open the site' }).click();
  const today = toLocalIso(new Date());
  const [year, month] = today.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  await expect(page.getByLabel('Bills from date')).toHaveValue(`${today.slice(0, 7)}-01`);
  await expect(page.getByLabel('Bills to date')).toHaveValue(`${today.slice(0, 7)}-${String(lastDay).padStart(2, '0')}`);
  await page.getByRole('button', { name: 'Clear dates' }).click();
  await expect(page.getByLabel('Bills from date')).toHaveValue('');
  await expect(page.getByLabel('Bills to date')).toHaveValue('');

  // 3. upload the bill; it is read in the background (PO or WO is chosen on the bill)
  await page.getByRole('link', { name: /Upload bill/ }).click();
  await page.setInputFiles('input[type=file]:not([capture])', BILL);
  await page.getByRole('button', { name: /Upload and read/ }).click();
  // the same synthetic bill is uploaded on every run: the app spots it and asks first
  const again = page.getByRole('button', { name: 'Upload again anyway' });
  if (await again.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)) await again.click();
  await page.waitForURL(/\/bills\/[^/]+$/, { timeout: 4 * 60_000 });
  await expect(page.getByText(/Grand total/).first()).toBeVisible();

  // 4. check and save (the same synthetic bill is uploaded on every run: confirm it is a different bill)
  const acceptPrinted = page.getByRole('button', { name: /\(on the bill\)/ });
  if (await acceptPrinted.isVisible({ timeout: 1000 }).catch(() => false)) await acceptPrinted.click();
  await page.getByRole('button', { name: /save bill/i }).click();
  await page.waitForSelector('text=/Bill checked|Already uploaded/');
  const different = page.getByRole('dialog').getByRole('button', { name: /Keep both/i });
  if (await different.isVisible().catch(() => false)) await different.click();
  await page.getByRole('link', { name: 'Next: quotation' }).click();

  // 5. internal estimate from the bill's items, then the PO
  await expect(page.getByRole('heading', { name: 'Quotation' })).toBeVisible();
  await expect(page.getByLabel('Percentage added to the bill rate')).toHaveCount(0);
  await page.getByRole('radio', { name: /Purchase Order/ }).click();
  await expect(page.getByRole('radio', { name: /Purchase Order/ })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: 'Create purchase order' })).toBeDisabled();
  await page.getByRole('button', { name: 'Make quotation' }).click();
  await page.waitForURL(/\/estimates\/[^/]+$/);
  await expect(page.getByRole('heading', { name: /\/\d{8}\/QT\d+/ })).toBeVisible();
  await page.getByRole('link', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Shop', exact: true })).toBeVisible();
  await expect(page.getByText('Ready for the purchase order')).toBeVisible();
  await page.getByRole('button', { name: 'Create purchase order' }).click();
  await page.waitForURL(/\/orders\/[^/]+$/);
  const orderId = page.url().split('/').pop()!;

  // 6. the order date is locked; the reference date is never filled in by itself
  await expect(page.getByText('Send for approval')).toBeVisible();
  await page.getByLabel('Reference line').fill('With reference to your quotation');
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });

  // 7. send for approval, approve: the district number is given now
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
  const heading = page.locator('h1').filter({ hasText: /AV\/[A-Z]{2}\/\d+\/\d\d-\d\d/ });
  await expect(heading).toBeVisible();
  const number = (await heading.innerText()).trim();
  info.annotations.push({ type: 'order', description: number });
  info.annotations.push({ type: 'minutes from sign-in to approved PO', description: ((Date.now() - started) / 60000).toFixed(1) });

  // 8. workbook rows were made at approval
  await page.reload();
  const wbOpen = page.getByRole('link', { name: 'Open' }).last();
  await expect(page.getByText(/\d+ rows?/).first()).toBeVisible();
  await wbOpen.click();
  await page.waitForURL(/\/workbook\?orderId=/);
  await expect(page.getByText(number).filter({ visible: true }).first()).toBeVisible();

  // 9. purchase file: one PDF with cover, estimate, quotations page, PO, bill and workbook entries
  const pf = await page.request.get(`/api/orders/${orderId}/purchase-file.pdf`);
  expect(pf.status()).toBe(200);
  const buf = await pf.body();
  expect(buf.subarray(0, 4).toString()).toBe('%PDF');
  expect((await PDFDocument.load(buf)).getPageCount()).toBeGreaterThanOrEqual(6);
  // and one Excel with the bill, estimate, order and workbook
  const fx = await page.request.get(`/api/orders/${orderId}/purchase-file.xlsx`);
  expect((await fx.body()).subarray(0, 2).toString()).toBe('PK');

  // 10. workbook report PDF and Excel for this order
  const rep = await page.request.get(`/api/workbook/report.pdf?orderId=${orderId}`);
  expect((await rep.body()).subarray(0, 4).toString()).toBe('%PDF');
  const xl = await page.request.get(`/api/workbook/export.xlsx?orderId=${orderId}`);
  expect((await xl.body()).subarray(0, 2).toString()).toBe('PK');

  expect(errors, `page errors: ${errors.join(' | ')}`).toHaveLength(0);
});

test('office screens load without errors; exports need a session', async ({ page, playwright, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  for (const p of ['/workbook', '/reports?r=po-register', '/reports?r=gst-summary', '/search?q=timber', '/audit', '/approvals', '/orders']) {
    await page.goto(p);
    await expect(page.locator('h1').first()).toBeVisible();
  }
  expect((await page.request.get('/api/reports/po-register?format=pdf')).status()).toBe(200);
  // without the session cookie nothing is served
  const anon = await playwright.request.newContext({ baseURL });
  expect((await anon.get('/api/reports/po-register')).status()).toBe(401);
  expect((await anon.get('/api/workbook')).status()).toBe(401);
  await anon.dispose();
  expect(errors).toHaveLength(0);
});
