import { Body, Controller, Get, Param, Post, Query, Res, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { BillKind } from '@prisma/client';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Public, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict } from '../common/scope';
import { sha256, StorageService } from '../storage/storage.service';
import { PipelineService } from './pipeline.service';
import { ExtractionQueue } from './queue.service';

const MAX_MB = Number(process.env.MAX_UPLOAD_MB ?? 25);
const ALLOWED = /^(application\/pdf|image\/(jpeg|png|heic|heif|webp)|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/;
const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export function mimeOf(name: string, given: string) {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ALLOWED.test(given)) return given;
  return EXT_MIME[ext] ?? given;
}

@ApiTags('files')
@Controller('files')
export class FilesController {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private queue: ExtractionQueue,
    private pipeline: PipelineService,
    private audit: AuditService,
    private jwt: JwtService,
  ) {}

  /** Upload one or more bills (or quotations). Each file is stored unchanged and read in the background. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FilesInterceptor('files', 20, { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  async upload(
    @CurrentUser() u: AuthUser,
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: { entityId: string; districtId: string; siteId: string; note?: string; kind?: BillKind; orderId?: string; orderType?: 'PO' | 'WO'; forBillId?: string },
  ) {
    if (!files?.length) throw fail.bad('No file received.', 'Choose a PDF, photo or Word file, or take a photo of the bill.');
    if (!body.entityId || !body.siteId) throw fail.bad('Entity and site are required.', 'Pick the entity, district and site the bill belongs to.');
    assertDistrict(u, body.districtId);
    const site = await this.prisma.site.findUnique({ where: { id: body.siteId } });
    if (!site || site.districtId !== body.districtId) throw fail.bad('The site does not belong to the chosen district.', 'Pick a site from the list for this district.');
    const kind: BillKind = body.kind === 'QUOTATION' ? 'QUOTATION' : 'BILL';
    const orderType = body.orderType === 'WO' ? 'WO' : body.orderType === 'PO' ? 'PO' : null;
    // a vendor quotation uploaded inside a purchase is linked to that purchase's bill
    let forBillId: string | null = null;
    if (body.forBillId) {
      const fb = await this.prisma.bill.findUnique({ where: { id: body.forBillId }, select: { id: true, siteId: true, kind: true } });
      if (!fb || fb.siteId !== body.siteId || fb.kind !== 'BILL') throw fail.bad('The purchase this quotation belongs to was not found at this site.', 'Open the purchase again and upload from its quotation step.');
      if (kind !== 'QUOTATION') throw fail.bad('Only quotations can be attached to a purchase this way.');
      forBillId = fb.id;
    }

    const out = [];
    for (const f of files) {
      const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const mime = mimeOf(name, f.mimetype);
      if (!ALLOWED.test(mime)) throw fail.bad(`${name}: this file type is not supported.`, 'Upload a PDF, JPG, PNG, HEIC or DOCX file.');
      const hash = sha256(f.buffer);
      const already = await this.prisma.sourceFile.findFirst({ where: { sha256: hash }, select: { id: true, originalName: true, createdAt: true } });
      const key = `originals/${hash.slice(0, 2)}/${hash}/${name.replace(/[^\w.\-]+/g, '_')}`;
      await this.storage.put(key, f.buffer, mime);
      const row = await this.prisma.sourceFile.create({
        data: {
          originalName: name,
          mime,
          size: f.size,
          sha256: hash,
          storageKey: key,
          entityId: body.entityId,
          districtId: body.districtId,
          siteId: body.siteId,
          kind,
          note: body.note?.slice(0, 500) || null,
          orderId: body.orderId || null,
          orderType,
          forBillId,
          uploadedById: u.id,
        },
      });
      await this.audit.log(u, 'UPLOAD', 'SourceFile', row.id, null, { name, sha256: hash, size: f.size, kind });
      await this.queue.enqueue(row.id);
      out.push({ id: row.id, name, sha256: hash, sameFileUploadedBefore: already });
    }
    // remember the user's last choices (smart defaults)
    const me = await this.prisma.user.findUnique({ where: { id: u.id }, select: { prefs: true } });
    await this.prisma.user.update({
      where: { id: u.id },
      data: { prefs: { ...((me?.prefs as object) ?? {}), entityId: body.entityId, districtId: body.districtId, siteId: body.siteId } },
    });
    return { files: out };
  }

  /** Before uploading: was this exact file (same SHA-256) uploaded already? Only files in the user's districts. */
  @Get('check')
  async check(@CurrentUser() u: AuthUser, @Query('sha256') hashes: string) {
    const list = String(hashes ?? '').toLowerCase().split(',').filter((h) => /^[0-9a-f]{64}$/.test(h)).slice(0, 20);
    if (!list.length) return { found: [] };
    const files = await this.prisma.sourceFile.findMany({
      where: { sha256: { in: list }, ...(u.role === 'SUPER_ADMIN' ? {} : { districtId: { in: u.districtIds } }) },
      orderBy: { createdAt: 'asc' },
      select: { id: true, sha256: true, originalName: true, createdAt: true, kind: true, bills: { select: { id: true, billNo: true, status: true }, orderBy: { createdAt: 'asc' } } },
    });
    const seen = new Set<string>();
    return { found: files.filter((f) => !seen.has(f.sha256) && seen.add(f.sha256)) };
  }

  @Get(':id')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const f = await this.prisma.sourceFile.findUnique({
      where: { id },
      include: { bills: { select: { id: true, pages: true, status: true, vendorName: true, billNo: true, grandTotal: true, path: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!f) throw fail.notFound('The file');
    assertDistrict(u, f.districtId);
    return f;
  }

  /** Short-lived link to the untouched original. */
  @Get(':id/download')
  async download(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const f = await this.prisma.sourceFile.findUnique({ where: { id } });
    if (!f) throw fail.notFound('The file');
    assertDistrict(u, f.districtId);
    await this.audit.log(u, 'DOWNLOAD', 'SourceFile', f.id, null, null);
    return { url: await this.storage.signedUrl(f.storageKey, f.originalName), sha256: f.sha256, name: f.originalName };
  }

  /** Page image for the review screen. */
  @Get(':id/pages/:page')
  async page(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('page') page: string, @Query('dpi') dpi: string, @Res() res: Response) {
    const f = await this.prisma.sourceFile.findUnique({ where: { id } });
    if (!f) throw fail.notFound('The file');
    assertDistrict(u, f.districtId);
    const n = Math.max(1, Number(page) || 1);
    const png = await this.pipeline.pageImage(f, null, n, Math.min(250, Math.max(72, Number(dpi) || 150)));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(png);
  }

  /** Local storage driver: serve a signed file link (S3 uses presigned URLs instead). */
  @Public()
  @Get('signed/:token')
  async signed(@Param('token') token: string, @Res() res: Response) {
    let p: { k: string; f?: string; t: string };
    try {
      p = await this.jwt.verifyAsync(token);
    } catch {
      throw fail.forbidden('This link has expired.', 'Open the file again from the app to get a fresh link.');
    }
    if (p.t !== 'file') throw fail.forbidden('Invalid link.');
    const buf = await this.storage.get(p.k);
    const ext = (p.f ?? p.k).toLowerCase().split('.').pop() ?? '';
    res.setHeader('Content-Type', EXT_MIME[ext] ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(p.f ?? 'file')}`);
    res.send(buf);
  }
}
