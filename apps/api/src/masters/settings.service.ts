import { Body, Controller, Get, Global, Injectable, Module, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

export type ExtractionMode = 'RULES_ONLY' | 'RULES_THEN_AI' | 'AI_ONLY' | 'MANUAL';

export interface ExtractionSettings {
  mode: ExtractionMode;
  /** rupees */
  tolerance: number;
  /** 0..1; fields below are highlighted amber */
  confidenceThreshold: number;
  /** master switch for the AI step (privacy) */
  aiEnabled: boolean;
  /**
   * OCR engine for scans and photos.
   *  TESSERACT      local only, nothing leaves the server
   *  AUTO           Tesseract first; pages of bills that fail the check are re-read with Google Vision
   *  GOOGLE_VISION  every scanned page goes to Google Vision (Tesseract if Vision fails)
   */
  ocrEngine: 'TESSERACT' | 'AUTO' | 'GOOGLE_VISION';
}

export const DEFAULT_EXTRACTION: ExtractionSettings = {
  mode: 'RULES_THEN_AI',
  tolerance: 1.0,
  confidenceThreshold: 0.8,
  aiEnabled: true,
  ocrEngine: ((e: string) => (e === 'auto' ? 'AUTO' : e.includes('google') ? 'GOOGLE_VISION' : 'TESSERACT'))((process.env.OCR_ENGINE ?? '').toLowerCase()),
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

  extraction() {
    return this.get<ExtractionSettings>('extraction', DEFAULT_EXTRACTION);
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
    const next = { ...old, ...body };
    if (!['RULES_ONLY', 'RULES_THEN_AI', 'AI_ONLY', 'MANUAL'].includes(next.mode)) throw fail.bad('Unknown extraction mode.');
    next.tolerance = Number(next.tolerance);
    next.confidenceThreshold = Number(next.confidenceThreshold);
    if (!(next.tolerance >= 0 && next.tolerance <= 100)) throw fail.bad('Tolerance must be between 0 and 100 rupees.');
    if (!(next.confidenceThreshold >= 0 && next.confidenceThreshold <= 1)) throw fail.bad('Confidence threshold must be between 0 and 1.');
    next.aiEnabled = !!next.aiEnabled;
    if (!['TESSERACT', 'AUTO', 'GOOGLE_VISION'].includes(next.ocrEngine)) throw fail.bad('Unknown OCR engine.', 'Choose TESSERACT, AUTO or GOOGLE_VISION.');
    await this.settings.set('extraction', next);
    await this.audit.log(u, 'UPDATE', 'Setting', 'extraction', old, next);
    return next;
  }
}

@Global()
@Module({ providers: [SettingsService], controllers: [SettingsController], exports: [SettingsService] })
export class SettingsModule {}
