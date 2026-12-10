import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { DocCharge, DocLine, toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { contentTotals } from '../documents/documents.service';
import { dateRange, ReportFilter } from '../reports/reports.controller';
import { Report, ReportColumn, reportXlsx } from '../reports/report-output';

const MAX_ORDERS = 1000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? null : Number(d));
const day = (d: Date | null | undefined) => (d ? toLocalIso(d) : null);

type Content = { lines?: DocLine[]; charges?: DocCharge[]; supplyType?: any; overrides?: any; roundToRupee?: boolean; amountInWords?: string | null };

const ITEM_COLS: ReportColumn[] = [
  { key: 'sno', label: 'S.No', type: 'number' },
  { key: 'description', label: 'Item' },
  { key: 'hsn', label: 'HSN/SAC' },
  { key: 'unit', label: 'Unit' },
  { key: 'qty', label: 'Qty', type: 'number' },
  { key: 'rate', label: 'Rate', type: 'money' },
  { key: 'discountPct', label: 'Disc %', type: 'percent' },
  { key: 'gstRate', label: 'GST %', type: 'percent' },
  { key: 'amount', label: 'Amount', type: 'money' },
];

/** Item lines plus charges of one document, with the amounts as the document computes them. */
function itemRows(c: Content | null | undefined, lead: Record<string, unknown>) {
  if (!c) return [];
  const t = contentTotals(c as any);
  const rows: Record<string, unknown>[] = (c.lines ?? []).map((l, i) => ({
    ...lead,
    sno: i + 1,
    description: l.description,
    hsn: l.hsn ?? null,
    unit: l.unit ?? null,
    qty: l.qty ?? null,
    rate: l.rate ?? null,
    discountPct: l.discountPct || null,
    gstRate: l.gstRate ?? null,
    amount: r2(t.lineAmounts[i] ?? 0),
  }));
  for (const ch of c.charges ?? []) if (ch.amount) rows.push({ ...lead, description: ch.label, gstRate: ch.gstRate ?? null, amount: r2(ch.amount) });
  return rows;
}

/**
 * One Excel file with the whole purchase record: a summary row per purchase, then the bill's items,
 * the internal estimate's items, the PO/WO items and the workbook entries, each on its own sheet.
 * For one order (orders/:id/purchase-file.xlsx) or for many by year, dates, district, site and type.
 */
