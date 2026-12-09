import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { computeTotals, ExtractedBill, inferSupplyType, validateExtraction } from '@pow/core';
import { PrismaService } from '../common/prisma.service';
import { SettingsService, ExtractionSettings } from '../masters/settings.service';
import { NotificationsService } from '../notifications/notifications';
import { StorageService } from '../storage/storage.service';
import { aiAvailable, extractWithClaude } from './ai';
import { ExtractorClient } from './extractor.client';
import { applyHints, hintsForPrompt, vendorKeyOf, VendorHints } from './hints';
import { AnalyzeResult, parseDocument, RuleBill } from './rules';

type Candidate = { bill: ExtractedBill & { docKind?: string }; gate: ReturnType<typeof validateExtraction>; path: 'RULES' | 'OCR' | 'AI' | 'MANUAL' };

const score = (c: Candidate) => (c.gate.ok ? 1000 : 0) - c.gate.missing.length * 10 - c.gate.problems.length - c.gate.lineMismatches.length;

export function emptyBill(pages: number[]): ExtractedBill {
  return {
    header: { vendorName: null, vendorAddress: null, vendorGstin: null, billNo: null, billDate: null } as any,
    lines: [],
    charges: [],
    printed: {},
    confidence: {},
    pages,
    path: 'MANUAL',
  };
}

/**
 * Extraction pipeline (section 6).
 *  RULES_ONLY     text layer / OCR + rules; manual review if the gate fails
 *  RULES_THEN_AI  rules first; Claude vision for bills that fail the gate; manual if still failing
 *  AI_ONLY        rules only to split pages into bills; Claude reads every bill
 *  MANUAL         no reading; one blank bill per file for manual entry
 */
