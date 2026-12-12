import { Body, Controller, Get, Module, Param, Post, Query, Res } from '@nestjs/common';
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
import { DocumentsModule } from '../documents/documents.module';
import { DocumentsService } from '../documents/documents.service';
import { Report, reportHtml, reportXlsx } from '../reports/report-output';
import { stockDetailRows, stockDetailsXlsx } from './stock-details';

/** Same item, however it was typed: "TMT Bar  12mm" and "tmt bar 12mm" share one stock line (per unit). */
export function stockKey(item: string, unit?: string | null) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9஀-௿]+/g, ' ').trim().replace(/\s+/g, ' ');
  return `${norm(item)}|${norm(unit ?? '')}`;
}

const isoDay = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;

interface Move {
  key: string;
  item: string;
  unit: string | null;
  date: string;
  qty: number; // + received, - issued
  kind: 'IN' | 'OUT';
  ref: string;
  party: string | null;
  rate: number | null;
  issueId?: string;
  cancelled?: { at: string; reason: string | null } | null;
  orderId?: string;
}

export interface StockRow {
  key: string;
  item: string;
  unit: string | null;
  opening: number;
  received: number;
  issued: number;
  closing: number;
  lastRate: number | null;
  value: number | null;
}

/**
 * Stock register per site. Received = item rows of approved orders in the workbook (charges and lump-sum
 * lines without a quantity are not stock); issued = items given out at the site. Balance = received - issued.
 */
@ApiTags('stock')
@Controller('stock')
export class StockController {
  constructor(private prisma: PrismaService, private audit: AuditService, private docs: DocumentsService) {}

  private async site(u: AuthUser, siteId?: string) {
    if (!siteId) throw fail.bad('Pick a site.', 'The stock register is kept per site.');
    const site = await this.prisma.site.findUnique({ where: { id: siteId }, include: { district: true } });
    if (!site) throw fail.notFound('The site');
    assertDistrict(u, site.districtId);
    return site;
  }

  /** Every movement of a site, oldest first (cancelled issues included, flagged). */
  private async moves(siteId: string, db: Prisma.TransactionClient | PrismaService = this.prisma): Promise<Move[]> {
    const [wb, issues] = await Promise.all([
      db.workbookEntry.findMany({
        where: { siteId, qty: { not: null }, OR: [{ category: null }, { category: { not: 'charges' } }] },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
        select: { item: true, unit: true, qty: true, rate: true, date: true, vendorName: true, billNo: true, poNumber: true, revision: true, isAdjustment: true, orderId: true },
      }),
      db.stockIssue.findMany({ where: { siteId }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
    ]);
    const out: Move[] = [];
    for (const r of wb)
      out.push({
        key: stockKey(r.item, r.unit),
        item: r.item,
        unit: r.unit,
        date: toLocalIso(r.date),
        qty: Number(r.qty),
        kind: 'IN',
        ref: `${r.poNumber}${r.revision ? `-R${r.revision}` : ''}${r.billNo ? ` · bill ${r.billNo}` : ''}${r.isAdjustment ? ' (adjustment)' : ''}`,
        party: r.vendorName,
        rate: r.rate == null ? null : Number(r.rate),
        orderId: r.orderId,
      });
    for (const i of issues)
      out.push({
        key: i.itemKey,
        item: i.item,
        unit: i.unit,
        date: toLocalIso(i.date),
        qty: -Number(i.qty),
        kind: 'OUT',
        ref: [i.purpose, i.remarks].filter(Boolean).join(' · ') || 'Issued',
        party: i.issuedTo,
        rate: null,
        issueId: i.id,
        cancelled: i.cancelledAt ? { at: i.cancelledAt.toISOString(), reason: i.cancelReason } : null,
      });
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === b.kind ? 0 : a.kind === 'IN' ? -1 : 1));
  }

