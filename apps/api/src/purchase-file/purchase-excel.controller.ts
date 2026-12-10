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
import { contentTotals, DocumentsService } from '../documents/documents.service';
import { estimateDateOf, ratesLabel } from './estimate.controller';
import { dateRange, ReportFilter } from '../reports/reports.controller';
import { Report, ReportColumn, reportHtml, reportXlsx } from '../reports/report-output';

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
  constructor(private prisma: PrismaService, private audit: AuditService, private docs: DocumentsService) {}

  @Get('orders/:id/purchase-file.xlsx')
  async one(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.oneAs(u, id, res, 'xlsx');
  }

  /** The same tables as the Excel, as one PDF report (the full documents are in purchase-file.pdf). */
  @Get('orders/:id/purchase-report.pdf')
  async onePdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.oneAs(u, id, res, 'pdf');
  }

  private async oneAs(u: AuthUser, id: string, res: Response, format: 'xlsx' | 'pdf') {
    const o = await this.prisma.order.findUnique({ where: { id }, select: { id: true, districtId: true, number: true, seqId: true, type: true } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    const name = (o.number ?? `DRAFT-${String(o.seqId).padStart(4, '0')}`).replace(/[^\w-]+/g, '_');
    await this.send(u, res, { id }, `Purchase-${name}`, [['Order', o.number ?? `DRAFT-${String(o.seqId).padStart(4, '0')}`]], format);
  }

  @Get('purchase-files/export.xlsx')
  async many(@CurrentUser() u: AuthUser, @Query() f: ReportFilter & { status?: string }, @Res() res: Response) {
    await this.manyAs(u, f, res, 'xlsx');
  }

  /** Everything in one PDF report: summary, bill items, estimates, order items and workbook rows. */
  @Get('purchase-files/export.pdf')
  async manyPdf(@CurrentUser() u: AuthUser, @Query() f: ReportFilter & { status?: string }, @Res() res: Response) {
    await this.manyAs(u, f, res, 'pdf');
  }

  private async manyAs(u: AuthUser, f: ReportFilter & { status?: string }, res: Response, format: 'xlsx' | 'pdf') {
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
    await this.send(u, res, where, `Purchases${f.fy ? `-${f.fy}` : ''}`, filters, format);
  }

  private async send(u: AuthUser, res: Response, where: Prisma.OrderWhereInput, fileName: string, filters: [string, string][], format: 'xlsx' | 'pdf') {
    const orders = await this.prisma.order.findMany({ where, orderBy: [{ docDate: 'asc' }, { seqId: 'asc' }], take: MAX_ORDERS + 1 });
    if (orders.length > MAX_ORDERS) throw fail.bad(`More than ${MAX_ORDERS} orders match.`, 'Pick a shorter date range or one site.');
    const ids = orders.map((o) => o.id);
    const billIds = orders.map((o) => o.billId).filter((x): x is string => !!x);
    const [bills, estimates, wb, sites, districts] = await Promise.all([
      this.prisma.bill.findMany({ where: { id: { in: billIds } } }),
      this.prisma.estimate.findMany({ where: { OR: [{ orderId: { in: ids } }, { billId: { in: billIds } }] }, orderBy: { createdAt: 'asc' } }),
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
      const es = estimates.filter((x) => x.orderId === o.id || (!!o.billId && x.billId === o.billId));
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
        estimateNo: es.map((e) => e.number).join(', ') || null,
        estimateDate: es[0] ? estimateDateOf(es[0]).split('-').reverse().join('-') : '',
        estimateTotal: es.map((e) => `${Number(e.grandTotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })} (${ratesLabel(e.content as any)})`).join('; ') || null,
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
      for (const e of es) estRows.push(...itemRows(e.content as Content, { orderNo, estimateNo: e.number, estimateDate: estimateDateOf(e).split('-').reverse().join('-'), rates: ratesLabel(e.content as any) }));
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
            { key: 'estimateTotal', label: 'Estimate totals' },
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
          total: { site: 'Total', billTotal: sum(summary, 'billTotal'), orderTaxable: sum(summary, 'orderTaxable'), orderGst: sum(summary, 'orderGst'), orderTotal: sum(summary, 'orderTotal'), workbookTotal: sum(summary, 'workbookTotal') },
        },
        {
          title: 'Bill items',
          columns: [{ key: 'orderNo', label: 'Order no.' }, { key: 'billNo', label: 'Bill no.' }, { key: 'billDate', label: 'Bill date', type: 'date' }, { key: 'vendor', label: 'Store' }, ...ITEM_COLS],
          rows: billRows,
          total: { orderNo: 'Total', amount: sum(billRows, 'amount') },
        },
        {
          title: 'Internal estimate items',
          columns: [{ key: 'orderNo', label: 'Order no.' }, { key: 'estimateNo', label: 'Estimate no.' }, { key: 'estimateDate', label: 'Estimate date', type: 'date' }, { key: 'rates', label: 'Rates' }, ...ITEM_COLS],
          rows: estRows,
          // several estimates of one purchase are alternatives, so their lines are not added up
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
    await this.audit.log(u, 'EXPORT', 'Order', ids.length === 1 ? ids[0] : null, null, { format, what: 'purchase-file', orders: ids.length });
    if (format === 'pdf') {
      const entityId = orders[0]?.entityId ?? (await this.prisma.entity.findFirst({ where: { active: true }, orderBy: { createdAt: 'asc' } }))?.id;
      if (!entityId) throw fail.bad('No organisation is set up.');
      const entity = await this.prisma.entity.findUniqueOrThrow({ where: { id: entityId } });
      const cfg = (await this.docs.templateFor(entity.id)).config;
      const lh = await this.docs.letterhead(entity, cfg, null);
      const pdf = await this.docs.renderPdf(reportHtml(report, lh, cfg), report.title, { landscape: true });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${fileName}.pdf"`);
      res.send(pdf);
      return;
    }
    const buf = await reportXlsx(report);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}.xlsx"`);
    res.send(buf);
  }
}
