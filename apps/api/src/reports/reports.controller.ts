import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Order, Prisma } from '@prisma/client';
import { displayDate, toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { contentTotals, DocumentsService } from '../documents/documents.service';
import { Report, ReportTable, reportHtml, reportXlsx } from './report-output';

export interface ReportFilter {
  fy?: string;
  from?: string;
  to?: string;
  districtId?: string;
  siteId?: string;
  type?: string;
}

export const REPORTS = [
  { kind: 'po-register', title: 'PO / WO register by district' },
  { kind: 'vendor-spend', title: 'Store / vendor-wise spend' },
  { kind: 'site-spend', title: 'Site-wise spend' },
  { kind: 'gst-summary', title: 'GST summary' },
  { kind: 'pending-approvals', title: 'Pending approvals' },
  { kind: 'cancelled', title: 'Cancelled orders' },
  { kind: 'extraction', title: 'Bill reading: path and accuracy' },
] as const;

const r2 = (n: number) => Math.round(n * 100) / 100;
const IST = '+05:30';

/** Order-date range from a financial year label ("26-27") and/or from/to (yyyy-mm-dd), as India calendar days. */
export function dateRange(f: ReportFilter): Prisma.DateTimeFilter | undefined {
  const d: Prisma.DateTimeFilter = {};
  const m = /^(\d{2})-(\d{2})$/.exec(f.fy ?? '');
  if (m) {
    const y = 2000 + Number(m[1]);
    d.gte = new Date(`${y}-04-01T00:00:00${IST}`);
    d.lt = new Date(`${y + 1}-04-01T00:00:00${IST}`);
  }
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) d.gte = new Date(`${f.from}T00:00:00${IST}`);
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) d.lt = new Date(new Date(`${f.to}T00:00:00${IST}`).getTime() + 86400000);
  return Object.keys(d).length ? d : undefined;
}

/**
 * S17 Reports. Each report is built once and returned as JSON (screen), Excel or PDF.
 * Scope: district access as everywhere; Staff see only orders they created ("own items").
 */
