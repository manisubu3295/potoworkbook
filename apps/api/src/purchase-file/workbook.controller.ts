import { Body, Controller, Get, Param, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { displayDate, toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { DocumentsService } from '../documents/documents.service';
import { GroupTotal, workbookHtml, WorkbookRowView } from './render-file';

export interface WorkbookFilter {
  fy?: string;
  from?: string;
  to?: string;
  districtId?: string;
  siteId?: string;
  vendor?: string;
  item?: string;
  category?: string;
  orderId?: string;
}

const isoDay = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : undefined);

/** Date range of a financial year label such as "26-27" (1 April to 31 March). */
export function fyRange(fy?: string) {
  const m = /^(\d{2})-(\d{2})$/.exec(fy ?? '');
  if (!m) return null;
  const start = 2000 + Number(m[1]);
  return { gte: new Date(Date.UTC(start, 3, 1)), lte: new Date(Date.UTC(start + 1, 2, 31)) };
}

export function workbookWhere(u: AuthUser, f: WorkbookFilter): Prisma.WorkbookEntryWhereInput {
  const date: Prisma.DateTimeFilter = { ...(fyRange(f.fy) ?? {}) };
  const from = isoDay(f.from);
  const to = isoDay(f.to);
  if (from) date.gte = from;
  if (to) date.lte = to;
  return {
    ...(districtWhere(u) as any),
    ...(f.districtId ? { districtId: f.districtId } : {}),
    ...(f.siteId ? { siteId: f.siteId } : {}),
    ...(f.orderId ? { orderId: f.orderId } : {}),
    ...(f.vendor ? { vendorName: { contains: f.vendor.trim(), mode: 'insensitive' } } : {}),
    ...(f.item ? { item: { contains: f.item.trim(), mode: 'insensitive' } } : {}),
    ...(f.category ? (f.category === '(none)' ? { category: null } : { category: f.category }) : {}),
    ...(Object.keys(date).length ? { date } : {}),
  };
}

const n = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));

/**
 * Workbook (inward item register). Rows are made when an order is approved and reversed by adjusting
 * entries when it is amended or cancelled. Category and remarks are editable (audited); amounts are not:
 * they always follow the approved order.
 */
