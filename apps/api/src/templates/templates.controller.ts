import { Body, Controller, Get, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { computeTotals } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { DocumentsService } from '../documents/documents.service';
import { renderDocumentHtml } from '../documents/render';
import { sha256, StorageService } from '../storage/storage.service';
import { DEFAULT_TEMPLATE_CONFIG, TemplateConfig } from './default-template';

const HEX = /^#[0-9a-f]{6}$/i;

/** Only known keys with sane values; versions are immutable once saved. */
function sanitizeConfig(c: any): TemplateConfig {
  const d = DEFAULT_TEMPLATE_CONFIG;
  const s = (v: unknown, max = 300) => (v == null ? undefined : String(v).slice(0, max));
  const cols = Object.fromEntries(Object.keys(d.columns).map((k) => [k, c?.columns?.[k] !== undefined ? !!c.columns[k] : (d.columns as any)[k]])) as TemplateConfig['columns'];
  if (!cols.description || !cols.amount) throw fail.bad('The description and amount columns are always shown.');
  const theme = { ...d.theme, ...(c?.theme ?? {}) };
  for (const k of Object.keys(theme)) if (!HEX.test((theme as any)[k])) (theme as any)[k] = (d.theme as any)[k];
  if (!String(c?.orgName ?? '').trim()) throw fail.bad('The organisation name is required.');
  return {
    logoKey: c?.logoKey ? String(c.logoKey).slice(0, 300) : null,
    orgName: String(c.orgName).slice(0, 200),
    trustLine: s(c.trustLine),
    locality: s(c.locality, 200),
    taluk: s(c.taluk, 100),
    district: s(c.district, 100),
    state: s(c.state, 100),
    pin: s(c.pin, 10),
    phones: s(c.phones, 200),
    email: s(c.email, 200),
    gstin: s(c.gstin, 15),
    referenceLabel: String(c.referenceLabel ?? d.referenceLabel).slice(0, 200),
    columns: cols,
    showAmountInWords: c.showAmountInWords !== false,
    showIndentReference: c.showIndentReference !== false,
    signatoryLabel: String(c.signatoryLabel ?? d.signatoryLabel).slice(0, 120),
    signatoryName: s(c.signatoryName, 120),
    terms: Array.isArray(c.terms) ? c.terms.map((x: unknown) => String(x ?? '').slice(0, 1000)).filter((x: string) => x.trim()).slice(0, 30) : d.terms,
    footer: s(c.footer, 500),
    pageNumbers: c.pageNumbers !== false,
    theme,
    font: c.font === 'Noto Serif' ? 'Noto Serif' : 'Noto Sans',
    paper: ['A4', 'Letter', 'Legal'].includes(c.paper) ? c.paper : 'A4',
    language: ['en', 'ta', 'bilingual'].includes(c.language) ? c.language : 'en',
  };
}

const SAMPLE_LINES = [
  { description: 'Cement OPC 53 grade', hsn: '2523', unit: 'BAG', qty: 100, rate: 380, gstRate: 28 },
  { description: 'TMT bar 12 mm', hsn: '7214', unit: 'KG', qty: 850, rate: 62.5, gstRate: 18 },
  { description: 'Transport to site', unit: 'TRIP', qty: null, rate: null, amount: 2500, gstRate: 18 },
];

@ApiTags('templates')
@Controller('templates')
export class TemplatesController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private storage: StorageService, private audit: AuditService) {}

  @Get()
  async list(@Query('entityId') entityId?: string) {
    const rows = await this.prisma.headerTemplate.findMany({
      where: entityId ? { entityId } : {},
      orderBy: [{ entityId: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }],
      include: { versions: { orderBy: { version: 'desc' }, take: 1 }, entity: { select: { name: true, shortCode: true } } },
    });
    return rows.map(({ versions, ...t }) => ({ ...t, latest: versions[0] ? { id: versions[0].id, version: versions[0].version, createdAt: versions[0].createdAt, config: versions[0].config } : null }));
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    const t = await this.prisma.headerTemplate.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' } }, entity: { select: { name: true, shortCode: true } } } });
    if (!t) throw fail.notFound('The template');
    const used = await this.prisma.order.groupBy({ by: ['templateVersionId'], where: { templateVersionId: { in: t.versions.map((v) => v.id) } }, _count: { _all: true } });
    return { ...t, versions: t.versions.map((v) => ({ ...v, usedBy: used.find((x) => x.templateVersionId === v.id)?._count._all ?? 0 })) };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post()
  async create(@CurrentUser() u: AuthUser, @Body() body: { entityId: string; name: string; config: any; fromTemplateId?: string }) {
    const entity = await this.prisma.entity.findUnique({ where: { id: body.entityId } });
    if (!entity) throw fail.notFound('The organisation');
    if (!body.name?.trim()) throw fail.bad('Give the template a name.');
    const config = sanitizeConfig(body.config ?? { ...DEFAULT_TEMPLATE_CONFIG, orgName: entity.name });
    const first = (await this.prisma.headerTemplate.count({ where: { entityId: entity.id } })) === 0;
    const t = await this.prisma.headerTemplate.create({
      data: { entityId: entity.id, name: body.name.trim().slice(0, 120), isDefault: first, versions: { create: { version: 1, config: config as any, createdById: u.id } } },
    });
    await this.audit.log(u, 'CREATE', 'HeaderTemplate', t.id, null, { name: t.name });
    return { id: t.id };
  }

  /** Save = a new immutable version. Documents keep the version they were made with. */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/versions')
  async newVersion(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { config: any }) {
    const t = await this.prisma.headerTemplate.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    if (!t) throw fail.notFound('The template');
    const config = sanitizeConfig(body.config);
    const version = (t.versions[0]?.version ?? 0) + 1;
    const v = await this.prisma.templateVersion.create({ data: { templateId: id, version, config: config as any, createdById: u.id } });
    await this.audit.log(u, 'EDIT', 'HeaderTemplate', id, { version: version - 1 }, { version });
    return { id: v.id, version };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put(':id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { name?: string; active?: boolean; isDefault?: boolean }) {
    const t = await this.prisma.headerTemplate.findUnique({ where: { id } });
    if (!t) throw fail.notFound('The template');
    await this.prisma.$transaction(async (tx) => {
      if (body.isDefault) await tx.headerTemplate.updateMany({ where: { entityId: t.entityId }, data: { isDefault: false } });
      await tx.headerTemplate.update({
        where: { id },
        data: { name: body.name?.trim() ? body.name.trim().slice(0, 120) : undefined, active: body.active, isDefault: body.isDefault ? true : undefined },
      });
    });
    await this.audit.log(u, 'EDIT', 'HeaderTemplate', id, { name: t.name, active: t.active, isDefault: t.isDefault }, body);
    return { ok: true };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post('logo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }))
  async logo(@CurrentUser() u: AuthUser, @UploadedFile() f: Express.Multer.File) {
    if (!f || !/^image\/(png|jpeg|svg\+xml)$/.test(f.mimetype)) throw fail.bad('Upload the logo as PNG, JPG or SVG (up to 2 MB).');
    const ext = f.mimetype === 'image/png' ? 'png' : f.mimetype === 'image/jpeg' ? 'jpg' : 'svg';
    const key = `logos/${sha256(f.buffer).slice(0, 24)}.${ext}`;
    await this.storage.put(key, f.buffer, f.mimetype);
    await this.audit.log(u, 'UPLOAD', 'Logo', null, null, { key });
    return { logoKey: key };
  }

  /** Live preview of a template (unsaved config) on a sample order. */
  @Post('preview')
  async preview(@Body() body: { config: any; entityId: string; type?: 'PO' | 'WO' | 'QUOTATION' }, @Res() res: Response) {
    const entity = await this.prisma.entity.findUnique({ where: { id: body.entityId } });
    if (!entity) throw fail.notFound('The organisation');
    let cfg: TemplateConfig;
    try {
      cfg = sanitizeConfig(body.config);
    } catch {
      cfg = { ...DEFAULT_TEMPLATE_CONFIG, orgName: entity.name };
    }
    const lh = await this.docs.letterhead(entity, cfg, null);
    const totals = computeTotals({ lines: SAMPLE_LINES as any, charges: [], supplyType: 'INTRA' });
    const html = renderDocumentHtml({
      kind: body.type === 'QUOTATION' ? 'ESTIMATE' : body.type === 'WO' ? 'WO' : 'PO',
      title: body.type === 'QUOTATION' ? 'QUOTATION' : body.type === 'WO' ? 'WORK ORDER' : 'PURCHASE ORDER',
      status: 'APPROVED',
      number: `${entity.shortCode}KK/26-27/0001`,
      draftRef: 'DRAFT-0001',
      docDate: new Date(),
      letterhead: lh,
      refs: [
        ['Site', 'Sample site'],
        ['District', 'Kanyakumari'],
        ...(cfg.showIndentReference ? ([['Indent no.', 'IND-12']] as [string, string][]) : []),
      ],
      party: { label: 'To (vendor)', name: 'Sample Vendor', address: 'Main Road, Nagercoil', gstin: '33ABCDE1234F1Z5' },
      billTo: { name: entity.name, address: entity.address, gstin: entity.gstin },
      deliverTo: 'Sample site, Nagercoil',
      referenceText: cfg.referenceLabel,
      lines: SAMPLE_LINES as any,
      charges: [],
      totals,
      amountInWords: totals.amountInWords,
      terms: cfg.terms,
      signatory: { label: cfg.signatoryLabel, name: cfg.signatoryName, forName: lh.orgName },
      footer: cfg.footer,
      template: cfg,
      ...(body.type === 'QUOTATION' ? { draftLayout: 0, includeGst: true } : {}),
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    res.send(html);
  }
}