  private statement(moves: Move[], from?: string, to?: string, itemFilter?: string): StockRow[] {
    const rows = new Map<string, StockRow>();
    for (const m of moves) {
      if (m.cancelled) continue;
      if (to && m.date > to) continue;
      let r = rows.get(m.key);
      if (!r) rows.set(m.key, (r = { key: m.key, item: m.item, unit: m.unit, opening: 0, received: 0, issued: 0, closing: 0, lastRate: null, value: null }));
      if (from && m.date < from) r.opening += m.qty;
      else if (m.kind === 'IN') r.received += m.qty;
      else r.issued += -m.qty;
      if (m.kind === 'IN' && m.rate != null && m.qty > 0) r.lastRate = m.rate;
    }
    const f = itemFilter?.trim().toLowerCase();
    return [...rows.values()]
      .map((r) => {
        const closing = r3(r.opening + r.received - r.issued);
        return { ...r, opening: r3(r.opening), received: r3(r.received), issued: r3(r.issued), closing, value: r.lastRate != null ? r2(closing * r.lastRate) : null };
      })
      .filter((r) => (!f || r.item.toLowerCase().includes(f)) && (r.opening || r.received || r.issued || r.closing))
      .sort((a, b) => a.item.localeCompare(b.item));
  }

  @Get()
  async list(@CurrentUser() u: AuthUser, @Query('siteId') siteId?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('item') item?: string) {
    const site = await this.site(u, siteId);
    const rows = this.statement(await this.moves(site.id), isoDay(from), isoDay(to), item);
    return {
      site: { id: site.id, name: site.name, district: site.district.name },
      from: isoDay(from) ?? null,
      to: isoDay(to) ?? null,
      rows,
      totalValue: r2(rows.reduce((a, r) => a + (r.value ?? 0), 0)),
    };
  }

  /** Movements of one item at a site, with the running balance. */
  @Get('movements')
  async movements(@CurrentUser() u: AuthUser, @Query('siteId') siteId?: string, @Query('key') key?: string) {
    const site = await this.site(u, siteId);
    if (!key) throw fail.bad('Pick an item.');
    let bal = 0;
    const moves = (await this.moves(site.id))
      .filter((m) => m.key === key)
      .map((m) => {
        if (!m.cancelled) bal = r3(bal + m.qty);
        return { ...m, balance: bal };
      });
    if (!moves.length) throw fail.notFound('The item');
    return { item: moves[moves.length - 1].item, unit: moves[0].unit, key, balance: bal, moves: moves.reverse() };
  }