@ApiTags('workbook')
@Controller('workbook')
export class WorkbookController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private audit: AuditService) {}

  private async names(rows: { siteId: string; districtId: string }[]) {
    const [sites, districts] = await Promise.all([
      this.prisma.site.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.siteId))] } }, select: { id: true, name: true } }),
      this.prisma.district.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.districtId))] } }, select: { id: true, name: true } }),
    ]);
    return { site: new Map(sites.map((s) => [s.id, s.name])), district: new Map(districts.map((d) => [d.id, d.name])) };
  }

  private async view(rows: Awaited<ReturnType<PrismaService['workbookEntry']['findMany']>>): Promise<(WorkbookRowView & { id: string; orderId: string; billId: string | null; siteId: string })[]> {
    const nm = await this.names(rows);
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      billId: r.billId,
      siteId: r.siteId,
      date: toLocalIso(r.date),
      site: nm.site.get(r.siteId) ?? '',
      district: nm.district.get(r.districtId) ?? '',
      vendorName: r.vendorName,
      billNo: r.billNo,
      poNumber: `${r.poNumber}${r.revision ? `-R${r.revision}` : ''}`,
      item: r.item,
      hsn: r.hsn,
      unit: r.unit,
      qty: n(r.qty),
      rate: n(r.rate),
      gstRate: n(r.gstRate),
      taxable: Number(r.taxable),
      gstAmount: Number(r.gstAmount),
      total: Number(r.total),
      category: r.category,
      remarks: r.remarks,
      isAdjustment: r.isAdjustment,
    }));
  }

  @Get()
  async list(@CurrentUser() u: AuthUser, @Query() q: WorkbookFilter & { page?: string; pageSize?: string; sort?: string }) {
    const where = workbookWhere(u, q);
    const pageSize = Math.min(Math.max(Number(q.pageSize) || 50, 10), 200);
    const page = Math.max(Number(q.page) || 1, 1);
    const [rows, count, agg, categories] = await Promise.all([
      this.prisma.workbookEntry.findMany({ where, orderBy: q.sort === 'date-asc' ? [{ date: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] : [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.workbookEntry.count({ where }),
      this.prisma.workbookEntry.aggregate({ where, _sum: { taxable: true, gstAmount: true, total: true } }),
      this.prisma.workbookEntry.findMany({ where: districtWhere(u) as any, distinct: ['category'], select: { category: true } }),
    ]);
    return {
      rows: await this.view(rows),
      count,
      page,
      pageSize,
      totals: { taxable: n(agg._sum.taxable) ?? 0, gstAmount: n(agg._sum.gstAmount) ?? 0, total: n(agg._sum.total) ?? 0 },
      categories: categories.map((c) => c.category).filter((c): c is string => !!c).sort(),
    };
  }

  /** Totals by site, vendor, item or category (adjusting entries net off automatically). */
  async groupTotals(u: AuthUser, f: WorkbookFilter, by: 'site' | 'vendor' | 'item' | 'category'): Promise<GroupTotal[]> {
    const field = by === 'site' ? 'siteId' : by === 'vendor' ? 'vendorName' : by === 'item' ? 'item' : 'category';
    const g = await this.prisma.workbookEntry.groupBy({
      by: [field] as any,
      where: workbookWhere(u, f),
      _sum: { taxable: true, gstAmount: true, total: true },
      _count: { _all: true },
    });
    let label = (k: any) => (k == null || k === '' ? '(none)' : String(k));
    if (by === 'site') {
      const sites = await this.prisma.site.findMany({ where: { id: { in: g.map((x: any) => x.siteId) } }, select: { id: true, name: true } });
      const m = new Map(sites.map((s) => [s.id, s.name]));
      label = (k) => m.get(k) ?? String(k);
    }
    return g
      .map((x: any) => ({ key: label(x[field]), rows: x._count._all, taxable: n(x._sum.taxable) ?? 0, gstAmount: n(x._sum.gstAmount) ?? 0, total: n(x._sum.total) ?? 0 }))
      .sort((a, z) => z.total - a.total);
  }

  @Get('totals')
  async totals(@CurrentUser() u: AuthUser, @Query() q: WorkbookFilter & { by?: string }) {
    const by = (['site', 'vendor', 'item', 'category'] as const).find((b) => b === q.by) ?? 'site';
    return { by, totals: await this.groupTotals(u, q, by) };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put(':id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { category?: string | null; remarks?: string | null }) {
    const r = await this.prisma.workbookEntry.findUnique({ where: { id } });
    if (!r) throw fail.notFound('The workbook row');
    assertDistrict(u, r.districtId);
    const data: { category?: string | null; remarks?: string | null } = {};
    if (body.category !== undefined) data.category = body.category?.trim().slice(0, 80) || null;
    if (body.remarks !== undefined) data.remarks = body.remarks?.trim().slice(0, 500) || null;
    if (!Object.keys(data).length) throw fail.bad('Nothing to change.', 'Only category and remarks can be edited; amounts follow the approved order.');
    const updated = await this.prisma.workbookEntry.update({ where: { id }, data });
    await this.audit.log(u, 'EDIT', 'WorkbookEntry', id, { category: r.category, remarks: r.remarks }, { category: updated.category, remarks: updated.remarks });
    return { ok: true, category: updated.category, remarks: updated.remarks };
  }

  private filterText(f: WorkbookFilter, extra: Record<string, string | undefined>) {
    const parts: [string, string][] = [];
    if (f.fy) parts.push(['Financial year', `20${f.fy}`]);
    if (f.from || f.to) parts.push(['Dates', `${f.from ? displayDate(f.from) : 'start'} to ${f.to ? displayDate(f.to) : 'today'}`]);
    for (const [k, v] of Object.entries(extra)) if (v) parts.push([k, v]);
    if (f.vendor) parts.push(['Store / vendor contains', f.vendor]);
    if (f.item) parts.push(['Item contains', f.item]);
    if (f.category) parts.push(['Category', f.category]);
    return parts;
  }

  private async filterNames(f: WorkbookFilter) {
    const [d, s] = await Promise.all([
      f.districtId ? this.prisma.district.findUnique({ where: { id: f.districtId }, select: { name: true } }) : null,
      f.siteId ? this.prisma.site.findUnique({ where: { id: f.siteId }, select: { name: true } }) : null,
    ]);
    return { District: d?.name, Site: s?.name };
  }

  @Get('export.xlsx')
  async excel(@CurrentUser() u: AuthUser, @Query() q: WorkbookFilter, @Res() res: Response) {
    const ExcelJS = await import('exceljs');
    const rows = await this.view(await this.prisma.workbookEntry.findMany({ where: workbookWhere(u, q), orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], take: 50000 }));
    const wb = new ExcelJS.Workbook();
    wb.creator = 'PO Workbook';
    const ws = wb.addWorksheet('Workbook', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'Date', key: 'date', width: 12 },
      { header: 'District', key: 'district', width: 16 },
      { header: 'Site', key: 'site', width: 22 },
      { header: 'Store / vendor', key: 'vendorName', width: 28 },
      { header: 'Bill no.', key: 'billNo', width: 14 },
      { header: 'PO / WO no.', key: 'poNumber', width: 20 },
      { header: 'Item', key: 'item', width: 40 },
      { header: 'HSN', key: 'hsn', width: 10 },
      { header: 'Unit', key: 'unit', width: 8 },
      { header: 'Qty', key: 'qty', width: 10 },
      { header: 'Rate', key: 'rate', width: 12 },
      { header: 'GST %', key: 'gstRate', width: 8 },
      { header: 'Taxable', key: 'taxable', width: 14 },
      { header: 'GST', key: 'gstAmount', width: 12 },
      { header: 'Total', key: 'total', width: 14 },
      { header: 'Category', key: 'category', width: 16 },
      { header: 'Remarks', key: 'remarks', width: 30 },
      { header: 'Adjusting entry', key: 'adj', width: 10 },
    ];
    for (const r of rows) ws.addRow({ ...r, date: r.date ? new Date(`${r.date}T00:00:00Z`) : null, adj: r.isAdjustment ? 'Yes' : '' });
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A6E' } };
    ws.getColumn('date').numFmt = 'dd-mm-yyyy';
    for (const k of ['rate', 'taxable', 'gstAmount', 'total']) ws.getColumn(k).numFmt = '#,##,##0.00';
    const last = rows.length + 1;
    if (rows.length) {
      const tot = ws.addRow({ item: 'Total', taxable: { formula: `SUM(M2:M${last})` }, gstAmount: { formula: `SUM(N2:N${last})` }, total: { formula: `SUM(O2:O${last})` } });
      tot.font = { bold: true };
    }
    for (const by of ['site', 'vendor', 'item', 'category'] as const) {
      const s = wb.addWorksheet(`By ${by}`);
      s.columns = [
        { header: by[0].toUpperCase() + by.slice(1), key: 'key', width: 36 },
        { header: 'Rows', key: 'rows', width: 8 },
        { header: 'Taxable', key: 'taxable', width: 14 },
        { header: 'GST', key: 'gstAmount', width: 12 },
        { header: 'Total', key: 'total', width: 14 },
      ];
      for (const t of await this.groupTotals(u, q, by)) s.addRow(t);
      s.getRow(1).font = { bold: true };
      for (const k of ['taxable', 'gstAmount', 'total']) s.getColumn(k).numFmt = '#,##,##0.00';
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    await this.audit.log(u, 'EXPORT', 'Workbook', null, null, { format: 'xlsx', rows: rows.length, filter: q });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Workbook-${toLocalIso(new Date())}.xlsx"`);
    res.send(buf);
  }

  /** Workbook report (PDF): the filtered rows and totals by site, store/vendor and category. */
  @Get('report.pdf')
  async report(@CurrentUser() u: AuthUser, @Query() q: WorkbookFilter, @Res() res: Response) {
    const where = workbookWhere(u, q);
    const LIMIT = 3000;
    const [raw, count] = await Promise.all([
      this.prisma.workbookEntry.findMany({ where, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], take: LIMIT }),
      this.prisma.workbookEntry.count({ where }),
    ]);
    const rows = await this.view(raw);
    const entity = await this.prisma.entity.findFirst({ where: { active: true }, orderBy: { createdAt: 'asc' } });
    if (!entity) throw fail.bad('No organisation is set up.');
    const cfg = (await this.docs.templateFor(entity.id)).config;
    const lh = await this.docs.letterhead(entity, cfg, null);
    const [bySite, byVendor, byCategory] = await Promise.all([this.groupTotals(u, q, 'site'), this.groupTotals(u, q, 'vendor'), this.groupTotals(u, q, 'category')]);
    const html = workbookHtml({
      letterhead: lh,
      template: cfg,
      title: 'WORKBOOK REPORT (ITEM REGISTER)',
      meta: [...this.filterText(q, await this.filterNames(q)), ['Prepared on', displayDate(new Date())]],
      rows,
      fields: (await this.docs.pdfFields()).workbook,
      showSite: !q.siteId,
      groups: [
        { title: 'Totals by site', totals: q.siteId ? [] : bySite },
        { title: 'Totals by store / vendor', totals: byVendor },
        { title: 'Totals by category', totals: byCategory },
      ],
      truncated: count > LIMIT ? count : undefined,
      landscape: true,
    });
    const pdf = await this.docs.renderPdf(html, 'Workbook report', { landscape: true });
    await this.audit.log(u, 'EXPORT', 'Workbook', null, null, { format: 'pdf', rows: count, filter: q });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Workbook-report-${toLocalIso(new Date())}.pdf"`);
    res.send(pdf);
  }
}
