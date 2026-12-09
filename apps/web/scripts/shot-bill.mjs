// Screenshot one bill's review screen (desktop + phone). Usage: node scripts/shot-bill.mjs <bill no text> <out dir>
import { chromium } from '@playwright/test';
import path from 'node:path';
const [, , billNo, out] = process.argv;
const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const b = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const errors = [];
for (const [label, viewport] of [['desktop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
  const p = await (await b.newContext({ viewport })).newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${BASE}/login`);
  await p.fill('#email', 'admin@example.org');
  await p.fill('#password', 'ChangeMe!2026');
  await p.keyboard.press('Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(`${BASE}/bills`);
  await p.getByText(`Bill ${billNo}`).first().click();
  await p.waitForSelector('text=Bill details');
  await p.waitForTimeout(2500);
  await p.screenshot({ path: path.join(out, `${label}-${billNo}.png`) });
  if (label === 'phone') {
    await p.getByText('Items').first().scrollIntoViewIfNeeded();
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(out, `${label}-${billNo}-items.png`) });
  }
}
console.log('errors', errors);
await b.close();
