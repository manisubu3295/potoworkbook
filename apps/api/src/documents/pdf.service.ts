import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { Browser } from 'playwright-core';

/**
 * HTML -> PDF with headless Chromium (A4, page numbers in the footer).
 * CHROMIUM_PATH points at the browser binary (the Docker image installs it); otherwise Playwright's own install is used.
 */
@Injectable()
export class PdfService implements OnModuleDestroy {
  private log = new Logger('PdfService');
  private browser: Promise<Browser> | null = null;

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const { chromium } = await import('playwright-core');
      this.browser = chromium
        .launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--font-render-hinting=none'] })
        .catch((e) => {
          this.browser = null;
          this.log.error(`Chromium could not start: ${e.message}`);
          throw e;
        });
    }
    const b = await this.browser;
    if (!b.isConnected()) {
      this.browser = null;
      return this.getBrowser();
    }
    return b;
  }

  async render(html: string, opts: { footerLeft?: string; paper?: string; band?: string; landscape?: boolean } = {}): Promise<Buffer> {
    const browser = await this.getBrowser();
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      // the fonts are embedded as data URLs; make sure every face (regular, bold, Tamil) is decoded before
      // printing, or text in a face that is still loading comes out blank
      await page.evaluate(async () => {
        const fonts = (document as any).fonts;
        await Promise.all([...fonts].map((f: any) => f.load().catch(() => undefined)));
        await fonts.ready;
      });
      const esc = (s: string) => s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);
      const pdf = await page.pdf({
        format: (opts.paper as any) ?? 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        landscape: !!opts.landscape,
        // purchase-file sections carry a band (PO number, district, site, vendor) at the top of every page
        headerTemplate: opts.band
          ? `<div style="width:100%;margin:0 12mm;padding:3px 6px;font-size:7.5pt;color:#fff;background:#1e3a6e;font-family:'Noto Sans','Noto Sans Tamil',sans-serif;-webkit-print-color-adjust:exact">${esc(opts.band)}</div>`
          : '<div></div>',
        footerTemplate: `<div style="font-size:7.5pt;color:#6b7a90;width:100%;padding:0 12mm;display:flex;justify-content:space-between;font-family:sans-serif"><span>${esc(opts.footerLeft ?? '')}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
      });
      return Buffer.from(pdf);
    } finally {
      await ctx.close();
    }
  }

  async onModuleDestroy() {
    if (this.browser) await (await this.browser.catch(() => null))?.close().catch(() => undefined);
  }
}
