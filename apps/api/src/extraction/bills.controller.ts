import { Body, ConflictException, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { BillStatus, Prisma } from '@prisma/client';
import { computeTotals, ExtractedBill, parseIndianDate } from '@pow/core';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { SettingsService } from '../masters/settings.service';
import { aiAvailable, extractWithGemini } from './ai';
import { diffCorrections, hintsForPrompt, mergeHints, vendorKeyOf, VendorHints } from './hints';
import { PipelineService } from './pipeline.service';
import { validateExtraction } from '@pow/core';

export type BillData = ExtractedBill & {
  parts?: import('@pow/core').BillPart[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, any>;
  amountInWords?: string | null;
  roundToRupee?: boolean;
  confirmed?: string[];
  totalChoice?: 'PRINTED' | 'COMPUTED' | null;
};

const numOrNull = (v: any) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));

/** Clean user-submitted bill data: numbers as numbers, strings trimmed, nothing unexpected kept. */
export function sanitizeBillData(d: any): BillData {
  if (!d || typeof d !== 'object' || !Array.isArray(d.lines)) throw fail.bad('Bill data is incomplete.', 'Reload the page and try again.');
  const s = (v: any) => (v == null ? null : String(v).trim().slice(0, 2000) || null);
  const h = d.header ?? {};
  const billDate = h.billDate ? parseIndianDate(String(h.billDate)) ?? (/^\d{4}-\d{2}-\d{2}$/.test(h.billDate) ? h.billDate : null) : null;
  return {
    header: {
      vendorName: s(h.vendorName),
      vendorAddress: s(h.vendorAddress),
      vendorGstin: s(h.vendorGstin)?.toUpperCase().replace(/\s/g, '') ?? null,
      vendorPhone: s(h.vendorPhone),
      billNo: s(h.billNo),
      billDate,
      vehicleNo: s(h.vehicleNo),
      billingName: s(h.billingName),
      billingAddress: s(h.billingAddress),
      partyGstin: s(h.partyGstin)?.toUpperCase() ?? null,
      irn: s(h.irn),
      ackNo: s(h.ackNo),
    } as any,
    lines: d.lines.slice(0, 500).map((l: any) => ({
      id: s(l.id) ?? undefined,
      serial: s(l.serial),
      description: s(l.description) ?? '',
      hsn: s(l.hsn),
      unit: s(l.unit),
      qty: numOrNull(l.qty),
      rate: numOrNull(l.rate),
      discountPct: numOrNull(l.discountPct),
      amount: numOrNull(l.amount),
      gstRate: numOrNull(l.gstRate),
      kind: s(l.kind) ?? undefined,
      remarks: s(l.remarks),
      billRef: s(l.billRef),
      amountOverride: ovr(l.amountOverride),
    })),
    charges: (d.charges ?? []).slice(0, 50).map((c: any) => ({ label: s(c.label) ?? 'Charge', amount: numOrNull(c.amount) ?? 0, taxable: !!c.taxable, gstRate: numOrNull(c.gstRate) })),
    printed: {
      subtotal: numOrNull(d.printed?.subtotal),
      cgst: numOrNull(d.printed?.cgst),
      sgst: numOrNull(d.printed?.sgst),
      igst: numOrNull(d.printed?.igst),
      roundOff: numOrNull(d.printed?.roundOff),
      grandTotal: numOrNull(d.printed?.grandTotal),
      amountInWords: s(d.printed?.amountInWords),
      taxRows: Array.isArray(d.printed?.taxRows) ? d.printed.taxRows : undefined,
    } as any,
    confidence: d.confidence ?? {},
    boxes: d.boxes,
    pages: Array.isArray(d.pages) ? d.pages.map(Number) : [],
    path: d.path,
    supplyType: d.supplyType === 'INTER' ? 'INTER' : 'INTRA',
    overrides: d.overrides && typeof d.overrides === 'object' ? d.overrides : {},
    amountInWords: s(d.amountInWords),
    roundToRupee: d.roundToRupee !== false,
    confirmed: Array.isArray(d.confirmed) ? d.confirmed.filter((x: any) => typeof x === 'string').slice(0, 3000) : [],
    totalChoice: d.totalChoice === 'PRINTED' || d.totalChoice === 'COMPUTED' ? d.totalChoice : null,
    parts: Array.isArray(d.parts) ? d.parts.slice(0, 50) : undefined,
  } as BillData;
}