  /** Give items out at a site. Never more than the balance in stock. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('issues')
  async issue(
    @CurrentUser() u: AuthUser,
    @Body() body: { siteId: string; date?: string; issuedTo?: string; purpose?: string; remarks?: string; lines: { key: string; qty: number }[] },
  ) {
    const site = await this.site(u, body.siteId);
    const today = toLocalIso(new Date());
    const date = isoDay(body.date) ?? today;
    if (date > today) throw fail.bad('The issue date cannot be in the future.');
    const lines = (Array.isArray(body.lines) ? body.lines : []).filter((l) => l && l.key && Number(l.qty) > 0);
    if (!lines.length) throw fail.bad('Add at least one item with a quantity.');
    if (lines.length > 100) throw fail.bad('At most 100 items at a time.');
    const str = (s: unknown, n: number) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, n) : null);
    // check and write under one per-site lock: two issues at the same moment must not both take the last bags
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'stock-issue:' + site.id}))::text`;
      const stock = new Map(this.statement(await this.moves(site.id, tx)).map((r) => [r.key, r]));
      const asked = new Map<string, number>();
      for (const l of lines) asked.set(l.key, r3((asked.get(l.key) ?? 0) + Number(l.qty)));
      for (const [key, qty] of asked) {
        const r = stock.get(key);
        if (!r) throw fail.bad('One of the items is not in stock at this site.', 'Pick items from the list.');
        if (qty > r.closing + 1e-9) throw fail.bad(`Only ${r.closing} ${r.unit ?? ''} of ${r.item} is in stock.`.replace(/\s+/g, ' '), 'Lower the quantity.');
      }
      const out = [];
      for (const [key, qty] of asked) {
        const r = stock.get(key)!;
        out.push(
          await tx.stockIssue.create({
            data: {
              entityId: site.district.entityId,
              districtId: site.districtId,
              siteId: site.id,
              date: new Date(`${date}T00:00:00Z`),
              item: r.item,
              itemKey: key,
              unit: r.unit,
              qty: new Prisma.Decimal(qty),
              issuedTo: str(body.issuedTo, 200),
              purpose: str(body.purpose, 300),
              remarks: str(body.remarks, 500),
              createdById: u.id,
            },
          }),
        );
      }
      return out;
    }, { timeout: 30_000, maxWait: 15_000 });
    for (const c of created) await this.audit.log(u, 'CREATE', 'StockIssue', c.id, null, { item: c.item, qty: c.qty, unit: c.unit, date, siteId: site.id, issuedTo: c.issuedTo });
    return { ok: true, ids: created.map((c) => c.id) };
  }

  /** A wrong issue is cancelled with a reason (kept in the register, struck through). */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('issues/:id/cancel')
  async cancel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { reason?: string }) {
    const i = await this.prisma.stockIssue.findUnique({ where: { id } });
    if (!i) throw fail.notFound('The entry');
    assertDistrict(u, i.districtId);
    if (u.role === 'STAFF' && i.createdById !== u.id) throw fail.forbidden('Only the person who entered it or an admin can cancel this entry.');
    if (i.cancelledAt) throw fail.conflict('This entry is already cancelled.');
    const reason = String(body?.reason ?? '').trim().slice(0, 300);
    if (reason.length < 3) throw fail.bad('Say why the entry is cancelled.', 'For example: wrong quantity typed.');
    const c = await this.prisma.stockIssue.update({ where: { id }, data: { cancelledAt: new Date(), cancelledById: u.id, cancelReason: reason } });
    await this.audit.log(u, 'CANCEL', 'StockIssue', id, { cancelledAt: null }, { cancelledAt: c.cancelledAt, reason });
    return { ok: true };
  }

  private async report(u: AuthUser, q: { siteId?: string; from?: string; to?: string; item?: string }) {
    const site = await this.site(u, q.siteId);
    const all = await this.moves(site.id);
    const rows = this.statement(all, isoDay(q.from), isoDay(q.to), q.item);
    const inPeriod = all.filter((m) => !m.cancelled && (!isoDay(q.from) || m.date >= q.from!) && (!isoDay(q.to) || m.date <= q.to!) && (!q.item || m.item.toLowerCase().includes(q.item.toLowerCase())));
    const report: Report = {
      kind: 'stock',
      title: 'STOCK REGISTER',
      generatedAt: new Date(),
      filters: [
        ['Site', site.name],
        ['District', site.district.name],
        ['Period', `${q.from ? displayDate(q.from) : 'Start'} to ${q.to ? displayDate(q.to) : 'today'}`],
        ...(q.item ? ([['Item', q.item]] as [string, string][]) : []),
      ],
      tables: [
        {
          title: 'Stock statement',
          columns: [
            { key: 'item', label: 'Item' },
            { key: 'unit', label: 'Unit' },
            { key: 'opening', label: 'Opening', type: 'number' },
            { key: 'received', label: 'Received', type: 'number' },
            { key: 'issued', label: 'Issued', type: 'number' },
            { key: 'closing', label: 'Balance', type: 'number' },
            { key: 'lastRate', label: 'Last rate', type: 'money' },
            { key: 'value', label: 'Value', type: 'money' },
          ],
          rows: rows as any,
          total: { item: 'Total', value: r2(rows.reduce((a, r) => a + (r.value ?? 0), 0)) },
          note: 'Received = items of approved orders (workbook). Value = balance x last purchase rate, before GST.',
        },
        {
          title: 'Movements in the period',
          columns: [
            { key: 'date', label: 'Date', type: 'date' },
            { key: 'item', label: 'Item' },
            { key: 'unit', label: 'Unit' },
            { key: 'in', label: 'Received', type: 'number' },
            { key: 'out', label: 'Issued', type: 'number' },
            { key: 'party', label: 'From / to' },
            { key: 'ref', label: 'Reference' },
          ],
          rows: inPeriod.map((m) => ({ date: m.date, item: m.item, unit: m.unit, in: m.kind === 'IN' ? m.qty : null, out: m.kind === 'OUT' ? -m.qty : null, party: m.party, ref: m.ref })),
        },
      ],
    };
    return { site, report };
  }

  @Get('export.xlsx')
  async xlsx(@CurrentUser() u: AuthUser, @Query() q: { siteId?: string; from?: string; to?: string; item?: string }, @Res() res: Response) {
    const { site, report } = await this.report(u, q);
    const buf = await reportXlsx(report);
    await this.audit.log(u, 'EXPORT', 'Stock', site.id, null, { format: 'xlsx', filter: q });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Stock-${site.name.replace(/[^\w-]+/g, '_')}-${toLocalIso(new Date())}.xlsx"`);
    res.send(buf);
  }

  /**
   * Stock details in the client's sheet layout: one tab per site and financial year.
   * ?siteId= for one site, or leave it out for every site the user may see; ?from= / ?to= (bill date), ?fy=26-27.
   */
  @Get('details.xlsx')
  async details(@CurrentUser() u: AuthUser, @Query() q: { siteId?: string; fy?: string; from?: string; to?: string }, @Res() res: Response) {
    const fy = q.fy && /^\d{2}-\d{2}$/.test(q.fy) ? q.fy : null;
    const from = isoDay(q.from), to = isoDay(q.to);
    if (from && to && from > to) throw fail.bad('The "from" date is after the "to" date.', 'Pick a "from" date on or before the "to" date.');
    const site = q.siteId ? await this.site(u, q.siteId) : null;
    const where = site ? { siteId: site.id } : districtWhere(u);
    const rows = await stockDetailRows(this.prisma, where, from, to);
    const buf = await stockDetailsXlsx({ rows, fy, emptySite: site ? site.name.toUpperCase() : 'ALL SITES' });
    await this.audit.log(u, 'EXPORT', 'Stock', site?.id ?? 'all', null, { format: 'stock-details-xlsx', fy, from, to });
    const label = site ? site.name.replace(/[^\w -]+/g, '_') : 'All sites';
    const span = from || to ? ` ${from ?? '…'} to ${to ?? '…'}` : '';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="NEW STOCK DETAILS- ${label}${span}.xlsx"`);
    res.send(buf);
  }

  @Get('report.pdf')
  async pdf(@CurrentUser() u: AuthUser, @Query() q: { siteId?: string; from?: string; to?: string; item?: string }, @Res() res: Response) {
    const { site, report } = await this.report(u, q);
    const entity = await this.prisma.entity.findUniqueOrThrow({ where: { id: site.district.entityId } });
    const cfg = (await this.docs.templateFor(entity.id)).config;
    const lh = await this.docs.letterhead(entity, cfg, site.district as any);
    // Settings › PDF fields › Stock register: columns of the statement, and whether the movements table prints
    const f = (await this.docs.pdfFields()).stock;
    const [statement, ...rest] = report.tables;
    const shown = { ...report, tables: [{ ...statement, columns: statement.columns.filter((c) => f[c.key] !== false) }, ...(f.movements ? rest : [])] };
    const pdf = await this.docs.renderPdf(reportHtml(shown, lh, cfg), `Stock register · ${site.name}`, { landscape: true });
    await this.audit.log(u, 'EXPORT', 'Stock', site.id, null, { format: 'pdf', filter: q });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Stock-${site.name.replace(/[^\w-]+/g, '_')}-${toLocalIso(new Date())}.pdf"`);
    res.send(pdf);
  }
}

@Module({ imports: [DocumentsModule], controllers: [StockController] })
export class StockModule {}