@ApiTags('reports')
@Controller('reports')
export class ReportsController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private audit: AuditService) {}

  @Get()
  list() {
    return REPORTS;
  }

  private orderWhere(u: AuthUser, f: ReportFilter, extra: Prisma.OrderWhereInput = {}): Prisma.OrderWhereInput {
    if (f.districtId) assertDistrict(u, f.districtId);
    const docDate = dateRange(f);
    return {
      ...(districtWhere(u) as any),
      ...(u.role === 'STAFF' ? { createdById: u.id } : {}),
      ...(f.districtId ? { districtId: f.districtId } : {}),
      ...(f.siteId ? { siteId: f.siteId } : {}),
      ...(f.type === 'PO' || f.type === 'WO' ? { type: f.type } : {}),
      ...(docDate ? { docDate } : {}),
      ...extra,
    };
  }

  private async names() {
    const [sites, districts, users] = await Promise.all([
      this.prisma.site.findMany({ select: { id: true, name: true } }),
      this.prisma.district.findMany({ select: { id: true, name: true, code: true } }),
      this.prisma.user.findMany({ select: { id: true, name: true } }),
    ]);
    return {
      site: new Map(sites.map((s) => [s.id, s.name])),
      district: new Map(districts.map((d) => [d.id, d.name])),
      user: new Map(users.map((x) => [x.id, x.name])),
    };
  }

  private async filterText(f: ReportFilter): Promise<[string, string][]> {
    const out: [string, string][] = [];
    if (f.fy) out.push(['Financial year', `20${f.fy}`]);
    if (f.from || f.to) out.push(['Order dates', `${f.from ? displayDate(f.from) : 'start'} to ${f.to ? displayDate(f.to) : 'today'}`]);
    if (f.districtId) out.push(['District', (await this.prisma.district.findUnique({ where: { id: f.districtId } }))?.name ?? '']);
    if (f.siteId) out.push(['Site', (await this.prisma.site.findUnique({ where: { id: f.siteId } }))?.name ?? '']);
    if (f.type === 'PO' || f.type === 'WO') out.push(['Type', f.type === 'PO' ? 'Purchase orders' : 'Work orders']);
    return out;
  }

  private num(o: Pick<Order, 'number' | 'revision' | 'seqId'>) {
    return o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : `DRAFT-${String(o.seqId).padStart(4, '0')}`;
  }

  async build(u: AuthUser, kind: string, f: ReportFilter): Promise<Report> {
    const def = REPORTS.find((r) => r.kind === kind);
    if (!def) throw fail.notFound('The report');
    const nm = await this.names();
    const tables: ReportTable[] = [];
    const vendorOf = (o: Order) => String((o.content as any)?.vendor?.name ?? '');

    if (kind === 'po-register') {
      const orders = await this.prisma.order.findMany({ where: this.orderWhere(u, f, { status: { in: ['APPROVED', 'CANCELLED'] } }), orderBy: [{ districtId: 'asc' }, { type: 'asc' }, { number: 'asc' }] });
      const rows = orders.map((o) => ({
        district: nm.district.get(o.districtId),
        number: this.num(o),
        type: o.type,
        date: toLocalIso(o.docDate),
        site: nm.site.get(o.siteId),
        vendor: vendorOf(o),
        billNo: (o.content as any)?.bill?.no ?? '',
        billDate: o.billDate ? toLocalIso(o.billDate) : '',
        taxable: Number(o.taxable),
        gst: Number(o.totalTax),
        total: Number(o.grandTotal),
        status: o.status === 'CANCELLED' ? 'Cancelled' : o.ratified ? 'Approved · ratified' : 'Approved',
      }));
      const live = rows.filter((r) => r.status !== 'Cancelled');
      tables.push({
        columns: [
          { key: 'district', label: 'District' },
          { key: 'number', label: 'Number' },
          { key: 'type', label: 'Type' },
          { key: 'date', label: 'Date', type: 'date' },
          { key: 'site', label: 'Site' },
          { key: 'vendor', label: 'Store / vendor' },
          { key: 'billNo', label: 'Bill no.' },
          { key: 'billDate', label: 'Bill date', type: 'date' },
          { key: 'taxable', label: 'Taxable', type: 'money' },
          { key: 'gst', label: 'GST', type: 'money' },
          { key: 'total', label: 'Total', type: 'money' },
          { key: 'status', label: 'Status' },
        ],
        rows,
        total: { district: `Total of ${live.length} approved`, taxable: r2(live.reduce((s, r) => s + r.taxable, 0)), gst: r2(live.reduce((s, r) => s + r.gst, 0)), total: r2(live.reduce((s, r) => s + r.total, 0)) },
        note: 'Cancelled orders keep their numbers and are listed, but are not added to the totals.',
      });
      const byDistrict = new Map<string, { district: string; orders: number; total: number; cancelled: number }>();
      for (const r of rows) {
        const g = byDistrict.get(r.district ?? '') ?? { district: r.district ?? '', orders: 0, total: 0, cancelled: 0 };
        if (r.status === 'Cancelled') g.cancelled++;
        else {
          g.orders++;
          g.total = r2(g.total + r.total);
        }
        byDistrict.set(g.district, g);
      }
      tables.push({
        title: 'By district',
        columns: [
          { key: 'district', label: 'District' },
          { key: 'orders', label: 'Approved', type: 'number' },
          { key: 'cancelled', label: 'Cancelled', type: 'number' },
          { key: 'total', label: 'Total', type: 'money' },
        ],
        rows: [...byDistrict.values()],
      });
    }

    if (kind === 'vendor-spend' || kind === 'site-spend') {
      const orders = await this.prisma.order.findMany({ where: this.orderWhere(u, f, { status: 'APPROVED' }) });
      const groups = new Map<string, { key: string; gstin?: string; district?: string; orders: number; taxable: number; gst: number; total: number }>();
      for (const o of orders) {
        const key = kind === 'vendor-spend' ? vendorOf(o) || '(no vendor)' : nm.site.get(o.siteId) ?? o.siteId;
        const g = groups.get(key) ?? { key, gstin: kind === 'vendor-spend' ? (o.content as any)?.vendor?.gstin ?? '' : undefined, district: kind === 'site-spend' ? nm.district.get(o.districtId) : undefined, orders: 0, taxable: 0, gst: 0, total: 0 };
        g.orders++;
        g.taxable = r2(g.taxable + Number(o.taxable));
        g.gst = r2(g.gst + Number(o.totalTax));
        g.total = r2(g.total + Number(o.grandTotal));
        groups.set(key, g);
      }
      const rows = [...groups.values()].sort((a, z) => z.total - a.total);
      const grand = rows.reduce((s, r) => s + r.total, 0);
      tables.push({
        columns: [
          { key: 'key', label: kind === 'vendor-spend' ? 'Store / vendor' : 'Site' },
          kind === 'vendor-spend' ? { key: 'gstin', label: 'GSTIN' } : { key: 'district', label: 'District' },
          { key: 'orders', label: 'Orders', type: 'number' },
          { key: 'taxable', label: 'Taxable', type: 'money' },
          { key: 'gst', label: 'GST', type: 'money' },
          { key: 'total', label: 'Total', type: 'money' },
          { key: 'share', label: 'Share', type: 'percent' },
        ],
        rows: rows.map((r) => ({ ...r, share: grand ? r2((r.total / grand) * 100) : 0 })),
        total: { key: 'Total', orders: rows.reduce((s, r) => s + r.orders, 0), taxable: r2(rows.reduce((s, r) => s + r.taxable, 0)), gst: r2(rows.reduce((s, r) => s + r.gst, 0)), total: r2(grand) },
      });
    }

    if (kind === 'gst-summary') {
      const orders = await this.prisma.order.findMany({ where: this.orderWhere(u, f, { status: 'APPROVED' }) });
      const byRate = new Map<number, { rate: number; taxable: number; cgst: number; sgst: number; igst: number }>();
      const byVendor = new Map<string, { vendor: string; gstin: string; taxable: number; cgst: number; sgst: number; igst: number }>();
      for (const o of orders) {
        const t = contentTotals(o.content as any);
        const vk = `${vendorOf(o)}|${(o.content as any)?.vendor?.gstin ?? ''}`;
        const v = byVendor.get(vk) ?? { vendor: vendorOf(o), gstin: (o.content as any)?.vendor?.gstin ?? '', taxable: 0, cgst: 0, sgst: 0, igst: 0 };
        for (const row of t.taxRows) {
          const g = byRate.get(row.rate) ?? { rate: row.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
          g.taxable = r2(g.taxable + row.taxable);
          g.cgst = r2(g.cgst + row.cgst);
          g.sgst = r2(g.sgst + row.sgst);
          g.igst = r2(g.igst + row.igst);
          byRate.set(row.rate, g);
          v.taxable = r2(v.taxable + row.taxable);
          v.cgst = r2(v.cgst + row.cgst);
          v.sgst = r2(v.sgst + row.sgst);
          v.igst = r2(v.igst + row.igst);
        }
        byVendor.set(vk, v);
      }
      const withTax = <T extends { cgst: number; sgst: number; igst: number }>(x: T) => ({ ...x, tax: r2(x.cgst + x.sgst + x.igst) });
      const rates = [...byRate.values()].sort((a, z) => a.rate - z.rate).map((x) => ({ ...withTax(x), rateLabel: `${x.rate}%` }));
      const sum = (rows: any[], k: string) => r2(rows.reduce((s, r) => s + (r[k] ?? 0), 0));
      tables.push({
        title: 'By GST rate',
        columns: [
          { key: 'rateLabel', label: 'GST rate' },
          { key: 'taxable', label: 'Taxable value', type: 'money' },
          { key: 'cgst', label: 'CGST', type: 'money' },
          { key: 'sgst', label: 'SGST', type: 'money' },
          { key: 'igst', label: 'IGST', type: 'money' },
          { key: 'tax', label: 'Total GST', type: 'money' },
        ],
        rows: rates,
        total: { rateLabel: 'Total', taxable: sum(rates, 'taxable'), cgst: sum(rates, 'cgst'), sgst: sum(rates, 'sgst'), igst: sum(rates, 'igst'), tax: sum(rates, 'tax') },
      });
      const vendors = [...byVendor.values()].map(withTax).sort((a, z) => z.tax - a.tax);
      tables.push({
        title: 'By store / vendor GSTIN',
        columns: [
          { key: 'vendor', label: 'Store / vendor' },
          { key: 'gstin', label: 'GSTIN' },
          { key: 'taxable', label: 'Taxable value', type: 'money' },
          { key: 'cgst', label: 'CGST', type: 'money' },
          { key: 'sgst', label: 'SGST', type: 'money' },
          { key: 'igst', label: 'IGST', type: 'money' },
          { key: 'tax', label: 'Total GST', type: 'money' },
        ],
        rows: vendors,
        note: 'From approved orders, as computed on each order (including any overrides recorded on it).',
      });
    }

    if (kind === 'pending-approvals') {
      const orders = await this.prisma.order.findMany({ where: this.orderWhere(u, f, { status: 'PENDING_APPROVAL' }), orderBy: { submittedAt: 'asc' } });
      const now = Date.now();
      tables.push({
        columns: [
          { key: 'ref', label: 'Reference' },
          { key: 'type', label: 'Type' },
          { key: 'submitted', label: 'Sent for approval', type: 'date' },
          { key: 'days', label: 'Days waiting', type: 'number' },
          { key: 'district', label: 'District' },
          { key: 'site', label: 'Site' },
          { key: 'vendor', label: 'Store / vendor' },
          { key: 'by', label: 'Made by' },
          { key: 'total', label: 'Total', type: 'money' },
        ],
        rows: orders.map((o) => ({
          id: o.id,
          ref: this.num(o),
          type: o.type,
          submitted: o.submittedAt ? toLocalIso(o.submittedAt) : '',
          days: o.submittedAt ? Math.floor((now - o.submittedAt.getTime()) / 86400000) : null,
          district: nm.district.get(o.districtId),
          site: nm.site.get(o.siteId),
          vendor: vendorOf(o),
          by: nm.user.get(o.createdById),
          total: Number(o.grandTotal),
        })),
        total: { ref: `${orders.length} waiting`, total: r2(orders.reduce((s, o) => s + Number(o.grandTotal), 0)) },
      });
    }

    if (kind === 'cancelled') {
      const orders = await this.prisma.order.findMany({ where: this.orderWhere(u, f, { status: 'CANCELLED' }), orderBy: { cancelledAt: 'desc' } });
      tables.push({
        columns: [
          { key: 'number', label: 'Number' },
          { key: 'type', label: 'Type' },
          { key: 'date', label: 'Order date', type: 'date' },
          { key: 'cancelledAt', label: 'Cancelled on', type: 'date' },
          { key: 'by', label: 'Cancelled by' },
          { key: 'reason', label: 'Reason' },
          { key: 'site', label: 'Site' },
          { key: 'vendor', label: 'Store / vendor' },
          { key: 'total', label: 'Total', type: 'money' },
        ],
        rows: orders.map((o) => ({
          id: o.id,
          number: this.num(o),
          type: o.type,
          date: toLocalIso(o.docDate),
          cancelledAt: o.cancelledAt ? toLocalIso(o.cancelledAt) : '',
          by: o.cancelledById ? nm.user.get(o.cancelledById) : '',
          reason: o.cancelReason ?? '',
          site: nm.site.get(o.siteId),
          vendor: vendorOf(o),
          total: Number(o.grandTotal),
        })),
        note: 'Numbers of cancelled orders are never given again.',
      });
    }

    if (kind === 'extraction') {
      const createdAt = dateRange(f);
      const billWhere: Prisma.BillWhereInput = {
        ...(districtWhere(u) as any),
        ...(u.role === 'STAFF' ? { createdById: u.id } : {}),
        ...(f.districtId ? { districtId: f.districtId } : {}),
        ...(f.siteId ? { siteId: f.siteId } : {}),
        ...(createdAt ? { createdAt } : {}),
      };
      const bills = await this.prisma.bill.findMany({ where: billWhere, select: { id: true, path: true, status: true } });
      const ids = bills.map((b) => b.id);
      const [logs, corrections] = await Promise.all([
        this.prisma.extractionLog.findMany({ where: { billId: { in: ids } }, select: { billId: true, path: true, gateOk: true, durationMs: true, inputTokens: true, outputTokens: true } }),
        this.prisma.vendorCorrection.findMany({ where: { billId: { in: ids } }, select: { billId: true, field: true } }),
      ]);
      const corrected = new Map<string, { header: number; lines: number; totals: number }>();
      for (const c of corrections) {
        const g = corrected.get(c.billId!) ?? { header: 0, lines: 0, totals: 0 };
        g[c.field.startsWith('header.') ? 'header' : c.field.startsWith('lines.') ? 'lines' : 'totals']++;
        corrected.set(c.billId!, g);
      }
      const paths = ['RULES', 'OCR', 'AI', 'MANUAL'] as const;
      const rows = paths.map((p) => {
        const finals = bills.filter((b) => b.path === p);
        const reviewed = finals.filter((b) => b.status === 'REVIEWED' || b.status === 'PO_CREATED');
        const clean = reviewed.filter((b) => !corrected.has(b.id));
        const tries = logs.filter((l) => l.path === p);
        return {
          path: { RULES: 'Typed PDF / DOCX (rules)', OCR: 'Scan / photo (OCR)', AI: 'AI reader', MANUAL: 'Entered by hand' }[p],
          bills: finals.length,
          share: bills.length ? r2((finals.length / bills.length) * 100) : 0,
          attempts: tries.length,
          gatePass: tries.length ? r2((tries.filter((l) => l.gateOk).length / tries.length) * 100) : null,
          avgSec: tries.length ? r2(tries.reduce((s, l) => s + l.durationMs, 0) / tries.length / 1000) : null,
          reviewed: reviewed.length,
          noEdits: reviewed.length ? r2((clean.length / reviewed.length) * 100) : null,
          headerFix: reviewed.reduce((s, b) => s + (corrected.get(b.id)?.header ?? 0), 0),
          lineFix: reviewed.reduce((s, b) => s + (corrected.get(b.id)?.lines ?? 0), 0),
        };
      });
      const ai = logs.filter((l) => l.path === 'AI');
      tables.push({
        columns: [
          { key: 'path', label: 'Read by' },
          { key: 'bills', label: 'Bills', type: 'number' },
          { key: 'share', label: 'Share', type: 'percent' },
          { key: 'attempts', label: 'Attempts', type: 'number' },
          { key: 'gatePass', label: 'Totals check passed', type: 'percent' },
          { key: 'avgSec', label: 'Avg. seconds', type: 'number' },
          { key: 'reviewed', label: 'Checked', type: 'number' },
          { key: 'noEdits', label: 'Checked without edits', type: 'percent' },
          { key: 'headerFix', label: 'Header fixes', type: 'number' },
          { key: 'lineFix', label: 'Line fixes', type: 'number' },
        ],
        rows,
        total: { path: 'All bills', bills: bills.length, attempts: logs.length, reviewed: rows.reduce((s, r) => s + r.reviewed, 0), headerFix: rows.reduce((s, r) => s + r.headerFix, 0), lineFix: rows.reduce((s, r) => s + r.lineFix, 0) },
        note: `Bills needing the AI reader: ${bills.length ? r2((bills.filter((b) => b.path === 'AI').length / bills.length) * 100) : 0}%. AI tokens: ${ai.reduce((s, l) => s + (l.inputTokens ?? 0), 0)} in, ${ai.reduce((s, l) => s + (l.outputTokens ?? 0), 0)} out. Dates here are upload dates. Field-level accuracy against labelled samples is measured by "npm run eval".`,
      });
    }

    return { kind, title: def.title, filters: await this.filterText(f), tables, generatedAt: new Date() };
  }

  @Get(':kind')
  async get(@CurrentUser() u: AuthUser, @Param('kind') kind: string, @Query() q: ReportFilter & { format?: string }, @Res() res: Response) {
    const r = await this.build(u, kind, q);
    if (q.format === 'xlsx') {
      const buf = await reportXlsx(r);
      await this.audit.log(u, 'EXPORT', 'Report', kind, null, { format: 'xlsx', filter: q });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${kind}-${toLocalIso(new Date())}.xlsx"`);
      return res.send(buf);
    }
    if (q.format === 'pdf') {
      const entity = await this.prisma.entity.findFirst({ where: { active: true }, orderBy: { createdAt: 'asc' } });
      if (!entity) throw fail.bad('No organisation is set up.');
      const cfg = (await this.docs.templateFor(entity.id)).config;
      const lh = await this.docs.letterhead(entity, cfg, null);
      const pdf = await this.docs.renderPdf(reportHtml(r, lh, cfg), r.title, { landscape: true });
      await this.audit.log(u, 'EXPORT', 'Report', kind, null, { format: 'pdf', filter: q });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${kind}-${toLocalIso(new Date())}.pdf"`);
      return res.send(pdf);
    }
    return res.json(r);
  }
}
