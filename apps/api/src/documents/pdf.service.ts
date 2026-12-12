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

  /** A new page context; if the browser has hung or crashed (e.g. after the PC ran low on memory), start a fresh one once. */
  private async context() {
    try {
      return await (await this.getBrowser()).newContext();
    } catch (e: any) {
      this.log.warn(`Chromium did not respond (${e?.message ?? e}); starting it again`);
      const old = this.browser;
      this.browser = null;
      old?.then((b) => b.close()).catch(() => undefined);
      return (await this.getBrowser()).newContext();
    }
  }

  async render(html: string, opts: { footerLeft?: string; paper?: string; band?: string; landscape?: boolean } = {}): Promise<Buffer> {
    const ctx = await this.context();
    try {
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      // the fonts are embedded as data URLs; make sure every face (regular, bold, Tamil) is decoded before
      // printing, or text in a face that is still loading comes out blank
      await page.evaluate(async () => {
        const fonts = (document as any).fonts;
        await Promise.all([...fonts].map((f: any) => f.load().catch(() => undefined)));
        await fonts.ready;
        const imgs: HTMLImageElement[] = [...document.querySelectorAll('img')] as any;
        document.querySelectorAll('.part').forEach((p) => p.shadowRoot?.querySelectorAll('img').forEach((i) => imgs.push(i as HTMLImageElement)));
        await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => ((i.onload = r), (i.onerror = r))))));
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

  /**
   * Several complete HTML documents printed back to back in one A4 flow. Each document keeps its own styles
   * (it lives in its own shadow root); fonts are shared, page rules and full-page frames are dropped.
   */
  async renderFlow(htmls: string[], opts: { footerLeft?: string; band?: string } = {}): Promise<Buffer> {
    const faces = new Set<string>();
    const parts = htmls.map((h) => {
      let css = [...h.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
      css = css.replace(/@font-face\s*\{[^}]*\}/g, (m) => (faces.add(m), '')).replace(/@page\s*\{[^}]*\}/g, '');
      css = css.replace(/(^|[{}\s,;])(html|body)(?=[\s{,.:#[>~+])/g, '$1:host');
      const body = h.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? h.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
      return `<style>${css}
:host { display: block; position: relative; }
.frame { min-height: 0 !important; }
.wm { position: absolute !important; top: 90px !important; }
.pg { page-break-after: auto !important; }
</style>${body}`;
    });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${[...faces].join('\n')}
@page { size: A4; margin: 16mm 12mm 16mm 12mm; }
body { margin: 0; }
table.grid { width: 100%; }
.part { break-inside: avoid; page-break-inside: avoid; }
.part + .part { break-before: page; page-break-before: always; }
</style></head><body>${parts.map((_, i) => `<div class="part" id="p${i}"></div>`).join('')}
<script>(${JSON.stringify(parts).replace(/</g, '\\u003c')}).forEach(function (h, i) { document.getElementById('p' + i).attachShadow({ mode: 'open' }).innerHTML = h; });</script>
</body></html>`;
    return this.render(html, opts);
  }

  async onModuleDestroy() {
    if (this.browser) await (await this.browser.catch(() => null))?.close().catch(() => undefined);
  }
}
