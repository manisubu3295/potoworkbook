import { Injectable } from '@nestjs/common';
import { config } from '../common/config';
import { AnalyzeResult } from './rules';

/** HTTP client for the Python extractor service (text layer, OCR, DOCX, page rendering). */
@Injectable()
export class ExtractorClient {
  private async post(path: string, file: Buffer, name: string, mime: string, fields: Record<string, string>, timeoutMs = 300_000) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file)], { type: mime }), name);
    form.append('mime', mime);
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(`${config.extractorUrl}${path}`, {
        method: 'POST',
        body: form,
        headers: { 'x-extractor-token': config.extractorToken },
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error(`Extractor ${path} failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
      return r;
    } finally {
      clearTimeout(t);
    }
  }

  async analyze(file: Buffer, name: string, mime: string, opts: { forceOcr?: boolean; ocrEngine?: string; pages?: number[] } = {}): Promise<AnalyzeResult> {
    const r = await this.post('/analyze', file, name, mime, { force_ocr: String(!!opts.forceOcr), ocr_engine: opts.ocrEngine ?? '', pages: (opts.pages ?? []).join(',') });
    return (await r.json()) as AnalyzeResult;
  }

  private visionCache: { at: number; ok: boolean } | null = null;
  /** Is Google Vision configured on the extractor? (cached for a minute) */
  async visionAvailable(): Promise<boolean> {
    if (this.visionCache && Date.now() - this.visionCache.at < 60_000) return this.visionCache.ok;
    let ok = false;
    try {
      const r = await fetch(`${config.extractorUrl}/health`, { signal: AbortSignal.timeout(4000) });
      ok = !!((await r.json()) as any).googleVision;
    } catch {
      ok = false;
    }
    this.visionCache = { at: Date.now(), ok };
    return ok;
  }

  async render(file: Buffer, name: string, mime: string, page: number, dpi = 150): Promise<Buffer> {
    const r = await this.post('/render', file, name, mime, { page: String(page), dpi: String(dpi) }, 60_000);
    return Buffer.from(await r.arrayBuffer());
  }
}
