import { Body, Controller, Get, Global, Injectable, Module, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { applyPfTerm, cleanPfKeywords, DEFAULT_PF_KEYWORDS, OrderContent, PDF_DOCS, pdfFields } from '@pow/core';

export type ExtractionMode = 'RULES_ONLY' | 'RULES_THEN_AI' | 'AI_ONLY' | 'MANUAL';

export interface ExtractionSettings {
  mode: ExtractionMode;
  /** rupees */
  tolerance: number;
  /** 0..1; fields below are highlighted amber */
  confidenceThreshold: number;
  /** master switch for the AI step (privacy) */
  aiEnabled: boolean;
}

export const DEFAULT_EXTRACTION: ExtractionSettings = {
  mode: 'RULES_THEN_AI',
  tolerance: 1.0,
  confidenceThreshold: 0.8,
  aiEnabled: true,
};

@Injectable()
export class SettingsService {
  constructor(private prisma: PrismaService) {}

  async get<T>(key: string, fallback: T): Promise<T> {
    const row = await this.prisma.setting.findUnique({ where: { key } });
    return row ? ({ ...fallback, ...(row.value as object) } as T) : fallback;
  }

  /** Charge words that make a PO print "PACKING & FORWARDING : Included" (master: P&F keywords). */
  async pfKeywords(): Promise<string[]> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'pfKeywords' } });
    return row ? cleanPfKeywords((row.value as any)?.keywords) : [...DEFAULT_PF_KEYWORDS];
  }

  async set(key: string, value: unknown) {
    return this.prisma.setting.upsert({ where: { key }, create: { key, value: value as any }, update: { value: value as any } });
  }

  async extraction(): Promise<ExtractionSettings> {
    // older saved settings may still carry ocrEngine (Google Vision was removed); drop it
    const { ocrEngine: _gone, ...s } = (await this.get<ExtractionSettings>('extraction', DEFAULT_EXTRACTION)) as ExtractionSettings & { ocrEngine?: unknown };
    return s;
  }
}

@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(private settings: SettingsService, private audit: AuditService) {}

  @Get('extraction')
  extraction() {
    return this.settings.extraction();
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('extraction')
  async setExtraction(@CurrentUser() u: AuthUser, @Body() body: Partial<ExtractionSettings>) {
    const old = await this.settings.extraction();
    const { ocrEngine: _gone, ...rest } = body as Partial<ExtractionSettings> & { ocrEngine?: unknown };
    const next = { ...old, ...rest };
    if (!['RULES_ONLY', 'RULES_THEN_AI', 'AI_ONLY', 'MANUAL'].includes(next.mode)) throw fail.bad('Unknown extraction mode.');
    next.tolerance = Number(next.tolerance);
    next.confidenceThreshold = Number(next.confidenceThreshold);
    if (!(next.tolerance >= 0 && next.tolerance <= 100)) throw fail.bad('Tolerance must be between 0 and 100 rupees.');
    if (!(next.confidenceThreshold >= 0 && next.confidenceThreshold <= 1)) throw fail.bad('Confidence threshold must be between 0 and 1.');
    next.aiEnabled = !!next.aiEnabled;
    await this.settings.set('extraction', next);
    await this.audit.log(u, 'UPDATE', 'Setting', 'extraction', old, next);
    return next;
  }
}

@ApiTags('settings')
@Controller('settings')
export class PdfFieldsController {
  constructor(private settings: SettingsService, private audit: AuditService) {}

  /** Which columns and parts each PDF prints, with the list of choices. */
  @Get('pdf-fields')
  async get() {
    return { docs: PDF_DOCS, fields: pdfFields(await this.settings.get<unknown>('pdfFields', {})) };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('pdf-fields')
  async set(@CurrentUser() u: AuthUser, @Body() body: { fields?: unknown }) {
    const old = pdfFields(await this.settings.get<unknown>('pdfFields', {}));
    const next = pdfFields(body?.fields);
    await this.settings.set('pdfFields', next);
    await this.audit.log(u, 'UPDATE', 'Setting', 'pdfFields', old, next);
    return { docs: PDF_DOCS, fields: next };
  }
}

@ApiTags('settings')
@Controller('settings')
export class PfKeywordsController {
  constructor(private settings: SettingsService, private prisma: PrismaService, private audit: AuditService) {}

  /** Master list: a PO charge or line containing one of these prints "PACKING & FORWARDING : Included". */
  @Get('pf-keywords')
  async get() {
    return { keywords: await this.settings.pfKeywords(), defaults: DEFAULT_PF_KEYWORDS };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('pf-keywords')
  async set(@CurrentUser() u: AuthUser, @Body() body: { keywords?: unknown }) {
    const old = await this.settings.pfKeywords();
    const keywords = cleanPfKeywords(body?.keywords);
    if (!keywords.length) throw fail.bad('Keep at least one keyword.');
    await this.settings.set('pfKeywords', { keywords });
    await this.audit.log(u, 'UPDATE', 'Setting', 'pfKeywords', { keywords: old }, { keywords });
    return { keywords, defaults: DEFAULT_PF_KEYWORDS };
  }

  /**
   * Apply the list to the orders already made, approved ones included: their P&F term becomes
   * "Included" (or back to "Excluded" if the app had set it and no charge matches any more).
   * A term changed by hand is never touched. Amounts are not changed.
   */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('pf-keywords/apply')
  async apply(@CurrentUser() u: AuthUser) {
    const keywords = await this.settings.pfKeywords();
    const orders = await this.prisma.order.findMany({ where: { status: { not: 'CANCELLED' } }, select: { id: true, number: true, content: true } });
    let included = 0;
    let reverted = 0;
    for (const o of orders) {
      const c = o.content as unknown as OrderContent;
      const before = c.pfAuto ?? null;
      if (!applyPfTerm(c, keywords)) continue;
      await this.prisma.order.update({ where: { id: o.id }, data: { content: c as any } });
      if (c.pfAuto === 'auto') included++;
      else if (before === 'auto' && !c.pfAuto) reverted++;
      await this.audit.log(u, 'UPDATE', 'Order', o.id, { pfAuto: before }, { pfAuto: c.pfAuto ?? null, reason: 'P&F keywords applied' });
    }
    return { checked: orders.length, included, reverted };
  }
}

@Global()
@Module({ providers: [SettingsService], controllers: [SettingsController, PdfFieldsController, PfKeywordsController], exports: [SettingsService] })
export class SettingsModule {}
