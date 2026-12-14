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

  async analyze(file: Buffer, name: string, mime: string, opts: { forceOcr?: boolean; pages?: number[] } = {}): Promise<AnalyzeResult> {
    const r = await this.post('/analyze', file, name, mime, { force_ocr: String(!!opts.forceOcr), pages: (opts.pages ?? []).join(',') });
    return (await r.json()) as AnalyzeResult;
  }

  /** clip: [x0, x1] as fractions of the page width, for one sheet of a two-up scan. */
  async render(file: Buffer, name: string, mime: string, page: number, dpi = 150, clip?: [number, number]): Promise<Buffer> {
    const r = await this.post('/render', file, name, mime, { page: String(page), dpi: String(dpi), ...(clip ? { clip: clip.join(',') } : {}) }, 60_000);
    return Buffer.from(await r.arrayBuffer());
  }
}
