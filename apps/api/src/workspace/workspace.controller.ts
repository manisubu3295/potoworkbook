import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { checkGstin, draftRef, financialYear, fyOptions, fyRange, fyStart, normalizeSiteCode } from '@pow/core';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { SettingsService } from '../masters/settings.service';
import { NumberingService } from '../numbering/numbering.service';

export interface WorkspaceSettings {
  /** first financial year offered on the year picker (start year, e.g. 2026 for 26-27) */
  firstFyStart: number;
  /** how many years are offered (5 or 10 …) */
  span: number;
}
const DEFAULT_WS: WorkspaceSettings = { firstFyStart: 2026, span: 10 };

/** In India time, a financial-year date range as Date bounds. */
const bounds = (fy: string | undefined) => {
  const s = fy ? fyStart(fy) : null;
  if (!s) return null;
  const r = fyRange(s);
  return { gte: new Date(`${r.from}T00:00:00+05:30`), lte: new Date(`${r.to}T23:59:59+05:30`) };
};

/**
 * Entry flow: choose the financial year, then the site, then work inside the site
 * (first-time site setup with addresses; then Purchase Orders or Work Orders).
 */
/** A comparer for "date-asc" / "date-desc"; any other value keeps the list as it is. */
function byDate<T>(sort: string | undefined, dateOf: (x: T) => Date) {
  if (sort !== 'date-asc' && sort !== 'date-desc') return () => 0;
  const dir = sort === 'date-asc' ? 1 : -1;
  return (a: T, b: T) => dir * (+dateOf(a) - +dateOf(b));
}

@ApiTags('workspace')
@Controller()
export class WorkspaceController {
  constructor(private prisma: PrismaService, private settings: SettingsService, private audit: AuditService, private numbering: NumberingService) {}

  @Get('workspace/years')
  async years() {
    const s = await this.settings.get<WorkspaceSettings>('workspace', DEFAULT_WS);
    const current = financialYear(new Date());
    return { options: fyOptions(s.firstFyStart, s.span), current: current.label, settings: s };
  }

  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('settings/workspace')
  async setYears(@CurrentUser() u: AuthUser, @Body() body: Partial<WorkspaceSettings>) {
    const old = await this.settings.get<WorkspaceSettings>('workspace', DEFAULT_WS);
    const next = { firstFyStart: Number(body.firstFyStart ?? old.firstFyStart), span: Number(body.span ?? old.span) };
    if (!(next.firstFyStart >= 2000 && next.firstFyStart <= 2100)) throw fail.bad('First year must be between 2000 and 2100.');
    if (!(next.span >= 1 && next.span <= 30)) throw fail.bad('Number of years must be between 1 and 30.');
    await this.settings.set('workspace', next);
    await this.audit.log(u, 'SETTINGS', 'Setting', 'workspace', old, next);
    return next;
  }

  /** Sites the user can work on, with what needs attention in the chosen year. */
  @Get('workspace/sites')
  async sites(@CurrentUser() u: AuthUser, @Query('fy') fy?: string) {
    const range = bounds(fy);
    const sites = await this.prisma.site.findMany({
      where: { active: true, ...(districtWhere(u) as any) },
      include: { district: { select: { id: true, name: true, code: true } } },
      orderBy: [{ name: 'asc' }],
    });
    const ids = sites.map((s) => s.id);
    const billWhere: Prisma.BillWhereInput = { siteId: { in: ids }, kind: 'BILL', ...(range ? { OR: [{ billDate: range }, { billDate: null, createdAt: range }] } : {}) };
    const [toCheck, orders] = await Promise.all([
      this.prisma.bill.groupBy({ by: ['siteId'], where: { ...billWhere, status: { in: ['NEEDS_REVIEW', 'FAILED', 'EXTRACTING', 'UPLOADED'] } }, _count: { _all: true } }),
      this.prisma.order.groupBy({ by: ['siteId', 'status'], where: { siteId: { in: ids }, ...(range ? { docDate: range } : {}) }, _count: { _all: true } }),
    ]);
    return sites.map((s) => ({
      id: s.id,
      name: s.name,
      code: s.code,
      district: s.district,
      setupDone: !!s.setupAt,
      toCheck: toCheck.find((x) => x.siteId === s.id)?._count._all ?? 0,
      pending: orders.filter((x) => x.siteId === s.id && x.status === 'PENDING_APPROVAL').reduce((a, x) => a + x._count._all, 0),
      approved: orders.filter((x) => x.siteId === s.id && x.status === 'APPROVED').reduce((a, x) => a + x._count._all, 0),
    }));
  }

