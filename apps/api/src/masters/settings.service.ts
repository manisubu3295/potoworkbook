import { Body, Controller, Get, Global, Injectable, Module, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { PDF_DOCS, pdfFields } from '@pow/core';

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

@Global()
@Module({ providers: [SettingsService], controllers: [SettingsController, PdfFieldsController], exports: [SettingsService] })
export class SettingsModule {}