@ApiTags('purchase-file')
@Controller()
export class PurchaseExcelController {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  @Get('orders/:id/purchase-file.xlsx')
  async one(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    const o = await this.prisma.order.findUnique({ where: { id }, select: { id: true, districtId: true, number: true, seqId: true, type: true } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    const name = (o.number ?? `DRAFT-${String(o.seqId).padStart(4, '0')}`).replace(/[^\w-]+/g, '_');
    await this.send(u, res, { id }, `Purchase-${name}.xlsx`, [['Order', o.number ?? `DRAFT-${String(o.seqId).padStart(4, '0')}`]]);
  }

  @Get('purchase-files/export.xlsx')
  async many(@CurrentUser() u: AuthUser, @Query() f: ReportFilter & { status?: string }, @Res() res: Response) {
    if (f.districtId) assertDistrict(u, f.districtId);
    const docDate = dateRange(f);
    const where: Prisma.OrderWhereInput = {
      ...(districtWhere(u) as any),
      ...(u.role === 'STAFF' ? { createdById: u.id } : {}),
      ...(f.districtId ? { districtId: f.districtId } : {}),
      ...(f.siteId ? { siteId: f.siteId } : {}),
      ...(f.type === 'PO' || f.type === 'WO' ? { type: f.type } : {}),
      ...(f.status === 'APPROVED' ? { status: 'APPROVED' } : { status: { not: 'CANCELLED' } }),
      ...(docDate ? { docDate } : {}),
    };
    const filters: [string, string][] = [];
    if (f.fy) filters.push(['Year', `20${f.fy}`]);
    if (f.from || f.to) filters.push(['Dates', `${f.from ?? '…'} to ${f.to ?? '…'}`]);
    if (f.siteId) filters.push(['Site', (await this.prisma.site.findUnique({ where: { id: f.siteId } }))?.name ?? '']);
    await this.send(u, res, where, `Purchases${f.fy ? `-${f.fy}` : ''}.xlsx`, filters);
  }

  private async send(u: AuthUser, res: Response, where: Prisma.OrderWhereInput, fileName: string, filters: [string, string][]) {
    const orders = await this.prisma.order.findMany({ where, orderBy: [{ docDate: 'asc' }, { seqId: 'asc' }], take: MAX_ORDERS + 1 });
    if (orders.length > MAX_ORDERS) throw fail.bad(`More than ${MAX_ORDERS} orders match.`, 'Pick a shorter date range or one site.');
    const ids = orders.map((o) => o.id);
    const billIds = orders.map((o) => o.billId).filter((x): x is string => !!x);
    const [bills, estimates, wb, sites, districts] = await Promise.all([
      this.prisma.bill.findMany({ where: { id: { in: billIds } } }),
      this.prisma.estimate.findMany({ where: { OR: [{ orderId: { in: ids } }, { billId: { in: billIds } }] } }),
      this.prisma.workbookEntry.findMany({ where: { orderId: { in: ids } }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
      this.prisma.site.findMany({ where: { id: { in: [...new Set(orders.map((o) => o.siteId))] } }, select: { id: true, name: true } }),
      this.prisma.district.findMany({ where: { id: { in: [...new Set(orders.map((o) => o.districtId))] } }, select: { id: true, name: true } }),
    ]);
    const siteName = new Map(sites.map((s) => [s.id, s.name]));
    const districtName = new Map(districts.map((d) => [d.id, d.name]));
    const billOf = new Map(bills.map((b) => [b.id, b]));

    const summary: Record<string, unknown>[] = [];
    const billRows: Record<string, unknown>[] = [];
    const estRows: Record<string, unknown>[] = [];
    const orderRows: Record<string, unknown>[] = [];
    for (const o of orders) {
      const orderNo = o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : `DRAFT-${String(o.seqId).padStart(4, '0')}`;
      const b = o.billId ? billOf.get(o.billId) : undefined;
      const e = estimates.find((x) => x.orderId === o.id) ?? (o.billId ? estimates.find((x) => x.billId === o.billId) : undefined);
      const bt = b?.data ? contentTotals(b.data as any) : null;
      const ot = contentTotals(o.content as any);
      const vendor = (o.content as any)?.vendor?.name ?? b?.vendorName ?? '';
      const wbo = wb.filter((r) => r.orderId === o.id);
      summary.push({
        site: siteName.get(o.siteId),
        district: districtName.get(o.districtId),
        vendor,
        billNo: b?.billNo ?? null,
        billDate: day(b?.billDate),
        billTotal: bt ? r2(bt.grandTotal) : num(b?.grandTotal),
        estimateNo: e?.number ?? null,
        estimateDate: day(e?.createdAt),
        estimateTotal: num(e?.grandTotal),
        type: o.type,
        orderNo,
        orderDate: day(o.docDate),
        status: o.status.replace(/_/g, ' ').toLowerCase(),
        orderTaxable: r2(ot.taxable),
        orderGst: r2(ot.totalTax),
        orderTotal: r2(ot.grandTotal),
        ratified: o.ratified ? 'Yes' : '',
        workbookRows: wbo.length,
        workbookTotal: wbo.length ? r2(wbo.reduce((s, r) => s + Number(r.total), 0)) : null,
      });
      if (b) billRows.push(...itemRows(b.data as Content, { orderNo, billNo: b.billNo, billDate: day(b.billDate), vendor: b.vendorName }));
      if (e) estRows.push(...itemRows(e.content as Content, { orderNo, estimateNo: e.number, estimateDate: day(e.createdAt) }));
      orderRows.push(...itemRows(o.content as Content, { orderNo, type: o.type, orderDate: day(o.docDate), vendor }));
    }
    const sum = (rows: Record<string, unknown>[], k: string) => r2(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0));

    const report: Report = {
      kind: 'purchase-file',
      title: 'Purchases: bill, internal estimate, order and workbook',
      filters,
      generatedAt: new Date(),
      tables: [
        {
          title: 'Summary',
          columns: [
            { key: 'site', label: 'Site' },
            { key: 'district', label: 'District' },
            { key: 'vendor', label: 'Store / contractor' },
            { key: 'billNo', label: 'Bill no.' },
            { key: 'billDate', label: 'Bill date', type: 'date' },
            { key: 'billTotal', label: 'Bill total', type: 'money' },
            { key: 'estimateNo', label: 'Estimate no.' },
            { key: 'estimateDate', label: 'Estimate date', type: 'date' },
            { key: 'estimateTotal', label: 'Estimate total', type: 'money' },
            { key: 'type', label: 'PO / WO' },
            { key: 'orderNo', label: 'Order no.' },
            { key: 'orderDate', label: 'Order date', type: 'date' },
            { key: 'status', label: 'Status' },
            { key: 'orderTaxable', label: 'Order taxable', type: 'money' },
            { key: 'orderGst', label: 'Order GST', type: 'money' },
            { key: 'orderTotal', label: 'Order total', type: 'money' },
            { key: 'ratified', label: 'Ratified after purchase' },
            { key: 'workbookRows', label: 'Workbook rows', type: 'number' },
            { key: 'workbookTotal', label: 'Workbook total', type: 'money' },
          ],
          rows: summary,
          total: { site: 'Total', billTotal: sum(summary, 'billTotal'), estimateTotal: sum(summary, 'estimateTotal'), orderTaxable: sum(summary, 'orderTaxable'), orderGst: sum(summary, 'orderGst'), orderTotal: sum(summary, 'orderTotal'), workbookTotal: sum(summary, 'workbookTotal') },
        },
        {
          title: 'Bill items',
          columns: [{ key: 'orderNo', label: 'Order no.' }, { key: 'billNo', label: 'Bill no.' }, { key: 'billDate', label: 'Bill date', type: 'date' }, { key: 'vendor', label: 'Store' }, ...ITEM_COLS],
          rows: billRows,
          total: { orderNo: 'Total', amount: sum(billRows, 'amount') },
        },
        {
          title: 'Internal estimate items',
          columns: [{ key: 'orderNo', label: 'Order no.' }, { key: 'estimateNo', label: 'Estimate no.' }, { key: 'estimateDate', label: 'Estimate date', type: 'date' }, ...ITEM_COLS],
          rows: estRows,
          total: { orderNo: 'Total', amount: sum(estRows, 'amount') },
        },
        {
          title: 'PO-WO items',
          columns: [{ key: 'orderNo', label: 'Order no.' }, { key: 'type', label: 'PO / WO' }, { key: 'orderDate', label: 'Order date', type: 'date' }, { key: 'vendor', label: 'Store / contractor' }, ...ITEM_COLS],
          rows: orderRows,
          total: { orderNo: 'Total', amount: sum(orderRows, 'amount') },
        },
        {
          title: 'Workbook',
          columns: [
            { key: 'date', label: 'Date', type: 'date' },
            { key: 'site', label: 'Site' },
            { key: 'vendor', label: 'Store' },
            { key: 'billNo', label: 'Bill no.' },
            { key: 'poNumber', label: 'Order no.' },
            { key: 'item', label: 'Item' },
            { key: 'hsn', label: 'HSN/SAC' },
            { key: 'unit', label: 'Unit' },
            { key: 'qty', label: 'Qty', type: 'number' },
            { key: 'rate', label: 'Rate', type: 'money' },
            { key: 'gstRate', label: 'GST %', type: 'percent' },
            { key: 'taxable', label: 'Taxable', type: 'money' },
            { key: 'gstAmount', label: 'GST', type: 'money' },
            { key: 'total', label: 'Total', type: 'money' },
            { key: 'category', label: 'Category' },
            { key: 'remarks', label: 'Remarks' },
          ],
          rows: wb.map((r) => ({
            date: day(r.date),
            site: siteName.get(r.siteId),
            vendor: r.vendorName,
            billNo: r.billNo,
            poNumber: `${r.poNumber}${r.revision ? `-R${r.revision}` : ''}${r.isAdjustment ? ' (adjustment)' : ''}`,
            item: r.item,
            hsn: r.hsn,
            unit: r.unit,
            qty: num(r.qty),
            rate: num(r.rate),
            gstRate: num(r.gstRate),
            taxable: num(r.taxable),
            gstAmount: num(r.gstAmount),
            total: num(r.total),
            category: r.category,
            remarks: r.remarks,
          })),
          total: { date: 'Total', taxable: r2(wb.reduce((s, r) => s + Number(r.taxable), 0)), gstAmount: r2(wb.reduce((s, r) => s + Number(r.gstAmount), 0)), total: r2(wb.reduce((s, r) => s + Number(r.total), 0)) },
        },
      ],
    };
    const buf = await reportXlsx(report);
    await this.audit.log(u, 'EXPORT', 'Order', ids.length === 1 ? ids[0] : null, null, { format: 'xlsx', what: 'purchase-file', orders: ids.length });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buf);
  }
}
