import { Body, Controller, Delete, Get, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { DocType, OrderStatus, Prisma } from '@prisma/client';
import { applyPfTerm, copyLines, draftRef, fyRange, fyStart, OrderContent, quotationGateOk, toLocalIso } from '@pow/core';
import { estimateDateOf, ratesLabel } from '../purchase-file/estimate.controller';
import { displayDate } from '@pow/core';
import { randomBytes } from 'crypto';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser, Public, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { contentTotals, dec, DocumentsService } from '../documents/documents.service';
import { fileSections, printChoices, sanitizeOrderContent } from '../documents/sanitize';
import { NotificationsService } from '../notifications/notifications';
import { NumberingService } from '../numbering/numbering.service';
import { SettingsService } from '../masters/settings.service';
import { sha256, StorageService } from '../storage/storage.service';
import { DEFAULT_TEMPLATE_CONFIG } from '../templates/default-template';
import { replaceWorkbook, reverseWorkbook, workbookRows } from './workbook-sync';

const PAGE = 30;
/** A calendar date stored as @db.Date (midnight UTC) as yyyy-mm-dd. */
const toLocalIsoDay = (d: Date) => d.toISOString().slice(0, 10);

/** List order: by number (the usual), or by order date, oldest or newest first. */
function orderSort(sort?: string): Prisma.OrderOrderByWithRelationInput[] {
  if (sort === 'date-asc') return [{ docDate: 'asc' }, { seqId: 'asc' }];
  if (sort === 'date-desc') return [{ docDate: 'desc' }, { seqId: 'desc' }];
  return [{ type: 'asc' }, { numberSeq: { sort: 'asc', nulls: 'last' } }, { seqId: 'asc' }];
}
const EDITABLE: OrderStatus[] = ['DRAFT', 'PENDING_APPROVAL'];

/** Addresses from the site's first-time setup, copied onto each new order (edited per order afterwards). */
export function siteAddresses(
  site: { name: string; address: string | null; billingName: string | null; billingAddress: string | null; billingGstin: string | null; billAddress: string | null },
  entity: { name: string; address: string | null; gstin: string | null },
) {
  return {
    billTo: { name: site.billingName || entity.name, address: site.billingAddress || entity.address, gstin: site.billingGstin || entity.gstin, sendBillsTo: site.billAddress },
    deliverTo: site.address ? `${site.name}\n${site.address}` : site.name,
  };
}

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private prisma: PrismaService,
    private docs: DocumentsService,
    private numbering: NumberingService,
    private audit: AuditService,
    private notify: NotificationsService,
    private storage: StorageService,
    private settings: SettingsService,
  ) {}

  private async load(u: AuthUser, id: string) {
    const o = await this.prisma.order.findUnique({ where: { id } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    return o;
  }

  /**
   * What the PO's reference line can point at: the store's own uploaded quotations (as printed) first, then the
   * purchase's internal estimates, newest first. Each carries the document's own date.
   */
  private async referenceOptions(orderId: string | null, billId: string | null, vendorId: string | null) {
    const [quotes, estimates] = await Promise.all([
      billId ? this.prisma.bill.findMany({ where: { forBillId: billId, kind: 'QUOTATION', status: { in: ['REVIEWED', 'PO_CREATED'] } }, orderBy: { createdAt: 'desc' } }) : [],
      this.prisma.estimate.findMany({ where: { OR: [...(orderId ? [{ orderId }] : []), ...(billId ? [{ billId }] : [])] }, orderBy: { createdAt: 'desc' } }),
    ]);
    const sameStoreFirst = [...quotes].sort((a, b) => Number(b.vendorId === vendorId && !!vendorId) - Number(a.vendorId === vendorId && !!vendorId));
    return [
      ...sameStoreFirst.map((q) => ({
        kind: 'QUOTATION' as const,
        label: `Quotation ${q.billNo ?? ''} · ${q.vendorName ?? 'store'}${q.billDate ? ` · ${displayDate(toLocalIso(q.billDate))}` : ''}`,
        text: `With reference to your quotation${q.billNo ? ` no. ${q.billNo}` : ''}`,
        date: q.billDate ? toLocalIso(q.billDate) : null,
      })),
      ...estimates.map((e) => ({
        kind: 'ESTIMATE' as const,
        label: `Quotation ${e.number ?? ''} · ${ratesLabel(e.content as any)} · ${displayDate(estimateDateOf(e))}`,
        text: `With reference to quotation ${e.number ?? ''}`.trim(),
        date: estimateDateOf(e),
      })),
    ];
  }

  /** Admins edit every order that is not cancelled, approved ones included (the number stays; the workbook follows). */
  private canEdit(u: AuthUser, o: { status: OrderStatus; createdById: string }) {
    if (u.role === 'VIEWER') return false;
    if (o.status === 'APPROVED') return isAdmin(u);
    if (!EDITABLE.includes(o.status)) return false;
    return isAdmin(u) || o.createdById === u.id;
  }

  /** Dates (indent, bill, quotation reference) may be corrected by Admins and Viewers at any stage, even after approval. */
  private canEditDates(u: AuthUser, o: { status: OrderStatus; createdById: string }) {
    if (o.status === 'CANCELLED') return false;
    return isAdmin(u) || u.role === 'VIEWER' || this.canEdit(u, o);
  }

  /**
   * The bill date of each line, keyed by the bill number the line came from (billRef). Bills of one store
   * combined into one purchase each keep their own date; '' is the date for lines with no bill number.
   */
  private async lineDates(o: { billId: string | null; billDate: Date | null }): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (o.billDate) out[''] = toLocalIsoDay(o.billDate);
    if (!o.billId) return out;
    const b = await this.prisma.bill.findUnique({ where: { id: o.billId }, select: { billNo: true, billDate: true, data: true } });
    if (b?.billDate && !out['']) out[''] = toLocalIsoDay(b.billDate);
    if (b?.billNo && out['']) out[b.billNo] = out[''];
    const parts = ((b?.data as any)?.parts ?? []) as { billNo?: string | null; billDate?: string | null }[];
    parts.forEach((p, i) => {
      if (p?.billDate && /^\d{4}-\d{2}-\d{2}$/.test(p.billDate)) out[p.billNo ?? `bill ${i + 1}`] = p.billDate;
    });
    return out;
  }

  /** Purchase quotation state for a bill: the gate before a PO/WO. */
  private async gateFor(billId: string, noQuotationReason?: string | null) {
    const [vendorQuotations, entityQuotations, internalEstimates] = await Promise.all([
      this.prisma.bill.count({ where: { forBillId: billId, kind: 'QUOTATION', status: { in: ['REVIEWED', 'PO_CREATED'] } } }),
      this.prisma.quotation.count({ where: { billId, status: 'ISSUED' } }),
      this.prisma.estimate.count({ where: { billId } }),
    ]);
    return { vendorQuotations, entityQuotations, internalEstimates, noQuotationReason, ok: quotationGateOk({ vendorQuotations, entityQuotations, internalEstimates, noQuotationReason }) };
  }

  @Get()
  async list(
    @CurrentUser() u: AuthUser,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('siteId') siteId?: string,
    @Query('fy') fy?: string,
    @Query('q') q?: string,
    @Query('page') pageQ?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
  ) {
    const page = Math.max(1, Number(pageQ) || 1);
    const where: Prisma.OrderWhereInput = { ...(districtWhere(u) as any) };
    if (status) where.status = { in: status.split(',') as OrderStatus[] };
    if (type === 'PO' || type === 'WO') where.type = type;
    if (siteId) where.siteId = siteId;
    const start = fy ? fyStart(fy) : null;
    if (start) {
      const r = fyRange(start);
      where.docDate = { gte: new Date(`${r.from}T00:00:00+05:30`), lte: new Date(`${r.to}T23:59:59+05:30`) };
    }
    // order date range, inside the chosen year
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if ((from && iso.test(from)) || (to && iso.test(to))) {
      const range: Prisma.DateTimeFilter = { ...((where.docDate as Prisma.DateTimeFilter) ?? {}) };
      if (from && iso.test(from)) {
        const f = new Date(`${from}T00:00:00+05:30`);
        if (!range.gte || f > (range.gte as Date)) range.gte = f;
      }
      if (to && iso.test(to)) {
        const t = new Date(`${to}T23:59:59+05:30`);
        if (!range.lte || t < (range.lte as Date)) range.lte = t;
      }
      where.docDate = range;
    }
    if (q?.trim()) {
      const s = q.trim();
      where.OR = [{ number: { contains: s, mode: 'insensitive' } }, { content: { path: ['vendor', 'name'], string_contains: s } }];
      if (/^DRAFT-?\d+$/i.test(s)) where.OR.push({ seqId: Number(s.replace(/\D/g, '')) });
    }
    const [total, rows] = await Promise.all([
      this.prisma.order.count({ where }),
      // numbered orders in number order (01, 02, 03 …), then drafts in the order they were made
      this.prisma.order.findMany({ where, orderBy: orderSort(sort), skip: (page - 1) * PAGE, take: PAGE }),
    ]);
    const sites = new Map((await this.prisma.site.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.siteId))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return {
      total,
      page,
      pageSize: PAGE,
      rows: rows.map(({ content, ...o }) => ({
        ...o,
        draftRef: draftRef(o.seqId),
        vendorName: (content as any)?.vendor?.name ?? null,
        site: sites.get(o.siteId) ?? '',
        lineCount: ((content as any)?.lines ?? []).length,
      })),
    };
  }

  /**
   * The Orders page: for one financial year, each site with its count of completed (approved) POs and WOs,
   * and of orders still open (draft or waiting).
   */
  @Get('by-site')
  async bySite(@CurrentUser() u: AuthUser, @Query('fy') fy?: string) {
    const where: Prisma.OrderWhereInput = { ...(districtWhere(u) as any) };
    const start = fy ? fyStart(fy) : null;
    if (start) {
      const r = fyRange(start);
      where.docDate = { gte: new Date(`${r.from}T00:00:00+05:30`), lte: new Date(`${r.to}T23:59:59+05:30`) };
    }
    const groups = await this.prisma.order.groupBy({ by: ['siteId', 'type', 'status'], where, _count: { _all: true }, _sum: { grandTotal: true } });
    const siteIds = [...new Set(groups.map((g) => g.siteId))];
    const sites = await this.prisma.site.findMany({ where: { id: { in: siteIds } }, select: { id: true, name: true, code: true, district: { select: { name: true } } } });
    return sites
      .map((s) => {
        const mine = groups.filter((g) => g.siteId === s.id);
        const n = (f: (g: (typeof mine)[number]) => boolean) => mine.filter(f).reduce((a, g) => a + g._count._all, 0);
        return {
          siteId: s.id,
          site: s.name,
          code: s.code,
          district: s.district.name,
          po: n((g) => g.type === 'PO' && g.status === 'APPROVED'),
          wo: n((g) => g.type === 'WO' && g.status === 'APPROVED'),
          open: n((g) => g.status === 'DRAFT' || g.status === 'PENDING_APPROVAL'),
          total: mine.filter((g) => g.status === 'APPROVED').reduce((a, g) => a + Number(g._sum.grandTotal ?? 0), 0),
        };
      })
      .sort((a, b) => a.site.localeCompare(b.site));
  }

  @Get(':id')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o = await this.load(u, id);
    const [site, district, entity, bill, revisions, attachments, quotations, createdBy, approvedBy] = await Promise.all([
      this.prisma.site.findUnique({ where: { id: o.siteId } }),
      this.prisma.district.findUnique({ where: { id: o.districtId }, select: { id: true, name: true, code: true, stateCode: true } }),
      this.prisma.entity.findUnique({ where: { id: o.entityId }, select: { id: true, name: true, shortCode: true } }),
      o.billId ? this.prisma.bill.findUnique({ where: { id: o.billId }, select: { id: true, billNo: true, billDate: true, vendorName: true, grandTotal: true, fileId: true, pages: true } }) : null,
      this.prisma.orderRevision.findMany({ where: { orderId: id }, orderBy: { revision: 'asc' }, select: { revision: true, reason: true, grandTotal: true, createdAt: true, byId: true } }),
      this.prisma.attachment.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } }),
      o.billId ? this.prisma.quotation.findMany({ where: { billId: o.billId }, select: { id: true, number: true, status: true, grandTotal: true } }) : [],
      this.prisma.user.findUnique({ where: { id: o.createdById }, select: { name: true } }),
      o.approvedById ? this.prisma.user.findUnique({ where: { id: o.approvedById }, select: { name: true } }) : null,
    ]);
    const templates = await this.prisma.headerTemplate.findMany({ where: { entityId: o.entityId, active: true }, select: { id: true, name: true, isDefault: true } });
    const referenceOptions = await this.referenceOptions(o.id, o.billId, o.vendorId);
    // numbers go in PO-date order: older orders of the same site and type that still have no number
    const olderWaiting = !o.number
      ? await this.prisma.order.findMany({
          where: { siteId: o.siteId, type: o.type, number: null, status: { in: ['DRAFT', 'PENDING_APPROVAL'] }, id: { not: o.id }, docDate: { lt: o.docDate } },
          orderBy: { docDate: 'asc' },
          take: 5,
          select: { id: true, seqId: true, docDate: true, status: true },
        })
      : [];
    const [estimateRows, workbookRows] = await Promise.all([
      this.prisma.estimate.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' }, select: { id: true, number: true, title: true, grandTotal: true, createdAt: true, content: true } }),
      this.prisma.workbookEntry.count({ where: { orderId: id } }),
    ]);
    const tv = o.templateVersionId ? await this.prisma.templateVersion.findUnique({ where: { id: o.templateVersionId }, select: { templateId: true, version: true } }) : null;
    // the approver's note when a draft was sent back (until it is sent again)
    const lastTurn = o.status === 'DRAFT' ? await this.prisma.auditLog.findFirst({ where: { entityType: 'Order', entityId: id, action: { in: ['RETURN', 'SUBMIT'] } }, orderBy: { at: 'desc' } }) : null;
    const returnReason = lastTurn?.action === 'RETURN' ? ((lastTurn.newValue as any)?.reason ?? null) : null;
    const printDefaults = (({ gst, totals }) => ({ gst, totals }))((await this.docs.pdfFields()).order as any);
    return {
      returnReason,
      printDefaults,
      ...o,
      draftRef: draftRef(o.seqId),
      site,
      district,
      entity,
      bill,
      revisions,
      attachments,
      quotations,
      templates,
      template: tv,
      estimates: estimateRows.map(({ content, ...x }) => ({ ...x, rates: ratesLabel(content as any) })),
      referenceOptions,
      olderWaiting: olderWaiting.map((x) => ({ id: x.id, draftRef: draftRef(x.seqId), docDate: x.docDate, status: x.status })),
      workbookRows,
      createdByName: createdBy?.name,
      approvedByName: approvedBy?.name,
      totals: contentTotals(o.content as any),
      canEdit: this.canEdit(u, o),
      canEditDates: this.canEditDates(u, o),
      canEditOrderDate: isAdmin(u) && o.status !== 'CANCELLED',
      canArrangeFile: isAdmin(u) && o.status !== 'CANCELLED',
      canApprove: isAdmin(u) && o.status === 'PENDING_APPROVAL',
      // approved orders are edited directly now; the old "amend with a reason" stays only for old clients
      canAmend: false,
      canCancel: isAdmin(u) && o.status !== 'CANCELLED',
      // approved orders are never deleted; a draft (or one waiting for approval) can be thrown away
      canDiscard: EDITABLE.includes(o.status) && u.role !== 'VIEWER' && (isAdmin(u) || o.createdById === u.id),
      canEditNumber: isAdmin(u) && !!o.number && o.status !== 'CANCELLED',
      billDateLocked: !!o.billId,
      lineDates: await this.lineDates(o),
    };
  }

  /** One tap from a checked bill: header, vendor, site, lines and taxes carried over. Needs the quotation step first. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('from-bill')
  async fromBill(@CurrentUser() u: AuthUser, @Body() body: { billId: string; type?: 'PO' | 'WO'; templateId?: string }) {
    const bill = await this.prisma.bill.findUnique({ where: { id: body.billId } });
    if (!bill) throw fail.notFound('The bill');
    assertDistrict(u, bill.districtId);
    if (bill.kind !== 'BILL') throw fail.bad('An order is created from a vendor bill, not from a quotation.');
    if (bill.status !== 'REVIEWED') {
      if (bill.status === 'PO_CREATED' && bill.orderId) throw fail.conflict('An order already exists for this bill.', 'Open the existing order from the purchase.');
      throw fail.bad('Check and save the bill first.', 'Open the bill, check the fields and tap "Looks good — save bill".');
    }
    const gate = await this.gateFor(bill.id, bill.noQuotationReason);
    if (!gate.ok)
      throw fail.conflict('Make the quotation first.', 'Tap "Make quotation" on this purchase, or attach a store quotation, or write why there is none.');
    const type: DocType = body.type === 'WO' || (!body.type && bill.orderType === 'WO') ? 'WO' : 'PO';
    const [site, entity] = await Promise.all([
      this.prisma.site.findUniqueOrThrow({ where: { id: bill.siteId } }),
      this.prisma.entity.findUniqueOrThrow({ where: { id: bill.entityId } }),
    ]);
    const tpl = await this.docs.templateFor(bill.entityId, body.templateId);
    const d = (bill.data ?? {}) as any;
    const h = d.header ?? {};
    const vendor = bill.vendorId ? await this.prisma.vendor.findUnique({ where: { id: bill.vendorId } }) : null;
    const lines = copyLines(d.lines ?? []).map((l, i) => ({ ...l, amountOverride: d.lines?.[i]?.amountOverride }));
    const ref = (await this.referenceOptions(null, bill.id, bill.vendorId))[0] ?? null;
    const content: OrderContent = {
      title: type === 'WO' ? 'WORK ORDER' : 'PURCHASE ORDER',
      header: { orgName: tpl.config.orgName || entity.name, trustLine: tpl.config.trustLine ?? entity.trustLine },
      vendor: {
        name: vendor?.name ?? h.vendorName ?? bill.vendorName ?? '',
        address: vendor?.address ?? h.vendorAddress ?? null,
        gstin: vendor?.gstin ?? h.vendorGstin ?? null,
        phone: vendor?.phone ?? h.vendorPhone ?? null,
        email: vendor?.email ?? null,
      },
      // the reference line points at the purchase's own estimate or store quotation, with that document's date
      referenceText: ref?.text ?? null,
      referenceDate: ref?.date ?? null,
      indentNo: null,
      indentDate: bill.billDate ? toLocalIso(new Date(new Date(bill.billDate).getTime() - 7 * 24 * 60 * 60 * 1000)) : null,
      siteName: site.name,
      ...siteAddresses(site, entity),
      subject: null,
      lines,
      charges: d.charges ?? [],
      supplyType: d.supplyType,
      overrides: Object.fromEntries(Object.entries(d.overrides ?? {}).filter(([k]) => !k.startsWith('lines.'))) as any,
      amountInWords: null,
      roundToRupee: d.roundToRupee !== false,
      terms: tpl.config.terms?.length ? tpl.config.terms : DEFAULT_TEMPLATE_CONFIG.terms,
      period: null,
      notes: null,
      signatory: { label: tpl.config.signatoryLabel, name: tpl.config.signatoryName ?? entity.signatory, designation: null },
      bill: { no: bill.billNo, date: bill.billDate ? toLocalIso(bill.billDate) : null, vendorName: bill.vendorName },
    };
    // freight / L & F / loading / transport charge on the bill: "PACKING & FORWARDING : Included"
    applyPfTerm(content, await this.settings.pfKeywords());
    const t = contentTotals(content);
    const now = new Date();
    const order = await this.prisma.$transaction(async (tx) => {
      // claim the bill first: a double tap or two people at once must not make two orders (the row lock makes the second wait, then find it taken)
      const claimed = await tx.bill.updateMany({ where: { id: bill.id, status: 'REVIEWED' }, data: { status: 'PO_CREATED' } });
      if (!claimed.count) throw fail.conflict('An order already exists for this bill.', 'Open the existing order from the purchase.');
      const orderDate = bill.billDate ? new Date(new Date(bill.billDate).getTime() - 24 * 60 * 60 * 1000) : now;
      content.indentNo = await this.allocateIndent(tx, bill.entityId, bill.districtId, bill.siteId, orderDate);
      const o = await tx.order.create({
        data: {
          type,
          entityId: bill.entityId,
          districtId: bill.districtId,
          siteId: bill.siteId,
          vendorId: bill.vendorId,
          billId: bill.id,
          templateVersionId: tpl.versionId,
          docDate: bill.billDate ? new Date(new Date(bill.billDate).getTime() - 24 * 60 * 60 * 1000) : now,
          billDate: bill.billDate,
          content: content as any,
          taxable: dec(t.taxable),
          totalTax: dec(t.totalTax),
          grandTotal: dec(t.grandTotal),
          noQuotationReason: gate.vendorQuotations + gate.entityQuotations > 0 ? null : bill.noQuotationReason,
          createdById: u.id,
        },
      });
      await tx.bill.update({ where: { id: bill.id }, data: { status: 'PO_CREATED', orderId: o.id } });
      await tx.quotation.updateMany({ where: { billId: bill.id }, data: { orderId: o.id } });
      await tx.estimate.updateMany({ where: { billId: bill.id, orderId: null }, data: { orderId: o.id } });
      await this.audit.log(u, 'CREATE', 'Order', o.id, null, { type, billId: bill.id, grandTotal: t.grandTotal, draftRef: draftRef(o.seqId) }, tx);
      return o;
    });
    return { id: order.id, draftRef: draftRef(order.seqId) };
  }

  /** Create an order without a bill (still every field editable). */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post()
  async create(@CurrentUser() u: AuthUser, @Body() body: { type: 'PO' | 'WO'; siteId: string; templateId?: string; noQuotationReason?: string }) {
    const site = await this.prisma.site.findUnique({ where: { id: body.siteId }, include: { district: true } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const type: DocType = body.type === 'WO' ? 'WO' : 'PO';
    const entity = await this.prisma.entity.findUniqueOrThrow({ where: { id: site.district.entityId } });
    const tpl = await this.docs.templateFor(entity.id, body.templateId);
    const content: OrderContent = {
      title: type === 'WO' ? 'WORK ORDER' : 'PURCHASE ORDER',
      header: { orgName: tpl.config.orgName || entity.name, trustLine: tpl.config.trustLine ?? entity.trustLine },
      vendor: { name: '' },
      lines: [],
      charges: [],
      terms: tpl.config.terms?.length ? tpl.config.terms : DEFAULT_TEMPLATE_CONFIG.terms,
      siteName: site.name,
      ...siteAddresses(site, entity),
      signatory: { label: tpl.config.signatoryLabel, name: tpl.config.signatoryName ?? entity.signatory },
      bill: null,
    };
    const o = await this.prisma.$transaction(async (tx) => {
      content.indentNo = await this.allocateIndent(tx, entity.id, site.districtId, site.id, new Date());
      return tx.order.create({
        data: {
          type,
          entityId: entity.id,
          districtId: site.districtId,
          siteId: site.id,
          templateVersionId: tpl.versionId,
          content: content as any,
          noQuotationReason: body.noQuotationReason?.trim().slice(0, 500) || null,
          createdById: u.id,
        },
      });
    });
    await this.audit.log(u, 'CREATE', 'Order', o.id, null, { type, manual: true });
    return { id: o.id, draftRef: draftRef(o.seqId) };
  }

  /** Auto-save of the editor. The document date is never accepted from the client. */
  @Put(':id')
  async update(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Body() body: { content: any; templateId?: string; billDate?: string | null; noQuotationReason?: string | null; vendorId?: string | null },
  ) {
    const o = await this.load(u, id);
    if (!this.canEdit(u, o)) {
      if (o.status === 'APPROVED') throw fail.forbidden('This order is approved.', 'An Admin can change it.');
      throw fail.forbidden('You can edit only your own draft orders.');
    }
    const prev = o.content as unknown as OrderContent;
    const content = sanitizeOrderContent(body.content, prev);
    applyPfTerm(content, await this.settings.pfKeywords());
    let billDate = o.billDate;
    if (!o.billId && body.billDate !== undefined) {
      billDate = body.billDate ? new Date(body.billDate) : null;
      if (billDate && isNaN(+billDate)) throw fail.bad('The bill date is not a valid date.');
      content.bill = { ...(content.bill ?? {}), date: body.billDate || null };
    }
    let templateVersionId = o.templateVersionId;
    if (body.templateId) templateVersionId = (await this.docs.templateFor(o.entityId, body.templateId)).versionId;
    const t = contentTotals(content);
    // a staff edit of an order waiting for approval sends it back to draft
    const status: OrderStatus = o.status === 'PENDING_APPROVAL' && !isAdmin(u) ? 'DRAFT' : o.status;
    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.order.update({
        where: { id },
        data: {
          content: content as any,
          templateVersionId,
          billDate,
          taxable: dec(t.taxable),
          totalTax: dec(t.totalTax),
          grandTotal: dec(t.grandTotal),
          status,
          vendorId: body.vendorId !== undefined ? body.vendorId : o.vendorId,
          noQuotationReason: body.noQuotationReason !== undefined ? body.noQuotationReason?.trim().slice(0, 500) || null : o.noQuotationReason,
        },
      });
      // an approved order: the workbook is rebuilt from the order as it now stands
      if (o.status === 'APPROVED') await this.syncWorkbook(tx, saved);
      return saved;
    });
    const changed = (Object.keys(content) as (keyof OrderContent)[]).filter((k) => JSON.stringify(content[k] ?? null) !== JSON.stringify((prev as any)?.[k] ?? null));
    if (o.status === 'APPROVED' && changed.length)
      await this.audit.log(u, 'EDIT_APPROVED', 'Order', id, { grandTotal: Number(o.grandTotal), content: Object.fromEntries(changed.map((k) => [k, (prev as any)?.[k] ?? null])) }, { grandTotal: t.grandTotal, content: Object.fromEntries(changed.map((k) => [k, content[k] ?? null])) });
    else if (Number(o.grandTotal) !== t.grandTotal || o.status !== status || o.templateVersionId !== templateVersionId)
      await this.audit.log(u, 'EDIT', 'Order', id, { grandTotal: Number(o.grandTotal), status: o.status }, { grandTotal: t.grandTotal, status });
    // terms come back: the P&F term may have been set from the charges, and the editor must show it
    return { ok: true, status: updated.status, totals: t, updatedAt: updated.updatedAt, terms: content.terms };
  }

  private async syncWorkbook(tx: Prisma.TransactionClient, o: { id: string; billId: string | null; entityId: string; districtId: string; siteId: string; vendorId: string | null; number: string | null; revision: number; billDate: Date | null; docDate: Date; content: Prisma.JsonValue }) {
    const bill = o.billId ? await tx.bill.findUnique({ where: { id: o.billId }, select: { billNo: true } }) : null;
    return replaceWorkbook(tx, o, o.content as unknown as OrderContent, o.billDate ?? o.docDate, bill?.billNo);
  }

  /**
   * Correct the dates of an order at any stage, approved included: indent date, bill date, quotation (reference)
   * date, and for Admins the PO/WO date. Viewers may use this and nothing else. The workbook follows.
   */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF', 'VIEWER')
  @Put(':id/dates')
  async setDates(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Body() body: { orderDate?: string; billDate?: string | null; indentDate?: string | null; referenceDate?: string | null },
  ) {
    const o = await this.load(u, id);
    if (!this.canEditDates(u, o)) throw fail.forbidden(o.status === 'CANCELLED' ? 'This order is cancelled.' : 'You cannot change the dates of this order.');
    const day = (v: unknown, label: string): string | null => {
      if (v === null || v === '') return null;
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(+new Date(v))) throw fail.bad(`The ${label} is not a valid date.`);
      return v;
    };
    const c = { ...((o.content ?? {}) as any) };
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    const data: Prisma.OrderUpdateInput = {};
    if (body.orderDate !== undefined) {
      if (!isAdmin(u)) throw fail.forbidden('Only an Admin can change the order date.');
      const d = day(body.orderDate, 'order date');
      if (!d) throw fail.bad('The order date cannot be empty.');
      before.orderDate = toLocalIso(o.docDate);
      after.orderDate = d;
      // midday in India, so the day never shifts with the time zone
      data.docDate = new Date(`${d}T12:00:00+05:30`);
    }
    let billDate = o.billDate;
    if (body.billDate !== undefined) {
      const d = day(body.billDate, 'bill date');
      before.billDate = o.billDate ? toLocalIso(o.billDate) : null;
      after.billDate = d;
      billDate = d ? new Date(d) : null;
      data.billDate = billDate;
      c.bill = c.bill ? { ...c.bill, date: d } : o.billId ? null : { date: d };
    }
    for (const k of ['indentDate', 'referenceDate'] as const) {
      if (body[k] === undefined) continue;
      before[k] = c[k] ?? null;
      after[k] = day(body[k], k === 'indentDate' ? 'indent date' : 'quotation date');
      c[k] = after[k];
    }
    if (!Object.keys(after).length) return { ok: true };
    data.content = c;
    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.order.update({ where: { id }, data });
      if (body.billDate !== undefined && o.billId) {
        const b = await tx.bill.findUnique({ where: { id: o.billId }, select: { data: true } });
        const bd = (b?.data ?? null) as any;
        await tx.bill.update({ where: { id: o.billId }, data: { billDate, ...(bd?.header ? { data: { ...bd, header: { ...bd.header, billDate: after.billDate } } } : {}) } });
      }
      if (saved.status === 'APPROVED') await tx.workbookEntry.updateMany({ where: { orderId: id }, data: { date: saved.billDate ?? saved.docDate } });
      await this.audit.log(u, 'EDIT_DATES', 'Order', id, before, after, tx);
      return saved;
    });
    return {
      ok: true,
      docDate: updated.docDate,
      billDate: updated.billDate ? toLocalIso(updated.billDate) : null,
      indentDate: (updated.content as any)?.indentDate ?? null,
      referenceDate: (updated.content as any)?.referenceDate ?? null,
    };
  }

  /** The order and visibility of the sections in this purchase's report (purchase file). Admins, at any stage. */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put(':id/file-sections')
  async setFileSections(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { sections?: unknown }) {
    const o = await this.load(u, id);
    if (o.status === 'CANCELLED') throw fail.bad('This order is cancelled.');
    const before = (o.content as any)?.fileSections ?? null;
    const sections = fileSections(body?.sections);
    await this.prisma.order.update({ where: { id }, data: { content: { ...((o.content as any) ?? {}), fileSections: sections } as any } });
    await this.audit.log(u, 'UPDATE', 'Order', id, { fileSections: before }, { fileSections: sections });
    return { sections };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/submit')
  async submit(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o = await this.load(u, id);
    if (o.status !== 'DRAFT') throw fail.bad('Only a draft can be sent for approval.');
    if (!this.canEdit(u, o)) throw fail.forbidden('You can send only your own drafts.');
    const c = o.content as unknown as OrderContent;
    const problems: string[] = [];
    if (!c.vendor?.name?.trim()) problems.push(o.type === 'WO' ? 'contractor name' : 'vendor name');
    if (!c.lines?.length) problems.push('at least one line');
    if (c.lines?.some((l) => !l.description?.trim())) problems.push('a description on every line');
    if (problems.length) throw fail.bad(`Missing: ${problems.join(', ')}.`, 'Fill these in, then send for approval.');
    if (!o.billId) {
      const linked = await this.prisma.quotation.count({ where: { orderId: o.id, status: 'ISSUED' } });
      const quoteFiles = await this.prisma.bill.count({ where: { file: { orderId: o.id }, kind: 'QUOTATION', status: 'REVIEWED' } });
      const internalEstimates = await this.prisma.estimate.count({ where: { orderId: o.id } });
      if (!quotationGateOk({ vendorQuotations: quoteFiles, entityQuotations: linked, internalEstimates, noQuotationReason: o.noQuotationReason }))
        throw fail.bad('Make the quotation first.', 'Use "Make" under Purchase file, attach a quotation, or note why there is none.');
    }
    await this.prisma.order.update({ where: { id }, data: { status: 'PENDING_APPROVAL', submittedAt: new Date() } });
    await this.audit.log(u, 'SUBMIT', 'Order', id, { status: o.status }, { status: 'PENDING_APPROVAL' });
    const approvers = (await this.notify.approversFor(o.districtId)).filter((x) => x !== u.id);
    await this.notify.notify(approvers, 'ORDER_PENDING', `${o.type} ${draftRef(o.seqId)} is waiting for approval`, `${c.vendor?.name ?? ''} · ₹${Number(o.grandTotal).toLocaleString('en-IN')}`, `/orders/${id}`);
    return { ok: true };
  }

  /** Approval allocates the district-wise number in the same transaction (row-locked sequence). */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/approve')
  async approve(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o0 = await this.load(u, id);
    if (o0.status !== 'PENDING_APPROVAL') throw fail.bad('Only an order waiting for approval can be approved.', o0.status === 'DRAFT' ? 'Send it for approval first.' : undefined);
    const result = await this.prisma.$transaction(async (tx) => {
      // lock the order row so two approvers cannot both approve it
      const locked = await tx.$queryRaw<{ status: OrderStatus }[]>`SELECT "status" FROM "Order" WHERE "id" = ${id} FOR UPDATE`;
      if (locked[0]?.status !== 'PENDING_APPROVAL') throw fail.conflict('Someone else has already acted on this order.', 'Refresh to see its current state.');
      const now = new Date();
      const alloc = await this.numbering.allocate(tx, { entityId: o0.entityId, districtId: o0.districtId, siteId: o0.siteId, docType: o0.type, date: o0.docDate, userId: u.id, orderId: id });
      const o = await tx.order.update({ where: { id }, data: { status: 'APPROVED', number: alloc.number, numberSeq: alloc.seq, approvedById: u.id, approvedAt: now } });
      const bill = o.billId ? await tx.bill.findUnique({ where: { id: o.billId }, select: { billNo: true } }) : null;
      const rows = workbookRows(o, o.content as unknown as OrderContent, o.billDate ?? o.docDate, bill?.billNo);
      if (rows.length) await tx.workbookEntry.createMany({ data: rows });
      await this.audit.log(u, 'APPROVE', 'Order', id, { status: 'PENDING_APPROVAL' }, { status: 'APPROVED', number: alloc.number, workbookRows: rows.length, ...(alloc.renumbered?.length ? { renumbered: alloc.renumbered.length } : {}) }, tx);
      for (const r of alloc.renumbered ?? [])
        await this.audit.log(u, 'RENUMBER', 'Order', r.orderId, { number: r.from }, { number: r.to, reason: `Back-dated order ${alloc.number} placed before it` }, tx);
      return Object.assign(o, { renumbered: alloc.renumbered ?? [] });
    });
    await this.notify.notify([o0.createdById].filter((x) => x !== u.id), 'ORDER_APPROVED', `${result.type} ${result.number} approved`, (o0.content as any)?.vendor?.name, `/orders/${id}`);
    return { ok: true, number: result.number, renumbered: result.renumbered };
  }

  /**
   * Admin: type a different number on an approved order (e.g. to match a paper PO). It must not be the number of
   * another order of the same kind. The workbook follows; a hand-typed number is kept as typed when later
   * back-dated orders move the count.
   */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put(':id/number')
  async setNumber(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { number?: string }) {
    const o = await this.load(u, id);
    if (!o.number) throw fail.bad('This order has no number yet.', 'It gets one when it is approved.');
    if (o.status === 'CANCELLED') throw fail.bad('This order is cancelled.');
    const number = String(body?.number ?? '').trim().replace(/\s+/g, ' ');
    if (!number) throw fail.bad('Type the order number.');
    if (number.length > 60) throw fail.bad('The order number is too long.', 'Use 60 characters or fewer.');
    if (number === o.number) return { ok: true, number };
    const taken = await this.prisma.order.findFirst({ where: { id: { not: id }, entityId: o.entityId, type: o.type, number }, select: { id: true } });
    if (taken) throw fail.conflict(`${number} is already the number of another ${o.type}.`, 'Use a different number.');
    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({ where: { id }, data: { number } });
      await NumberingService.allowRenumber(tx);
      await tx.issuedNumber.updateMany({ where: { orderId: id, docType: o.type }, data: { number } });
      await tx.workbookEntry.updateMany({ where: { orderId: id }, data: { poNumber: number } });
      await this.audit.log(u, 'EDIT_NUMBER', 'Order', id, { number: o.number }, { number }, tx);
    });
    return { ok: true, number };
  }

  /**
   * Throw away a draft (or an order waiting for approval) that is not needed. Approved and cancelled orders are
   * never deleted. The bill is free for a new order; its quotations stay with the purchase.
   */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Delete(':id')
  async discard(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o = await this.load(u, id);
    if (!EDITABLE.includes(o.status)) throw fail.bad(o.status === 'APPROVED' ? 'An approved order cannot be deleted.' : 'This order cannot be deleted.', o.status === 'APPROVED' ? 'An Admin can edit it, or cancel it with a reason.' : undefined);
    if (!isAdmin(u) && o.createdById !== u.id) throw fail.forbidden('You can discard only your own drafts.');
    await this.prisma.$transaction(async (tx) => {
      // lock: an approval at the same moment must not number a deleted order
      const locked = await tx.$queryRaw<{ status: OrderStatus }[]>`SELECT "status" FROM "Order" WHERE "id" = ${id} FOR UPDATE`;
      if (!locked[0] || !EDITABLE.includes(locked[0].status)) throw fail.conflict('This order has just been approved or changed.', 'Refresh to see its current state.');
      if (o.billId) await tx.bill.updateMany({ where: { id: o.billId, orderId: id }, data: { status: 'REVIEWED', orderId: null } });
      await tx.bill.updateMany({ where: { orderId: id }, data: { orderId: null } });
      await tx.quotation.updateMany({ where: { orderId: id }, data: { orderId: null } });
      await tx.estimate.updateMany({ where: { orderId: id }, data: { orderId: null } });
      await tx.sourceFile.updateMany({ where: { orderId: id }, data: { orderId: null } });
      await tx.shareLink.deleteMany({ where: { orderId: id } });
      await tx.attachment.deleteMany({ where: { orderId: id } });
      await tx.orderRevision.deleteMany({ where: { orderId: id } });
      await tx.workbookEntry.deleteMany({ where: { orderId: id } });
      await tx.order.delete({ where: { id } });
      await this.audit.log(u, 'DELETE', 'Order', id, { status: o.status, type: o.type, draftRef: draftRef(o.seqId), grandTotal: Number(o.grandTotal), billId: o.billId }, null, tx);
    });
    return { ok: true, billId: o.billId };
  }

  /** Send back to the creator with a note (admin). */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/return')
  async sendBack(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { reason: string }) {
    const o = await this.load(u, id);
    if (o.status !== 'PENDING_APPROVAL') throw fail.bad('Only an order waiting for approval can be sent back.');
    const reason = body.reason?.trim();
    if (!reason) throw fail.bad('Say what needs changing.', 'Type a short note for the person who made the order.');
    await this.prisma.order.update({ where: { id }, data: { status: 'DRAFT' } });
    await this.audit.log(u, 'RETURN', 'Order', id, { status: o.status }, { status: 'DRAFT', reason });
    await this.notify.notify([o.createdById], 'ORDER_RETURNED', `${o.type} ${draftRef(o.seqId)} needs changes`, reason, `/orders/${id}`);
    return { ok: true };
  }

  /** Cancel keeps the number (never reused) and reverses workbook entries. */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/cancel')
  async cancel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { reason: string }) {
    const o = await this.load(u, id);
    if (o.status === 'CANCELLED') throw fail.bad('This order is already cancelled.');
    const reason = body.reason?.trim();
    if (!reason || reason.length < 3) throw fail.bad('A reason is required to cancel.', 'Type why the order is cancelled.');
    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({ where: { id }, data: { status: 'CANCELLED', cancelledById: u.id, cancelledAt: new Date(), cancelReason: reason.slice(0, 500) } });
      if (o.status === 'APPROVED') await reverseWorkbook(tx, id, `Cancelled: ${reason}`);
      // the bill is free for a new order
      if (o.billId) await tx.bill.update({ where: { id: o.billId }, data: { status: 'REVIEWED', orderId: null } });
      await tx.quotation.updateMany({ where: { orderId: id }, data: { orderId: null } });
      await this.audit.log(u, 'CANCEL', 'Order', id, { status: o.status }, { status: 'CANCELLED', reason, number: o.number }, tx);
    });
    return { ok: true };
  }

  /** Amend an approved order: keeps the number, adds R1, R2…; workbook gets adjusting entries. */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Post(':id/amend')
  async amend(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { reason: string; content: any }) {
    const o = await this.load(u, id);
    if (o.status !== 'APPROVED') throw fail.bad('Only an approved order can be amended.');
    const reason = body.reason?.trim();
    if (!reason || reason.length < 3) throw fail.bad('A reason is required for an amendment.', 'Type what changed and why.');
    const prev = o.content as unknown as OrderContent;
    const content = sanitizeOrderContent(body.content, prev);
    applyPfTerm(content, await this.settings.pfKeywords());
    const t = contentTotals(content);
    const rev = o.revision + 1;
    await this.prisma.$transaction(async (tx) => {
      await tx.orderRevision.create({ data: { orderId: id, revision: o.revision, content: o.content as any, grandTotal: o.grandTotal, reason, byId: u.id } });
      const updated = await tx.order.update({
        where: { id },
        data: { content: content as any, revision: rev, taxable: dec(t.taxable), totalTax: dec(t.totalTax), grandTotal: dec(t.grandTotal) },
      });
      await reverseWorkbook(tx, id, `Amended R${rev}: ${reason}`);
      const bill = o.billId ? await tx.bill.findUnique({ where: { id: o.billId }, select: { billNo: true } }) : null;
      const rows = workbookRows(updated, content, o.billDate ?? o.docDate, bill?.billNo);
      if (rows.length) await tx.workbookEntry.createMany({ data: rows });
      await this.audit.log(u, 'AMEND', 'Order', id, { revision: o.revision, grandTotal: Number(o.grandTotal) }, { revision: rev, grandTotal: t.grandTotal, reason }, tx);
    });
    return { ok: true, revision: rev };
  }

  private allocateIndent(tx: Prisma.TransactionClient, entityId: string, districtId: string, siteId: string, date: Date) {
    return this.numbering.allocateIndent(tx, entityId, districtId, siteId, date);
  }

  /** New draft with the same content; real creation date, no bill link, no number. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/clone')
  async clone(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o = await this.load(u, id);
    const c = { ...(o.content as any), bill: null, referenceDate: null };
    c.indentNo = await this.prisma.$transaction((tx) => this.allocateIndent(tx, o.entityId, o.districtId, o.siteId, new Date()));
    const n = await this.prisma.order.create({
      data: {
        type: o.type,
        entityId: o.entityId,
        districtId: o.districtId,
        siteId: o.siteId,
        vendorId: o.vendorId,
        templateVersionId: o.templateVersionId,
        content: c,
        taxable: o.taxable,
        totalTax: o.totalTax,
        grandTotal: o.grandTotal,
        createdById: u.id,
      },
    });
    await this.audit.log(u, 'CLONE', 'Order', n.id, null, { from: id });
    return { id: n.id, draftRef: draftRef(n.seqId) };
  }

  @Get(':id/preview')
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.load(u, id);
    const h = await this.docs.orderHtml(id);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    res.send(h.html);
  }

  /**
   * What this order's PDF prints (GST lines, totals). Only the printout changes, never an amount, so it
   * is allowed on approved orders too; every change is in the history.
   */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put(':id/print')
  async setPrint(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { print?: unknown }) {
    const o = await this.load(u, id);
    const before = ((o.content as any)?.print ?? null) as { gst?: boolean; totals?: boolean } | null;
    const print = printChoices({ ...(before ?? {}), ...((body?.print as any) ?? {}) });
    await this.prisma.order.update({ where: { id }, data: { content: { ...((o.content as any) ?? {}), print } as any } });
    await this.audit.log(u, 'UPDATE', 'Order', id, { print: before }, { print });
    return { print };
  }

  @Get(':id/pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response, @Query('download') download?: string) {
    await this.load(u, id);
    const { pdf, fileName } = await this.docs.orderPdf(id);
    await this.audit.log(u, 'EXPORT', 'Order', id, null, { format: 'pdf', fileName });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${fileName}"`);
    res.send(pdf);
  }

  /** Share link (7 days) for WhatsApp or email: a frozen copy of the PDF. */
  @Post(':id/share')
  async share(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const o = await this.load(u, id);
    const { pdf, fileName } = await this.docs.orderPdf(id);
    const token = randomBytes(18).toString('base64url');
    const key = `shares/${token}/${fileName}`;
    await this.storage.put(key, pdf, 'application/pdf');
    const expiresAt = new Date(Date.now() + 7 * 86400_000);
    await this.prisma.shareLink.create({ data: { token, orderId: id, storageKey: key, expiresAt, createdById: u.id } });
    await this.audit.log(u, 'SHARE', 'Order', id, null, { expiresAt });
    const c = o.content as any;
    return { token, path: `/api/orders/shared/${token}`, expiresAt, text: `${o.type === 'WO' ? 'Work order' : 'Purchase order'} ${o.number ?? draftRef(o.seqId)} for ${c?.vendor?.name ?? ''}` };
  }

  @Public()
  @Get('shared/:token')
  async shared(@Param('token') token: string, @Res() res: Response) {
    const s = await this.prisma.shareLink.findUnique({ where: { token } });
    if (!s || s.expiresAt < new Date()) throw fail.notFound('This link');
    const buf = await this.storage.get(s.storageKey);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${s.storageKey.split('/').pop()}"`);
    res.send(buf);
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post(':id/attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25 * 1024 * 1024 } }))
  async attach(@CurrentUser() u: AuthUser, @Param('id') id: string, @UploadedFile() f: Express.Multer.File) {
    const o = await this.load(u, id);
    if (u.role === 'STAFF' && o.createdById !== u.id) throw fail.forbidden('You can attach files only to your own orders.');
    if (!f) throw fail.bad('No file received.');
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const hash = sha256(f.buffer);
    const key = `attachments/${id}/${hash.slice(0, 12)}-${name.replace(/[^\w.\-]+/g, '_')}`;
    await this.storage.put(key, f.buffer, f.mimetype);
    const a = await this.prisma.attachment.create({ data: { orderId: id, name, mime: f.mimetype, size: f.size, sha256: hash, storageKey: key, createdById: u.id } });
    await this.audit.log(u, 'ATTACH', 'Order', id, null, { name, sha256: hash });
    return a;
  }

  @Get(':id/attachments/:aid')
  async attachment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('aid') aid: string) {
    await this.load(u, id);
    const a = await this.prisma.attachment.findFirst({ where: { id: aid, orderId: id } });
    if (!a) throw fail.notFound('The attachment');
    return { url: await this.storage.signedUrl(a.storageKey, a.name) };
  }

  @Get(':id/history')
  async history(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.load(u, id);
    const logs = await this.prisma.auditLog.findMany({ where: { entityType: 'Order', entityId: id }, orderBy: { at: 'asc' } });
    return logs.map((l) => ({ id: String(l.id), action: l.action, user: l.userEmail, at: l.at, old: l.oldValue, new: l.newValue }));
  }

}
