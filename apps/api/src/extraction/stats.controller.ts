import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators';
import { config } from '../common/config';
import { PrismaService } from '../common/prisma.service';
import { SettingsService } from '../masters/settings.service';
import { aiAvailable } from './ai';
import { ExtractionQueue } from './queue.service';

/** S19: what reads the bills, and how well (from the per-bill extraction log and staff corrections). */
@ApiTags('extraction')
@Controller('extraction')
export class ExtractionStatsController {
  constructor(private prisma: PrismaService, private settings: SettingsService, private queue: ExtractionQueue) {}

  /** Which engines are ready. Google Vision is ready only when the extractor has a key or service account. */
  @Get('status')
  async status() {
    const s = await this.settings.extraction();
    let extractor: any = null;
    try {
      const r = await fetch(`${config.extractorUrl}/health`, { signal: AbortSignal.timeout(4000) });
      extractor = await r.json();
    } catch {
      extractor = null;
    }
    const queue = await this.queue.health().catch(() => null);
    return {
      settings: s,
      queue,
      extractorOnline: !!extractor?.ok,
      tesseract: !!extractor?.ocr,
      googleVision: !!extractor?.googleVision,
      googleVisionEndpoint: extractor?.googleVisionEndpoint ?? null,
      ai: aiAvailable(),
      aiModel: config.anthropicModel,
      warnings: [
        queue && !queue.inline && queue.workers === 0
          ? `No reading worker is running${queue.waiting ? `: ${queue.waiting} upload(s) are waiting` : ''}. Start it with "npm run worker" (or the worker service in Docker).`
          : null,
        s.ocrEngine === 'GOOGLE_VISION' && !extractor?.googleVision
          ? 'Google Vision is selected but not configured: scans are read with Tesseract. Set GOOGLE_VISION_API_KEY for the extractor service.'
          : null,
        s.aiEnabled && !aiAvailable() ? 'The AI reader is switched on but no Anthropic API key is set: bills that fail the check open for manual entry.' : null,
      ].filter(Boolean),
    };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'VIEWER')
  @Get('stats')
  async stats(@Query('days') daysQ?: string) {
    const days = Math.min(365, Math.max(1, Number(daysQ) || 30));
    const since = new Date(Date.now() - days * 86400_000);
    const [byPath, bills, finalPaths, corrections, ocrPages] = await Promise.all([
      this.prisma.extractionLog.groupBy({
        by: ['path', 'gateOk'],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
        _avg: { durationMs: true },
        _sum: { inputTokens: true, outputTokens: true },
      }),
      this.prisma.bill.count({ where: { createdAt: { gte: since } } }),
      this.prisma.bill.groupBy({ by: ['path'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.vendorCorrection.groupBy({ by: ['field', 'path'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.extractionLog.findMany({ where: { createdAt: { gte: since }, path: 'OCR' }, select: { detail: true } }),
    ]);
    const reviewed = await this.prisma.bill.findMany({
      where: { createdAt: { gte: since }, status: { in: ['REVIEWED', 'PO_CREATED'] } },
      select: { id: true, path: true },
    });
    const corrected = new Set((await this.prisma.vendorCorrection.findMany({ where: { billId: { in: reviewed.map((r) => r.id) } }, select: { billId: true } })).map((c) => c.billId));
    // corrections grouped to header / line / totals fields
    const fieldGroup = (f: string) => (f.startsWith('header.') ? 'header' : f.startsWith('lines.') ? 'lines' : 'totals');
    const corrByGroup: Record<string, number> = {};
    for (const c of corrections) corrByGroup[`${c.path ?? 'MANUAL'}:${fieldGroup(c.field)}`] = (corrByGroup[`${c.path ?? 'MANUAL'}:${fieldGroup(c.field)}`] ?? 0) + c._count._all;
    const topFields = [...corrections]
      .map((c) => ({ field: c.field.replace(/^lines\.\d+\./, 'lines.*.'), n: c._count._all }))
      .reduce((m, x) => m.set(x.field, (m.get(x.field) ?? 0) + x.n), new Map<string, number>());
    const aiTokens = byPath.filter((r) => r.path === 'AI').reduce((t, r) => ({ input: t.input + (r._sum.inputTokens ?? 0), output: t.output + (r._sum.outputTokens ?? 0) }), { input: 0, output: 0 });
    return {
      days,
      bills,
      attempts: byPath.map((r) => ({ path: r.path, gateOk: r.gateOk, count: r._count._all, avgMs: Math.round(r._avg.durationMs ?? 0) })),
      finalPath: finalPaths.map((r) => ({ path: r.path, count: r._count._all })),
      reviewed: reviewed.length,
      reviewedWithoutEdits: reviewed.filter((r) => !corrected.has(r.id)).length,
      correctionsByGroup: corrByGroup,
      topCorrectedFields: [...topFields.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([field, n]) => ({ field, n })),
      aiTokens,
      ocrEngines: ocrPages.reduce<Record<string, number>>((m, l) => {
        const e = (l.detail as any)?.engine ?? 'tesseract';
        m[e] = (m[e] ?? 0) + 1;
        return m;
      }, {}),
    };
  }
}