@Injectable()
export class PipelineService {
  private log = new Logger('Pipeline');

  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private settings: SettingsService,
    private extractor: ExtractorClient,
    private notifications: NotificationsService,
  ) {}

  async processFile(fileId: string) {
    const file = await this.prisma.sourceFile.findUniqueOrThrow({ where: { id: fileId } });
    if (file.status === 'DONE') return;
    await this.prisma.sourceFile.update({ where: { id: fileId }, data: { status: 'EXTRACTING', progress: 5, error: null } });
    const settings = await this.settings.extraction();
    const buf = await this.storage.get(file.storageKey);

    let created: string[] = [];
    try {
      if (settings.mode === 'MANUAL') {
        const pageCount = await this.pageCount(buf, file.originalName, file.mime);
        created = [await this.createBill(file, emptyBill(range(pageCount)), null, 'MANUAL', { mode: 'MANUAL' }, settings)];
      } else {
        const t0 = Date.now();
        const analysis = await this.extractor.analyze(buf, file.originalName, file.mime, { ocrEngine: settings.ocrEngine === 'GOOGLE_VISION' ? 'google' : 'tesseract' });
        await this.prisma.sourceFile.update({ where: { id: fileId }, data: { progress: 40, pageCount: analysis.pages.length } });
        const ruleBills = analysis.pages.some((p) => p.words.length) ? parseDocument(analysis) : [];
        const groups: RuleBill[] = ruleBills.length ? ruleBills : [{ ...emptyBill(range(analysis.pages.length)), docKind: 'BILL', source: 'ocr' } as RuleBill];
        let i = 0;
        for (const rb of groups) {
          const id = await this.extractOne(file, buf, rb, analysis, settings, Date.now() - t0);
          created.push(id);
          i++;
          await this.prisma.sourceFile.update({ where: { id: fileId }, data: { progress: 40 + Math.round((55 * i) / groups.length) } });
        }
      }
      await this.prisma.sourceFile.update({ where: { id: fileId }, data: { status: 'DONE', progress: 100 } });
      await this.notifications.notify(
        [file.uploadedById],
        'EXTRACTION_DONE',
        created.length > 1 ? `${created.length} bills read from ${file.originalName}` : `Bill read: ${file.originalName}`,
        'Open the bill to check it and create the order.',
        created.length === 1 ? `/bills/${created[0]}` : `/bills?file=${file.id}`,
      );
    } catch (e: any) {
      this.log.error(`File ${fileId} failed: ${e.message}`);
      // Never lose the upload: create a blank bill the user can fill in by hand.
      const existing = await this.prisma.bill.count({ where: { fileId } });
      if (!existing) await this.createBill(file, emptyBill([1]), null, 'MANUAL', { error: e.message }, settings, 'FAILED');
      await this.prisma.sourceFile.update({ where: { id: fileId }, data: { status: 'FAILED', progress: 100, error: String(e.message).slice(0, 500) } });
      await this.prisma.extractionLog.create({ data: { fileId, path: 'MANUAL', success: false, durationMs: 0, detail: { error: e.message } } });
      await this.notifications.notify([file.uploadedById], 'EXTRACTION_FAILED', `Could not read ${file.originalName}`, 'You can enter the bill by hand.', `/bills?file=${file.id}`);
    }
  }

  private async extractOne(file: any, buf: Buffer, rb: RuleBill, analysis: AnalyzeResult, s: ExtractionSettings, rulesMs: number): Promise<string> {
    const supply = await this.supplyStateCode(file.siteId);
    const hints = await this.vendorHints(rb);
    const applied = applyHints(rb, hints);
    const candidates: Candidate[] = [];
    const rulesPath = rb.source === 'ocr' ? 'OCR' : 'RULES';
    if (s.mode !== 'AI_ONLY' && (rb.lines.length || rb.header.billNo)) {
      const gate = validateExtraction(rb, { tolerance: s.tolerance, supplyStateCode: supply });
      candidates.push({ bill: rb, gate, path: rulesPath });
      const pageInfo = rb.pages.map((p) => analysis.pages[p - 1] as any).filter(Boolean);
      const engines = [...new Set(pageInfo.filter((p) => p.source === 'ocr').map((p) => p.engine ?? 'tesseract'))];
      const fallback = pageInfo.map((p) => p.fallbackReason).filter(Boolean);
      await this.logPath(file.id, rulesPath, gate.ok, rulesMs, {
        pages: rb.pages,
        engine: engines.join('+') || null,
        ocrFallback: fallback.length ? fallback[0] : undefined,
        applied,
        missing: gate.missing,
        problems: gate.problems,
      });
    }

    // AUTO OCR: a scanned bill read by Tesseract that fails the check is re-read with Google Vision
    if (s.mode !== 'AI_ONLY' && s.ocrEngine === 'AUTO' && rb.source === 'ocr' && !candidates[0]?.gate.ok && (await this.extractor.visionAvailable())) {
      const t0 = Date.now();
      try {
        const sub = await this.extractor.analyze(buf, file.originalName, file.mime, { forceOcr: true, ocrEngine: 'google', pages: rb.pages });
        const vb = parseDocument(sub).sort((a, b) => b.lines.length - a.lines.length)[0];
        const usedGoogle = sub.pages.some((p: any) => p.engine === 'google');
        if (vb) {
          applyHints(vb, hints);
          vb.pages = rb.pages;
          const gate = validateExtraction(vb, { tolerance: s.tolerance, supplyStateCode: supply });
          candidates.push({ bill: vb, gate, path: 'OCR' });
          await this.logPath(file.id, 'OCR', gate.ok, Date.now() - t0, {
            pages: rb.pages,
            engine: usedGoogle ? 'google' : 'tesseract',
            ocrFallback: usedGoogle ? undefined : (sub.pages[0] as any)?.fallbackReason,
            reread: true,
            problems: gate.problems,
          });
        }
      } catch (e: any) {
        await this.logPath(file.id, 'OCR', false, Date.now() - t0, { pages: rb.pages, engine: 'google', reread: true, error: e.message });
      }
      candidates.sort((a, b) => score(b) - score(a));
    }

    const needAi = s.mode === 'AI_ONLY' || (s.mode === 'RULES_THEN_AI' && !candidates[0]?.gate.ok);
    if (needAi && s.aiEnabled && aiAvailable()) {
      try {
        const ai = await this.runAi(file, buf, rb.pages, hintsForPrompt(hints));
        const gate = validateExtraction(ai.bill, { tolerance: s.tolerance, supplyStateCode: supply });
        candidates.push({ bill: ai.bill, gate, path: 'AI' });
        await this.logPath(file.id, 'AI', gate.ok, ai.ms, { pages: rb.pages, cached: ai.cached, problems: gate.problems }, ai.inputTokens, ai.outputTokens);
      } catch (e: any) {
        this.log.warn(`AI step failed for ${file.id} p${rb.pages}: ${e.message}`);
        await this.logPath(file.id, 'AI', false, 0, { pages: rb.pages, error: e.message });
      }
    }

    candidates.sort((a, b) => score(b) - score(a));
    const best = candidates[0];
    if (!best) {
      return this.createBill(file, { ...emptyBill(rb.pages), header: { ...emptyBill([]).header, ...rb.header } }, null, 'MANUAL', { reason: 'nothing read' }, s);
    }
    // gate failed everywhere: the bill opens as a manual-entry form prefilled with the best read
    const path = best.gate.ok ? best.path : 'MANUAL';
    return this.createBill(file, best.bill, best.gate, path, { readBy: best.path, candidates: candidates.map((c) => ({ path: c.path, ok: c.gate.ok })) }, s);
  }

  private async runAi(file: any, buf: Buffer, pages: number[], hints: string | null) {
    const key = `ai:${file.sha256}:${pages.join(',')}`;
    const hit = await this.prisma.extractionCache.findUnique({ where: { key } });
    if (hit) return { ...(hit.result as any), cached: true, ms: 0 };
    const t0 = Date.now();
    const images = [];
    for (const p of pages) images.push({ page: p, png: await this.pageImage(file, buf, p) });
    const r = await extractWithClaude(images, hints);
    const result = { bill: r.bill, inputTokens: r.inputTokens, outputTokens: r.outputTokens, model: r.model };
    await this.prisma.extractionCache.create({ data: { key, result: result as any } }).catch(() => undefined);
    return { ...result, cached: false, ms: Date.now() - t0 };
  }

  /** Rendered page PNG, cached in storage. */
  async pageImage(file: { sha256: string; originalName: string; mime: string; storageKey?: string }, buf: Buffer | null, page: number, dpi = 150) {
    const key = `renders/${file.sha256}/p${page}-${dpi}.png`;
    try {
      return await this.storage.get(key);
    } catch {
      const src = buf ?? (await this.storage.get(file.storageKey!));
      const png = await this.extractor.render(src, file.originalName, file.mime, page, dpi);
      await this.storage.put(key, png, 'image/png').catch(() => undefined);
      return png;
    }
  }

  private async pageCount(buf: Buffer, name: string, mime: string) {
    if (!/pdf/i.test(mime) && !/\.pdf$/i.test(name)) return 1;
    const a = await this.extractor.analyze(buf, name, mime);
    return a.pages.length || 1;
  }

  private async supplyStateCode(siteId: string) {
    const site = await this.prisma.site.findUnique({ where: { id: siteId }, include: { district: true } });
    return site?.district.stateCode ?? '33';
  }

  private async vendorHints(rb: ExtractedBill): Promise<VendorHints | null> {
    const gstin = rb.header.vendorGstin;
    if (gstin) {
      const v = await this.prisma.vendor.findUnique({ where: { gstin } });
      if (v) return v.hints as VendorHints;
    }
    const key = vendorKeyOf(rb);
    if (!key) return null;
    const rows = await this.prisma.vendorCorrection.findMany({ where: { vendorKey: key }, orderBy: { createdAt: 'desc' }, take: 100 });
    if (!rows.length) return null;
    const aliases: Record<string, string> = {};
    for (const r of rows) if (r.field === 'header.vendorName' && r.extracted && r.corrected) aliases[r.extracted.toLowerCase()] ??= r.corrected;
    return { aliases, fixes: rows.map((r) => ({ field: r.field.replace(/^lines\.\d+\./, 'lines.*.'), from: r.extracted, to: r.corrected, count: 1 })) };
  }

  private async logPath(fileId: string, path: Candidate['path'], gateOk: boolean, ms: number, detail: object, inputTokens?: number, outputTokens?: number) {
    await this.prisma.extractionLog.create({
      data: { fileId, path, success: gateOk, gateOk, durationMs: Math.round(ms), detail: detail as any, inputTokens, outputTokens },
    });
  }

  async createBill(
    file: any,
    bill: ExtractedBill,
    gate: ReturnType<typeof validateExtraction> | null,
    path: Candidate['path'],
    detail: object,
    s: ExtractionSettings,
    status: 'NEEDS_REVIEW' | 'FAILED' = 'NEEDS_REVIEW',
  ): Promise<string> {
    const h = bill.header;
    const vendor = h.vendorGstin ? await this.prisma.vendor.findUnique({ where: { gstin: h.vendorGstin } }) : null;
    const supplyStateCode = await this.supplyStateCode(file.siteId);
    const supplyType = inferSupplyType(bill, supplyStateCode);
    const totals = bill.lines.length ? computeTotals({ lines: bill.lines, charges: bill.charges, supplyType } as any) : null;
    const grandTotal = bill.printed?.grandTotal ?? totals?.grandTotal ?? null;
    const billDate = h.billDate ? new Date(h.billDate) : null;
    const dup = await this.findDuplicate(h.vendorGstin, h.billNo, billDate, grandTotal, null);
    const data = { ...bill, supplyType, overrides: {} };
    const row = await this.prisma.bill.create({
      data: {
        fileId: file.id,
        kind: file.kind,
        pages: bill.pages,
        status,
        path,
        extraction: bill as any,
        data: data as any,
        gate: (gate ?? { ok: false, missing: [], problems: [], lineMismatches: [] }) as any,
        entityId: file.entityId,
        districtId: file.districtId,
        siteId: file.siteId,
        vendorId: vendor?.id,
        vendorName: vendor?.name ?? h.vendorName,
        vendorGstin: h.vendorGstin,
        billNo: h.billNo,
        billDate: billDate && !isNaN(+billDate) ? billDate : null,
        grandTotal: grandTotal != null ? new Prisma.Decimal(grandTotal) : null,
        duplicateOfId: file.kind === 'QUOTATION' ? null : dup?.id,
        orderType: file.orderType ?? null,
        forBillId: file.forBillId ?? null,
        createdById: file.uploadedById,
      },
    });
    await this.prisma.extractionLog.updateMany({ where: { fileId: file.id, billId: null }, data: { billId: row.id } });
    if (path === 'MANUAL') {
      await this.prisma.extractionLog.create({ data: { fileId: file.id, billId: row.id, path: 'MANUAL', success: false, durationMs: 0, detail: detail as any } });
    }
    void s;
    return row.id;
  }

  /** Duplicate check: vendor GSTIN + bill number + date + total (section 5). */
  async findDuplicate(gstin: string | null | undefined, billNo: string | null | undefined, date: Date | null, total: number | null, excludeId: string | null) {
    if (!billNo) return null;
    const where: Prisma.BillWhereInput = {
      billNo: { equals: billNo, mode: 'insensitive' },
      ...(gstin ? { vendorGstin: gstin } : {}),
      ...(date && !isNaN(+date) ? { billDate: date } : {}),
      ...(total != null ? { grandTotal: new Prisma.Decimal(total) } : {}),
      ...(excludeId ? { id: { not: excludeId } } : {}),
    };
    if (!gstin && !date) return null;
    return this.prisma.bill.findFirst({ where, select: { id: true, billNo: true, status: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
  }
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
