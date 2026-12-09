import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { toLocalIso } from '@pow/core';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { districtWhere } from '../common/scope';
import { dateRange } from './reports.controller';

interface SearchQuery {
  q?: string;
  from?: string;
  to?: string;
  min?: string;
  max?: string;
}

const LIMIT = 25;

/**
 * Global search: order number, store / vendor, bill number, GSTIN, site, item text, amount range, date range.
 * Results are grouped (orders, bills and quotations, workbook items, sites) and limited to the user's districts.
 */
@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(private prisma: PrismaService) {}

  /** Ids of orders / bills whose stored document text (lines, vendor block) contains the words. */
  private async textIds(table: 'Order' | 'Bill', column: 'content' | 'data', q: string, u: AuthUser) {
    const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    const scope = u.allDistricts ? Prisma.empty : Prisma.sql`AND "districtId" = ANY(${u.districtIds})`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE ${Prisma.raw(`"${column}"`)}::text ILIKE ${like} ${scope} ORDER BY "createdAt" DESC LIMIT 200`;
    return rows.map((r) => r.id);
  }

  @Get()
  async search(@CurrentUser() u: AuthUser, @Query() s: SearchQuery) {
    const q = (s.q ?? '').trim().slice(0, 100);
    const min = s.min ? Number(s.min) : undefined;
    const max = s.max ? Number(s.max) : undefined;
    const amount = (min != null && !isNaN(min)) || (max != null && !isNaN(max)) ? { ...(min != null && !isNaN(min) ? { gte: min } : {}), ...(max != null && !isNaN(max) ? { lte: max } : {}) } : undefined;
    const range = dateRange(s);
    if (!q && !amount && !range) return { q, orders: [], bills: [], items: [], sites: [] };
    const scope = districtWhere(u) as any;

    const [orderTextIds, billTextIds, sitesMatched] = q
      ? await Promise.all([this.textIds('Order', 'content', q, u), this.textIds('Bill', 'data', q, u), this.prisma.site.findMany({ where: { ...scope, name: { contains: q, mode: 'insensitive' } }, select: { id: true } })])
      : [[], [], []];
    const siteIds = sitesMatched.map((x) => x.id);

    const orderWhere: Prisma.OrderWhereInput = {
      ...scope,
      ...(amount ? { grandTotal: amount } : {}),
      ...(range ? { docDate: range } : {}),
      ...(q ? { OR: [{ number: { contains: q, mode: 'insensitive' } }, { id: { in: orderTextIds } }, { siteId: { in: siteIds } }, ...(/^draft-?\d+$/i.test(q) ? [{ seqId: Number(q.replace(/\D/g, '')) }] : [])] } : {}),
    };
    const billWhere: Prisma.BillWhereInput = {
      ...scope,
      ...(amount ? { grandTotal: amount } : {}),
      ...(range ? { billDate: range } : {}),
      ...(q
        ? {
            OR: [
              { billNo: { contains: q, mode: 'insensitive' } },
              { vendorName: { contains: q, mode: 'insensitive' } },
              { vendorGstin: { contains: q.toUpperCase() } },
              { id: { in: billTextIds } },
              { siteId: { in: siteIds } },
            ],
          }
        : {}),
    };
    const [orders, bills, items, sites] = await Promise.all([
      this.prisma.order.findMany({ where: orderWhere, orderBy: { docDate: 'desc' }, take: LIMIT }),
      this.prisma.bill.findMany({ where: billWhere, orderBy: { createdAt: 'desc' }, take: LIMIT, select: { id: true, kind: true, status: true, billNo: true, billDate: true, vendorName: true, grandTotal: true, siteId: true, orderId: true, forBillId: true } }),
      q
        ? this.prisma.workbookEntry.findMany({
            where: { ...scope, item: { contains: q, mode: 'insensitive' }, isAdjustment: false, ...(amount ? { total: amount } : {}), ...(range ? { date: range } : {}) },
            orderBy: { date: 'desc' },
            take: LIMIT,
          })
        : [],
      q ? this.prisma.site.findMany({ where: { id: { in: siteIds } }, take: 10, select: { id: true, name: true, districtId: true } }) : [],
    ]);
    const siteName = new Map((await this.prisma.site.findMany({ where: { id: { in: [...orders.map((o) => o.siteId), ...bills.map((b) => b.siteId), ...items.map((i) => i.siteId)] } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
    // which line of an order matched, so the result can show it
    const lower = q.toLowerCase();
    const matchedLine = (content: any) => (q ? ((content?.lines ?? []) as any[]).find((l) => String(l.description ?? '').toLowerCase().includes(lower))?.description ?? null : null);
    return {
      q,
      orders: orders.map((o) => ({
        id: o.id,
        type: o.type,
        status: o.status,
        number: o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : null,
        draftRef: `DRAFT-${String(o.seqId).padStart(4, '0')}`,
        date: toLocalIso(o.docDate),
        site: siteName.get(o.siteId) ?? '',
        vendor: (o.content as any)?.vendor?.name ?? '',
        total: Number(o.grandTotal),
        matchedLine: matchedLine(o.content),
      })),
      bills: bills.map((b) => ({ ...b, billDate: b.billDate ? toLocalIso(b.billDate) : null, grandTotal: b.grandTotal == null ? null : Number(b.grandTotal), site: siteName.get(b.siteId) ?? '' })),
      items: items.map((i) => ({
        id: i.id,
        orderId: i.orderId,
        item: i.item,
        date: toLocalIso(i.date),
        site: siteName.get(i.siteId) ?? '',
        vendor: i.vendorName,
        poNumber: `${i.poNumber}${i.revision ? `-R${i.revision}` : ''}`,
        qty: i.qty == null ? null : Number(i.qty),
        unit: i.unit,
        rate: i.rate == null ? null : Number(i.rate),
        total: Number(i.total),
      })),
      sites,
    };
  }
}