  /** Inside a site: its addresses and the purchases of the chosen year, by type (PO or WO). */
  @Get('workspace/sites/:id')
  async site(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('fy') fy?: string, @Query('type') type?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('sort') sort?: string) {
    const site = await this.prisma.site.findUnique({ where: { id }, include: { district: { include: { entity: true } } } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const range = bounds(fy);
    // one list for the site: Purchase Orders and Work Orders together (type kept only for old links)
    const t = type === 'WO' ? 'WO' : type === 'PO' ? 'PO' : null;
    // optional date filter on the bill date (upload date when a bill has no date yet)
    const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const dates = day(from) || day(to) ? { ...(day(from) ? { gte: new Date(`${from}T00:00:00+05:30`) } : {}), ...(day(to) ? { lte: new Date(`${to}T23:59:59.999+05:30`) } : {}) } : null;
    const bills = await this.prisma.bill.findMany({
      where: {
        siteId: id,
        kind: 'BILL',
        ...(t ? { OR: [{ orderType: t }, ...(t === 'PO' ? [{ orderType: null }] : [])] } : {}),
        AND: [
          ...(range ? [{ OR: [{ billDate: range }, { billDate: null, createdAt: range }] }] : []),
          ...(dates ? [{ OR: [{ billDate: dates }, { billDate: null, createdAt: dates }] }] : []),
        ],
      },
      // in date order: bill date first, then when it was uploaded (1, 2, 3 ...)
      orderBy: [{ billDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: 500,
      select: {
        id: true,
        status: true,
        vendorName: true,
        billNo: true,
        billDate: true,
        grandTotal: true,
        orderId: true,
        orderType: true,
        noQuotationReason: true,
        createdAt: true,
        duplicateOfId: true,
        file: { select: { originalName: true } },
      },
    });
    const billIds = bills.map((b) => b.id);
    const [orders, vq, eq, ests, pendingFiles, manualOrders] = await Promise.all([
      this.prisma.order.findMany({ where: { billId: { in: billIds } }, select: { id: true, billId: true, status: true, number: true, numberSeq: true, seqId: true, revision: true, type: true } }),
      this.prisma.bill.groupBy({ by: ['forBillId'], where: { forBillId: { in: billIds }, status: { in: ['REVIEWED', 'PO_CREATED'] } }, _count: { _all: true } }),
      this.prisma.quotation.findMany({ where: { billId: { in: billIds }, status: 'ISSUED' }, select: { billId: true } }),
      this.prisma.estimate.findMany({ where: { billId: { in: billIds } }, select: { billId: true, number: true } }),
      this.prisma.sourceFile.findMany({
        where: { siteId: id, kind: 'BILL', status: { in: ['UPLOADED', 'EXTRACTING'] }, ...(t ? { OR: [{ orderType: t }, ...(t === 'PO' ? [{ orderType: null }] : [])] } : {}) },
        select: { id: true, originalName: true, progress: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.order.findMany({
        where: { siteId: id, billId: null, ...(t ? { type: t } : {}), AND: [...(range ? [{ docDate: range }] : []), ...(dates ? [{ docDate: dates }] : [])] },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, number: true, seqId: true, type: true, grandTotal: true, content: true, createdAt: true },
      }),
    ]);
    return {
      site: {
        id: site.id,
        name: site.name,
        code: site.code,
        address: site.address,
        contact: site.contact,
        billingName: site.billingName,
        billingAddress: site.billingAddress,
        billingGstin: site.billingGstin,
        billAddress: site.billAddress,
        setupDone: !!site.setupAt,
        district: { id: site.district.id, name: site.district.name, code: site.district.code },
        entity: { id: site.district.entity.id, name: site.district.entity.name, shortCode: site.district.entity.shortCode, address: site.district.entity.address, gstin: site.district.entity.gstin },
      },
      pendingFiles,
      purchases: bills
        .map((b, i) => ({ b, i, o: orders.find((x) => x.billId === b.id && x.status !== 'CANCELLED' && x.numberSeq != null) }))
        // numbered orders first, by number (01, 02, 03 ...; POs before WOs), then the rest in bill-date order
        .sort((x, y) => (x.o && y.o ? (x.o.type === y.o.type ? x.o.numberSeq! - y.o.numberSeq! : x.o.type === 'PO' ? -1 : 1) : x.o ? -1 : y.o ? 1 : x.i - y.i))
        .map(({ b: { file, ...b } }, i) => {
        const o = orders.find((x) => x.billId === b.id && x.status !== 'CANCELLED') ?? orders.find((x) => x.billId === b.id);
        const quotes = (vq.find((x) => x.forBillId === b.id)?._count._all ?? 0) + (eq.some((x) => x.billId === b.id) ? 1 : 0);
        const est = ests.find((x) => x.billId === b.id);
        const step = b.status === 'NEEDS_REVIEW' || b.status === 'FAILED' || b.status === 'EXTRACTING' || b.status === 'UPLOADED' ? 'CHECK' : !o || o.status === 'CANCELLED' ? (quotes || est || b.noQuotationReason ? 'ORDER' : 'QUOTATION') : o.status;
        return {
          ...b,
          serial: i + 1,
          fileName: file?.originalName ?? null,
          quotations: quotes,
          estimateNo: est?.number ?? null,
          step,
          order: o ? { id: o.id, status: o.status, number: o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : null, draftRef: draftRef(o.seqId), type: o.type } : null,
        };
      })
        // the serial number stays; "date-asc" / "date-desc" only re-sort by bill date (upload day when there is none)
        .sort(byDate(sort, (p) => p.billDate ?? p.createdAt)),
      manualOrders: manualOrders.sort(byDate(sort, (o) => o.createdAt)).map(({ content, ...o }) => ({ ...o, draftRef: draftRef(o.seqId), vendorName: (content as any)?.vendor?.name ?? null })),
    };
  }

  /** First-time site setup (and later edits): addresses used on every PO, WO and quotation of the site. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('sites/:id/setup')
  async setup(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Body() body: { name?: string; code?: string; address?: string; contact?: string; billingName?: string; billingAddress?: string; billingGstin?: string; billAddress?: string },
  ) {
    const site = await this.prisma.site.findUnique({ where: { id }, include: { district: { select: { entityId: true } } } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const s = (v: unknown, max: number) => (v == null ? null : String(v).trim().slice(0, max) || null);
    const name = body.name === undefined ? site.name : s(body.name, 200);
    if (!name) throw fail.bad('The site name is required.', 'For example "Chennai - Kelambakkam".');
    // optional: PO, WO and indent numbers print the site code (AVKK/01/26-27); without one they print the district code
    const code = body.code === undefined ? site.code : body.code === null || String(body.code).trim() === '' ? null : normalizeSiteCode(body.code);
    if (body.code && String(body.code).trim() !== '' && !code) throw fail.bad('The site code must be 2 or 3 letters.', 'For example KVR. Leave it empty if not needed.');
    await this.siteNameAndCodeFree(site.district.entityId, site.districtId, id, name, code);
    const data = {
      name,
      code,
      address: s(body.address, 1000),
      contact: s(body.contact, 200),
      billingName: s(body.billingName, 300),
      billingAddress: s(body.billingAddress, 1000),
      billingGstin: s(body.billingGstin, 15)?.toUpperCase() ?? null,
      billAddress: s(body.billAddress, 1000),
    };
    if (!data.address) throw fail.bad('The site address is required.', 'Type where materials are delivered, e.g. "Amrita Vidyalayam, Arani Road, Arani 632301".');
    if (!data.billingAddress) throw fail.bad('The billing address is required.', 'Type the address bills should be made out to.');
    if (data.billingGstin && !checkGstin(data.billingGstin).valid) throw fail.bad('The billing GSTIN does not look right.', 'A GSTIN has 15 characters, e.g. 33ABCDE1234F1Z5. Leave it blank if not known.');
    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.site.update({ where: { id }, data: { ...data, setupAt: site.setupAt ?? new Date(), setupById: site.setupById ?? u.id } });
      // a new code: the site's orders take it (AVARA/05/26-27 becomes AVRJP/05/26-27)
      if ((site.code ?? null) !== (code ?? null))
        for (const r of await this.numbering.recodeSite(tx, id, site.code, code))
          await this.audit.log(u, 'RENUMBER', 'Order', r.orderId, { number: r.from }, { number: r.to, reason: `Site code changed to ${code ?? 'none'}` }, tx);
      return saved;
    });
    await this.audit.log(u, site.setupAt ? 'EDIT' : 'SETUP', 'Site', id, site.setupAt ? { name: site.name, code: site.code, address: site.address, billingName: site.billingName, billingAddress: site.billingAddress, billingGstin: site.billingGstin, billAddress: site.billAddress } : null, data);
    return updated;
  }

  /** The site's own PO, WO and indent counts for a financial year: next number and last given. */
  @Get('sites/:id/numbering')
  async siteNumbering(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('fy') fy?: string) {
    const site = await this.prisma.site.findUnique({ where: { id } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    return this.numbering.sitePreview(id, NumberingService.fyDate(fy));
  }

  /** Admin: where the site's PO, WO and indent counts start (e.g. carrying on from paper orders). */
  @Roles('SUPER_ADMIN', 'ADMIN')
  @Put('sites/:id/numbering')
  async setSiteNumbering(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { fy?: string; PO?: number; WO?: number; IND?: number }) {
    const site = await this.prisma.site.findUnique({ where: { id } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const date = NumberingService.fyDate(body.fy);
    const before = await this.numbering.sitePreview(id, date);
    const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
    const changes: Record<string, number> = {};
    const names = { PO: 'Purchase Order', WO: 'Work Order', IND: 'indent' } as const;
    for (const t of ['PO', 'WO', 'IND'] as const) {
      const n = num(body[t]);
      if (n == null) continue;
      if (!Number.isInteger(n) || n < 1) throw fail.bad(`The next ${names[t]} number must be a whole number of 1 or more.`);
      if (n <= before[t].highestIssued) throw fail.bad(`The next ${names[t]} number must be higher than ${before[t].highestIssued}, the last one used.`, `Enter ${before[t].highestIssued + 1} or more.`);
    }
    for (const t of ['PO', 'WO'] as const) {
      const n = num(body[t]);
      if (n != null && n !== before[t].nextValue) {
        await this.numbering.setNext(site.districtId, t, n, date, id);
        changes[t] = n;
      }
    }
    const ind = num(body.IND);
    if (ind != null && ind !== before.IND.nextValue) {
      await this.numbering.setNextIndent(id, ind, date);
      changes.IND = ind;
    }
    if (Object.keys(changes).length)
      await this.audit.log(u, 'EDIT', 'Site', id, { nextNumbers: { PO: before.PO.nextValue, WO: before.WO.nextValue, IND: before.IND.nextValue } }, { nextNumbers: changes, fy: before.fy });
    return this.numbering.sitePreview(id, date);
  }

  /** A new site (several projects can share one city, e.g. Chennai - Kelambakkam, Chennai - Kovur). */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('workspace/sites')
  async addSite(@CurrentUser() u: AuthUser, @Body() body: { name?: string; districtId?: string; code?: string }) {
    const name = String(body.name ?? '').trim().slice(0, 200);
    if (!name) throw fail.bad('Type the site name.', 'For example "Chennai - Kelambakkam".');
    if (!body.districtId) throw fail.bad('Choose the district the site is in.');
    assertDistrict(u, body.districtId);
    const district = await this.prisma.district.findUnique({ where: { id: body.districtId } });
    if (!district) throw fail.notFound('The district');
    const code = body.code ? normalizeSiteCode(body.code) : null;
    if (body.code && !code) throw fail.bad('The site code must be 2 or 3 letters.', 'For example KK or MAD.');
    await this.siteNameAndCodeFree(district.entityId, district.id, null, name, code);
    const site = await this.prisma.site.create({ data: { name, districtId: district.id, code } });
    await this.audit.log(u, 'CREATE', 'Site', site.id, null, { name, districtId: district.id, code });
    return site;
  }

  /** Purchase Order or Work Order: chosen when the bill is opened; can be changed until the order is made. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('purchases/:billId/order-type')
  async setOrderType(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { type?: string }) {
    const type = body.type === 'WO' ? 'WO' : body.type === 'PO' ? 'PO' : null;
    if (!type) throw fail.bad('Choose Purchase Order or Work Order.');
    const bill = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!bill) throw fail.notFound('The bill');
    assertDistrict(u, bill.districtId);
    const live = await this.prisma.order.count({ where: { billId, status: { not: 'CANCELLED' } } });
    if (live && bill.orderType && bill.orderType !== type) throw fail.conflict('The order is already made.', 'Cancel it first to change between Purchase Order and Work Order.');
    if (bill.orderType === type) return { orderType: type };
    await this.prisma.bill.update({ where: { id: billId }, data: { orderType: type } });
    await this.audit.log(u, 'EDIT', 'Bill', billId, { orderType: bill.orderType }, { orderType: type });
    return { orderType: type };
  }

  /** Site names are unique in their district; site codes are unique across the organisation (they go into order numbers). */
  private async siteNameAndCodeFree(entityId: string, districtId: string, exceptId: string | null, name: string, code: string | null) {
    const not = exceptId ? { id: { not: exceptId } } : {};
    const sameName = await this.prisma.site.findFirst({ where: { districtId, name: { equals: name, mode: 'insensitive' }, ...not } });
    if (sameName) throw fail.conflict(`There is already a site called ${sameName.name} in this district.`, 'Use a different name, e.g. add the area: "Chennai - Kovur".');
    if (code) {
      const sameCode = await this.prisma.site.findFirst({ where: { code, district: { entityId }, ...not } });
      if (sameCode) throw fail.conflict(`Site ${sameCode.name} already uses the code ${code}.`, 'Each site needs its own code. Try another 2 or 3 letters, e.g. KKB.');
    }
  }

  /** One bill, every step: bill, quotations / estimates, the order, workbook rows and stock received. */
  @Get('purchases/:billId/overview')
  async overview(@CurrentUser() u: AuthUser, @Param('billId') billId: string) {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      select: { id: true, status: true, billNo: true, billDate: true, vendorName: true, grandTotal: true, orderType: true, districtId: true, siteId: true, file: { select: { originalName: true } } },
    });
    if (!bill) throw fail.notFound('The bill');
    assertDistrict(u, bill.districtId);
    const orders = await this.prisma.order.findMany({
      where: { billId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, type: true, status: true, number: true, revision: true, seqId: true, grandTotal: true, docDate: true },
    });
    const order = orders.find((o) => o.status !== 'CANCELLED') ?? orders[0] ?? null;
    const [estimates, storeQuotes, ownQuote, rows] = await Promise.all([
      this.prisma.estimate.findMany({ where: { billId }, orderBy: { createdAt: 'asc' }, select: { id: true, number: true, grandTotal: true } }),
      this.prisma.bill.count({ where: { forBillId: billId, kind: 'QUOTATION' } }),
      this.prisma.quotation.count({ where: { billId, status: 'ISSUED' } }),
      order ? this.prisma.workbookEntry.findMany({ where: { orderId: order.id }, select: { item: true, unit: true, qty: true, total: true } }) : Promise.resolve([] as { item: string; unit: string | null; qty: Prisma.Decimal | null; total: Prisma.Decimal }[]),
    ]);
    // stock received: net quantity per item (adjusting rows cancel out)
    const byItem = new Map<string, number>();
    for (const r of rows) if (r.qty != null) byItem.set(`${r.item}|${r.unit ?? ''}`, (byItem.get(`${r.item}|${r.unit ?? ''}`) ?? 0) + Number(r.qty));
    const received = [...byItem.entries()].filter(([, q]) => Math.abs(q) > 1e-9).length;
    return {
      bill: { ...bill, fileName: bill.file?.originalName ?? null, file: undefined },
      estimates,
      storeQuotations: storeQuotes,
      ownQuotation: ownQuote,
      order: order
        ? { id: order.id, type: order.type, status: order.status, number: order.number ? `${order.number}${order.revision ? `-R${order.revision}` : ''}` : null, draftRef: draftRef(order.seqId), grandTotal: order.grandTotal, docDate: order.docDate }
        : null,
      workbook: { rows: rows.length, total: rows.reduce((a, r) => a + Number(r.total), 0) },
      stock: { items: received, siteId: bill.siteId },
    };
  }
}
