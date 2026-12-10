import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { checkGstin, draftRef, financialYear, fyOptions, fyRange, fyStart } from '@pow/core';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { SettingsService } from '../masters/settings.service';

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
@ApiTags('workspace')
@Controller()
export class WorkspaceController {
  constructor(private prisma: PrismaService, private settings: SettingsService, private audit: AuditService) {}

  @Get('workspace/years')
  async years() {
    const s = await this.settings.get<WorkspaceSettings>('workspace', DEFAULT_WS);
    const current = financialYear(new Date());
    return { options: fyOptions(s.firstFyStart, s.span), current: current.label, settings: s };
  }

  @Roles('SUPER_ADMIN')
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
      district: s.district,
      setupDone: !!s.setupAt,
      toCheck: toCheck.find((x) => x.siteId === s.id)?._count._all ?? 0,
      pending: orders.filter((x) => x.siteId === s.id && x.status === 'PENDING_APPROVAL').reduce((a, x) => a + x._count._all, 0),
      approved: orders.filter((x) => x.siteId === s.id && x.status === 'APPROVED').reduce((a, x) => a + x._count._all, 0),
    }));
  }

  /** Inside a site: its addresses and the purchases of the chosen year, by type (PO or WO). */
  @Get('workspace/sites/:id')
  async site(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('fy') fy?: string, @Query('type') type?: string) {
    const site = await this.prisma.site.findUnique({ where: { id }, include: { district: { include: { entity: true } } } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const range = bounds(fy);
    const t = type === 'WO' ? 'WO' : type === 'PO' ? 'PO' : null;
    const bills = await this.prisma.bill.findMany({
      where: {
        siteId: id,
        kind: 'BILL',
        ...(t ? { OR: [{ orderType: t }, ...(t === 'PO' ? [{ orderType: null }] : [])] } : {}),
        ...(range ? { AND: [{ OR: [{ billDate: range }, { billDate: null, createdAt: range }] }] } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, status: true, vendorName: true, billNo: true, billDate: true, grandTotal: true, orderId: true, orderType: true, noQuotationReason: true, createdAt: true, duplicateOfId: true },
    });
    const billIds = bills.map((b) => b.id);
    const [orders, vq, eq, ests, pendingFiles, manualOrders] = await Promise.all([
      this.prisma.order.findMany({ where: { billId: { in: billIds } }, select: { id: true, billId: true, status: true, number: true, seqId: true, revision: true, type: true } }),
      this.prisma.bill.groupBy({ by: ['forBillId'], where: { forBillId: { in: billIds }, status: { in: ['REVIEWED', 'PO_CREATED'] } }, _count: { _all: true } }),
      this.prisma.quotation.findMany({ where: { billId: { in: billIds }, status: 'ISSUED' }, select: { billId: true } }),
      this.prisma.estimate.findMany({ where: { billId: { in: billIds } }, select: { billId: true, number: true } }),
      this.prisma.sourceFile.findMany({
        where: { siteId: id, kind: 'BILL', status: { in: ['UPLOADED', 'EXTRACTING'] }, ...(t ? { OR: [{ orderType: t }, ...(t === 'PO' ? [{ orderType: null }] : [])] } : {}) },
        select: { id: true, originalName: true, progress: true, createdAt: true },
      }),
      this.prisma.order.findMany({
        where: { siteId: id, billId: null, ...(t ? { type: t } : {}), ...(range ? { docDate: range } : {}) },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, number: true, seqId: true, type: true, grandTotal: true, content: true, createdAt: true },
      }),
    ]);
    return {
      site: {
        id: site.id,
        name: site.name,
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
      purchases: bills.map((b) => {
        const o = orders.find((x) => x.billId === b.id && x.status !== 'CANCELLED') ?? orders.find((x) => x.billId === b.id);
        const quotes = (vq.find((x) => x.forBillId === b.id)?._count._all ?? 0) + (eq.some((x) => x.billId === b.id) ? 1 : 0);
        const est = ests.find((x) => x.billId === b.id);
        const step = b.status === 'NEEDS_REVIEW' || b.status === 'FAILED' || b.status === 'EXTRACTING' || b.status === 'UPLOADED' ? 'CHECK' : !o || o.status === 'CANCELLED' ? (quotes || est || b.noQuotationReason ? 'ORDER' : 'QUOTATION') : o.status;
        return {
          ...b,
          quotations: quotes,
          estimateNo: est?.number ?? null,
          step,
          order: o ? { id: o.id, status: o.status, number: o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : null, draftRef: draftRef(o.seqId), type: o.type } : null,
        };
      }),
      manualOrders: manualOrders.map(({ content, ...o }) => ({ ...o, draftRef: draftRef(o.seqId), vendorName: (content as any)?.vendor?.name ?? null })),
    };
  }

  /** First-time site setup (and later edits): addresses used on every PO, WO and quotation of the site. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('sites/:id/setup')
  async setup(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Body() body: { address?: string; contact?: string; billingName?: string; billingAddress?: string; billingGstin?: string; billAddress?: string },
  ) {
    const site = await this.prisma.site.findUnique({ where: { id } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    const s = (v: unknown, max: number) => (v == null ? null : String(v).trim().slice(0, max) || null);
    const data = {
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
    const updated = await this.prisma.site.update({ where: { id }, data: { ...data, setupAt: site.setupAt ?? new Date(), setupById: site.setupById ?? u.id } });
    await this.audit.log(u, site.setupAt ? 'EDIT' : 'SETUP', 'Site', id, site.setupAt ? { address: site.address, billingName: site.billingName, billingAddress: site.billingAddress, billingGstin: site.billingGstin, billAddress: site.billAddress } : null, data);
    return updated;
  }
}