/** An override needs a number and a reason (shown with a lock icon everywhere). */
function ovr(o: any) {
  if (!o || o.value == null || isNaN(Number(o.value))) return undefined;
  return { value: Number(o.value), reason: String(o.reason ?? '').slice(0, 300) || 'Edited by reviewer', by: o.by, at: o.at };
}

/** Line overrides live on the line (so they survive reordering); the calculator wants them keyed by index. */
export function totalsOf(d: BillData) {
  const overrides: Record<string, any> = {};
  for (const [k, v] of Object.entries(d.overrides ?? {})) if (!k.startsWith('lines.') && v) overrides[k] = ovr(v);
  d.lines.forEach((l: any, i) => l.amountOverride && (overrides[`lines.${i}.amount`] = l.amountOverride));
  return computeTotals({ lines: d.lines, charges: d.charges, supplyType: d.supplyType, overrides, amountInWords: d.amountInWords, roundToRupee: d.roundToRupee });
}

@ApiTags('bills')
@Controller('bills')
export class BillsController {
  constructor(private prisma: PrismaService, private audit: AuditService, private settings: SettingsService, private pipeline: PipelineService) {}

  @Get()
  async list(
    @CurrentUser() u: AuthUser,
    @Query() q: { status?: string; districtId?: string; siteId?: string; fileId?: string; q?: string; kind?: string; page?: string; mine?: string; from?: string; to?: string; sort?: string },
  ) {
    const where: Prisma.BillWhereInput = { ...districtWhere(u) };
    if (q.status) where.status = { in: q.status.split(',') as BillStatus[] };
    if (q.districtId) where.districtId = q.districtId;
    if (q.siteId) where.siteId = q.siteId;
    if (q.fileId) where.fileId = q.fileId;
    if (q.kind === 'QUOTATION' || q.kind === 'BILL') where.kind = q.kind;
    if (q.mine === '1') where.createdById = u.id;
    if (q.q?.trim()) {
      const t = q.q.trim();
      where.OR = [
        { vendorName: { contains: t, mode: 'insensitive' } },
        { billNo: { contains: t, mode: 'insensitive' } },
        { vendorGstin: { contains: t.toUpperCase() } },
        { file: { originalName: { contains: t, mode: 'insensitive' } } },
      ];
    }
    // dates: the bill date, or the upload day for a bill whose date was not read
    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    const from = q.from && isoDay.test(q.from) ? new Date(`${q.from}T00:00:00+05:30`) : null;
    const to = q.to && isoDay.test(q.to) ? new Date(`${q.to}T23:59:59.999+05:30`) : null;
    if (from || to) {
      const range = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
      where.AND = [{ OR: [{ billDate: range }, { billDate: null, createdAt: range }] }];
    }
    const dir: Prisma.SortOrder = q.sort === 'oldest' ? 'asc' : 'desc';
    const take = 30;
    const page = Math.max(1, Number(q.page) || 1);
    const [rows, total] = await Promise.all([
      this.prisma.bill.findMany({
        where,
        orderBy: [{ billDate: { sort: dir, nulls: 'last' } }, { createdAt: dir }],
        take,
        skip: (page - 1) * take,
        select: {
          id: true, status: true, kind: true, path: true, vendorName: true, vendorGstin: true, billNo: true, billDate: true, grandTotal: true, createdAt: true,
          duplicateOfId: true, pages: true, orderId: true, siteId: true, districtId: true,
          file: { select: { id: true, originalName: true, status: true, progress: true } },
        },
      }),
      this.prisma.bill.count({ where }),
    ]);
    // files still being read have no bill yet: show them as placeholders
    const pendingFiles = page === 1 && (!q.status || q.status.includes('EXTRACTING') || q.status.includes('UPLOADED'))
      ? await this.prisma.sourceFile.findMany({
          where: { ...districtWhere(u), status: { in: ['UPLOADED', 'EXTRACTING'] }, ...(q.fileId ? { id: q.fileId } : {}), ...(q.mine === '1' ? { uploadedById: u.id } : {}) },
          select: { id: true, originalName: true, status: true, progress: true, createdAt: true, siteId: true, kind: true },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    const siteIds = [...new Set([...rows.map((r) => r.siteId), ...pendingFiles.map((f) => f.siteId)])];
    const sites = await this.prisma.site.findMany({ where: { id: { in: siteIds } }, select: { id: true, name: true } });
    const siteName = new Map(sites.map((s) => [s.id, s.name]));
    return {
      total,
      page,
      pageSize: take,
      rows: rows.map((r) => ({ ...r, site: siteName.get(r.siteId) ?? '' })),
      pendingFiles: pendingFiles.map((f) => ({ ...f, site: siteName.get(f.siteId) ?? '' })),
    };
  }

  @Get(':id')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const b = await this.load(u, id);
    const [file, site, district, entity, logs, s, dupOf, vendor] = await Promise.all([
      this.prisma.sourceFile.findUnique({ where: { id: b.fileId }, select: { id: true, originalName: true, mime: true, sha256: true, pageCount: true, note: true, status: true, error: true } }),
      this.prisma.site.findUnique({ where: { id: b.siteId } }),
      this.prisma.district.findUnique({ where: { id: b.districtId }, select: { id: true, name: true, code: true, stateCode: true } }),
      this.prisma.entity.findUnique({ where: { id: b.entityId }, select: { id: true, name: true, shortCode: true } }),
      this.prisma.extractionLog.findMany({ where: { billId: id }, orderBy: { createdAt: 'asc' } }),
      this.settings.extraction(),
      b.duplicateOfId ? this.prisma.bill.findUnique({ where: { id: b.duplicateOfId }, select: { id: true, billNo: true, status: true, createdAt: true, vendorName: true } }) : null,
      b.vendorId ? this.prisma.vendor.findUnique({ where: { id: b.vendorId } }) : null,
    ]);
    const knownVendor = !vendor && b.vendorGstin ? await this.prisma.vendor.findUnique({ where: { gstin: b.vendorGstin } }) : vendor;
    return {
      ...b,
      file,
      site,
      district,
      entity,
      vendor: knownVendor,
      logs,
      duplicateOf: dupOf,
      confidenceThreshold: s.confidenceThreshold,
      tolerance: s.tolerance,
      aiAvailable: s.aiEnabled && aiAvailable(),
      canEdit: this.canEdit(u, b),
      // the date alone may be corrected by Admins and Viewers at any stage
      canEditDate: u.role !== 'STAFF' || b.createdById === u.id,
    };
  }

  /** Auto-save of the review form. Keeps the original extraction untouched. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put(':id')
  async save(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { data: any; siteId?: string }) {
    const b = await this.load(u, id);
    this.assertEditable(u, b);
    const data = sanitizeBillData(body.data);
    const old = b.data as any as BillData;
    const changes = old ? diffCorrections(old, data) : [];
    const t = totalsOf(data);
    let siteId = b.siteId;
    if (body.siteId && body.siteId !== b.siteId) {
      const site = await this.prisma.site.findUnique({ where: { id: body.siteId } });
      if (!site || site.districtId !== b.districtId) throw fail.bad('The site does not belong to this district.');
      siteId = site.id;
    }
    const updated = await this.prisma.bill.update({
      where: { id },
      data: {
        data: data as any,
        siteId,
        vendorName: data.header.vendorName,
        vendorGstin: data.header.vendorGstin,
        billNo: data.header.billNo,
        billDate: data.header.billDate ? new Date(data.header.billDate) : null,
        grandTotal: data.lines.length ? new Prisma.Decimal(t.grandTotal) : null,
        status: b.status === 'FAILED' ? 'NEEDS_REVIEW' : b.status,
      },
      select: { id: true, status: true, updatedAt: true },
    });
    if (changes.length) await this.audit.log(u, 'EDIT', 'Bill', id, { changes: changes.map((c) => ({ field: c.field, value: c.extracted })) }, { changes: changes.map((c) => ({ field: c.field, value: c.corrected })) });
    return { ...updated, totals: t };
  }

  /**
   * Correct only the date of a bill or store quotation, at any stage (an order made or approved included).
   * Admins and Viewers may do this. A bill's order and its workbook rows take the new date too.
   */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER')
  @Put(':id/date')
  async setDate(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { billDate?: string | null }) {
    const b = await this.load(u, id);
    if (u.role === 'STAFF' && b.createdById !== u.id) throw fail.forbidden('You can change dates only on bills you uploaded.');
    const v = body?.billDate;
    if (v != null && v !== '' && (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(+new Date(v)))) throw fail.bad('The date is not a valid date.');
    const iso = v ? v : null;
    const billDate = iso ? new Date(iso) : null;
    const before = b.billDate ? b.billDate.toISOString().slice(0, 10) : null;
    const order = b.kind === 'BILL' && b.orderId ? await this.prisma.order.findUnique({ where: { id: b.orderId } }) : null;
    if (order?.status === 'CANCELLED') throw fail.bad('The order for this bill is cancelled.');
    await this.prisma.$transaction(async (tx) => {
      const d = (b.data ?? null) as any;
      await tx.bill.update({ where: { id }, data: { billDate, ...(d?.header ? { data: { ...d, header: { ...d.header, billDate: iso } } } : {}) } });
      if (order) {
        const c = (order.content ?? {}) as any;
        const saved = await tx.order.update({ where: { id: order.id }, data: { billDate, content: { ...c, bill: c.bill ? { ...c.bill, date: iso } : c.bill } } });
        if (saved.status === 'APPROVED') await tx.workbookEntry.updateMany({ where: { orderId: order.id }, data: { date: saved.billDate ?? saved.docDate } });
      }
      await this.audit.log(u, 'EDIT_DATES', 'Bill', id, { billDate: before }, { billDate: iso }, tx);
    });
    return { ok: true, billDate: iso };
  }

  /** "Looks good": mark reviewed, record corrections for the learning loop. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/review')
  async review(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { data?: any; confirmDuplicate?: boolean }) {
    if (body.data) await this.save(u, id, { data: body.data });
    const b = await this.load(u, id);
    this.assertEditable(u, b);
    const data = b.data as any as BillData;
    const missing: string[] = [];
    if (!data.header.vendorName) missing.push('vendor name');
    if (!data.header.billNo) missing.push('bill number');
    if (!data.header.billDate) missing.push('bill date');
    if (!data.lines.length) missing.push('at least one item line');
    if (data.lines.some((l) => !l.description)) missing.push('a description on every line');
    if (missing.length) throw fail.bad(`Please fill in ${missing.join(', ')}.`, 'The highlighted fields are required before the bill can be marked as checked.');

    const t = totalsOf(data);
    const dup = await this.pipeline.findDuplicate(data.header.vendorGstin, data.header.billNo, data.header.billDate ? new Date(data.header.billDate) : null, t.grandTotal, id);
    // ask only once: not again for a bill already saved, nor when the other copy was already kept as its own bill
    const settled = !!dup && (b.status === 'REVIEWED' || b.status === 'PO_CREATED' || (dup.duplicateOfId === id && (dup.status === 'REVIEWED' || dup.status === 'PO_CREATED')));
    if (dup && !body.confirmDuplicate && !settled) {
      throw new ConflictException({
        message: `The same bill (${dup.billNo}) was already uploaded on ${dup.createdAt.toLocaleDateString('en-IN')}.`,
        fix: 'Open that bill and carry on there, or save this one too if it really is a separate bill.',
        duplicateOf: { id: dup.id, billNo: dup.billNo, status: dup.status },
      });
    }

    const orig = b.extraction as any as ExtractedBill | null;
    const corrections = orig ? diffCorrections(orig, data) : [];
    const vendorKey = vendorKeyOf(data);
    await this.prisma.$transaction(async (tx) => {
      await tx.bill.update({
        where: { id },
        data: { status: 'REVIEWED', reviewedById: u.id, reviewedAt: new Date(), duplicateOfId: dup?.id ?? null, grandTotal: new Prisma.Decimal(t.grandTotal) },
      });
      if (corrections.length && vendorKey && b.status !== 'REVIEWED') {
        await tx.vendorCorrection.createMany({
          data: corrections.map((c) => ({ vendorKey, billId: id, field: c.field, extracted: c.extracted, corrected: c.corrected, path: b.path, userId: u.id })),
        });
        if (data.header.vendorGstin) {
          const v = await tx.vendor.findUnique({ where: { gstin: data.header.vendorGstin } });
          if (v) await tx.vendor.update({ where: { id: v.id }, data: { hints: mergeHints((v.hints as VendorHints) ?? {}, corrections) as any } });
        }
      }
      await this.audit.log(u, 'REVIEW', 'Bill', id, { status: b.status }, { status: 'REVIEWED', corrections: corrections.length, grandTotal: t.grandTotal }, tx);
    });
    const vendor = data.header.vendorGstin ? await this.prisma.vendor.findUnique({ where: { gstin: data.header.vendorGstin } }) : null;
    return {
      ok: true,
      corrections: corrections.length,
      // suggest creating a vendor master record from the bill
      suggestVendor: !vendor && data.header.vendorName ? { name: data.header.vendorName, gstin: data.header.vendorGstin, address: data.header.vendorAddress, phone: (data.header as any).vendorPhone } : null,
    };
  }

  /** Back to "needs review" (only while no order was made from it). */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/reopen')
  async reopen(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const b = await this.load(u, id);
    this.assertEditable(u, b);
    await this.prisma.bill.update({ where: { id }, data: { status: 'NEEDS_REVIEW' } });
    await this.audit.log(u, 'REOPEN', 'Bill', id, { status: b.status }, { status: 'NEEDS_REVIEW' });
    return { ok: true };
  }

  /** Link the bill to a vendor master record (after creating or choosing it). */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/vendor')
  async setVendor(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { vendorId: string }) {
    const b = await this.load(u, id);
    const v = await this.prisma.vendor.findUnique({ where: { id: body.vendorId } });
    if (!v) throw fail.notFound('The vendor');
    await this.prisma.bill.update({ where: { id }, data: { vendorId: v.id } });
    await this.audit.log(u, 'EDIT', 'Bill', id, { vendorId: b.vendorId }, { vendorId: v.id });
    return { ok: true };
  }

  /** Ask the AI model to read this bill again (when rules got it wrong). Replaces the working data; the original extraction is kept. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/read-again')
  async readAgain(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const b = await this.load(u, id);
    this.assertEditable(u, b);
    const s = await this.settings.extraction();
    if (!s.aiEnabled || !aiAvailable()) throw fail.bad('The AI reader is switched off.', 'An admin can switch it on in Settings > Extraction.');
    const file = await this.prisma.sourceFile.findUniqueOrThrow({ where: { id: b.fileId } });
    const t0 = Date.now();
    const images = [];
    for (const p of b.pages) images.push({ page: p, png: await this.pipeline.pageImage(file, null, p) });
    const vendor = b.vendorGstin ? await this.prisma.vendor.findUnique({ where: { gstin: b.vendorGstin } }) : null;
    const r = await extractWithGemini(images, hintsForPrompt(vendor?.hints as VendorHints));
    const district = await this.prisma.district.findUnique({ where: { id: b.districtId } });
    const gate = validateExtraction(r.bill, { tolerance: s.tolerance, supplyStateCode: district?.stateCode });
    await this.prisma.extractionLog.create({
      data: { fileId: b.fileId, billId: id, path: 'AI', success: gate.ok, gateOk: gate.ok, durationMs: Date.now() - t0, inputTokens: r.inputTokens, outputTokens: r.outputTokens, detail: { manual: true, problems: gate.problems } as any },
    });
    const data = { ...r.bill, supplyType: (b.data as any)?.supplyType ?? 'INTRA', overrides: {} };
    await this.prisma.bill.update({
      where: { id },
      data: { data: data as any, gate: gate as any, path: gate.ok ? 'AI' : 'MANUAL', vendorName: r.bill.header.vendorName, vendorGstin: r.bill.header.vendorGstin, billNo: r.bill.header.billNo, extraction: (b.extraction ?? r.bill) as any },
    });
    await this.audit.log(u, 'READ_AGAIN', 'Bill', id, null, { path: 'AI', gateOk: gate.ok });
    return { ok: true, gate };
  }

  private canEdit(u: AuthUser, b: { createdById: string; status: BillStatus }) {
    if (u.role === 'VIEWER') return false;
    if (b.status === 'PO_CREATED') return false;
    return isAdmin(u) || b.createdById === u.id;
  }

  private assertEditable(u: AuthUser, b: { createdById: string; status: BillStatus }) {
    if (b.status === 'PO_CREATED') throw fail.conflict('An order was already created from this bill.', 'Edit the order instead, or ask an admin to amend it.');
    if (!this.canEdit(u, b)) throw fail.forbidden('You can edit only bills you uploaded.', 'Ask an admin to make the change.');
  }

  private async load(u: AuthUser, id: string) {
    const b = await this.prisma.bill.findUnique({ where: { id } });
    if (!b) throw fail.notFound('The bill');
    assertDistrict(u, b.districtId);
    return b;
  }
}
