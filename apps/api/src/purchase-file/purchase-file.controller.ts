import { Body, Controller, Get, Logger, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { toLocalIso } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict, districtWhere } from '../common/scope';
import { StorageService } from '../storage/storage.service';
import { PurchaseFileService } from './purchase-file.service';
import { purchaseReportsXlsx } from './reports-excel';
import { DocumentsService } from '../documents/documents.service';

const MAX_BULK = 100;

/** The purchase-file PDF of one order, and bulk export of many (made in the background, stored, then downloaded). */
@ApiTags('purchase-file')
@Controller()
export class PurchaseFileController {
  private log = new Logger('PurchaseFile');

  constructor(private prisma: PrismaService, private files: PurchaseFileService, private storage: StorageService, private audit: AuditService, private docs: DocumentsService) {}

  /** The order of a purchase (bill), for the four reports. */
  private async orderFor(u: AuthUser, kind: 'order' | 'bill', id: string) {
    if (kind === 'order') {
      const o = await this.prisma.order.findUnique({ where: { id } });
      if (!o) throw fail.notFound('The order');
      assertDistrict(u, o.districtId);
      return o;
    }
    const b = await this.prisma.bill.findUnique({ where: { id } });
    if (!b || b.kind !== 'BILL') throw fail.notFound('The purchase');
    assertDistrict(u, b.districtId);
    const o = b.orderId ? await this.prisma.order.findUnique({ where: { id: b.orderId } }) : null;
    if (!o) throw fail.bad('The PO or WO is not made yet.', 'Make the quotation and create the order first; the four reports need it.');
    return o;
  }

  /**
   * The four reports of one purchase in one PDF: internal estimate(s), the bill, the PO/WO and the workbook
   * rows, each with the letterhead and a footer with page numbers.
   */
  @Get(['orders/:id/reports.pdf', 'purchases/:billId/reports.pdf', 'purchases/:billId/purchase-file.pdf'])
  async reportsPdf(@CurrentUser() u: AuthUser, @Param('id') id: string | undefined, @Param('billId') billId: string | undefined, @Res() res: Response) {
    const o = await this.orderFor(u, id ? 'order' : 'bill', (id ?? billId)!);
    const f = await this.files.build(o.id);
    await this.audit.log(u, 'EXPORT', 'Order', o.id, null, { format: 'purchase-file', sections: f.sections.map((s) => s.title) });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${f.fileName}"`);
    res.send(f.pdf);
  }

  /** The same four reports as one Excel file, one sheet each, laid out like the printed documents. */
  @Get(['orders/:id/reports.xlsx', 'purchases/:billId/reports.xlsx'])
  async reportsXlsx(@CurrentUser() u: AuthUser, @Param('id') id: string | undefined, @Param('billId') billId: string | undefined, @Res() res: Response) {
    const o = await this.orderFor(u, id ? 'order' : 'bill', (id ?? billId)!);
    const x = await purchaseReportsXlsx(this.prisma, this.docs, o.id);
    await this.audit.log(u, 'EXPORT', 'Order', o.id, null, { format: 'reports-xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${x.fileName}"`);
    res.send(x.buf);
  }

  @Get('orders/:id/purchase-file.pdf')
  async one(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response, @Query('download') download?: string) {
    const o = await this.prisma.order.findUnique({ where: { id } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    const f = await this.files.build(id);
    const key = `exports/purchase-file/${id}/${Date.now()}.pdf`;
    await this.files.store(key, f.pdf);
    await this.prisma.exportJob.create({ data: { kind: 'PURCHASE_FILE', params: { orderId: id, sections: f.sections } as any, status: 'DONE', storageKey: key, createdById: u.id, finishedAt: new Date() } });
    await this.audit.log(u, 'EXPORT', 'Order', id, null, { format: 'purchase-file', pages: f.sections.length });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${f.fileName}"`);
    res.send(f.pdf);
  }

  /** Orders matching a bulk export: approved (and amended) orders in scope, by order date, district, site and vendor. */
  private async bulkOrders(u: AuthUser, p: { from?: string; to?: string; districtId?: string; siteId?: string; vendor?: string }) {
    const date: Prisma.DateTimeFilter = {};
    if (p.from && /^\d{4}-\d{2}-\d{2}$/.test(p.from)) date.gte = new Date(`${p.from}T00:00:00+05:30`);
    if (p.to && /^\d{4}-\d{2}-\d{2}$/.test(p.to)) date.lt = new Date(new Date(`${p.to}T00:00:00+05:30`).getTime() + 86400000);
    const orders = await this.prisma.order.findMany({
      where: {
        ...(districtWhere(u) as any),
        status: 'APPROVED',
        ...(p.districtId ? { districtId: p.districtId } : {}),
        ...(p.siteId ? { siteId: p.siteId } : {}),
        ...(Object.keys(date).length ? { docDate: date } : {}),
      },
      orderBy: [{ docDate: 'asc' }, { seqId: 'asc' }],
      select: { id: true, content: true },
      take: 1000,
    });
    const v = p.vendor?.trim().toLowerCase();
    return orders.filter((o) => !v || String((o.content as any)?.vendor?.name ?? '').toLowerCase().includes(v)).map((o) => o.id);
  }

  @Post('purchase-files/bulk')
  async bulk(@CurrentUser() u: AuthUser, @Body() body: { from?: string; to?: string; districtId?: string; siteId?: string; vendor?: string }) {
    if (body.districtId) assertDistrict(u, body.districtId);
    const ids = await this.bulkOrders(u, body);
    if (!ids.length) throw fail.bad('No approved orders match.', 'Widen the dates or clear a filter.');
    if (ids.length > MAX_BULK) throw fail.bad(`${ids.length} orders match; at most ${MAX_BULK} can go in one file.`, 'Narrow the dates, district or vendor.');
    const job = await this.prisma.exportJob.create({ data: { kind: 'BULK_PURCHASE_FILE', params: { ...body, orders: ids.length } as any, status: 'QUEUED', createdById: u.id } });
    await this.audit.log(u, 'EXPORT', 'ExportJob', job.id, null, { format: 'bulk-purchase-file', orders: ids.length, filter: body });
    // runs in the background; the user may leave the screen and come back
    void this.runBulk(job.id, ids);
    return { id: job.id, orders: ids.length };
  }

  private async runBulk(jobId: string, ids: string[]) {
    try {
      await this.prisma.exportJob.update({ where: { id: jobId }, data: { status: 'RUNNING' } });
      const pdf = await this.files.buildMany(ids);
      const key = `exports/bulk/${jobId}.pdf`;
      await this.files.store(key, pdf);
      await this.prisma.exportJob.update({ where: { id: jobId }, data: { status: 'DONE', storageKey: key, finishedAt: new Date() } });
    } catch (e: any) {
      this.log.error(`Bulk export ${jobId} failed: ${e.message}`);
      await this.prisma.exportJob.update({ where: { id: jobId }, data: { status: 'FAILED', error: String(e.message).slice(0, 500), finishedAt: new Date() } }).catch(() => undefined);
    }
  }

  @Get('exports')
  async list(@CurrentUser() u: AuthUser) {
    const jobs = await this.prisma.exportJob.findMany({ where: { createdById: u.id, kind: 'BULK_PURCHASE_FILE' }, orderBy: { createdAt: 'desc' }, take: 20 });
    return jobs.map((j) => ({ id: j.id, kind: j.kind, status: j.status, params: j.params, error: j.error, createdAt: j.createdAt, finishedAt: j.finishedAt }));
  }

  @Get('exports/:id')
  async status(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const j = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!j || (j.createdById !== u.id && !isAdmin(u))) throw fail.notFound('The export');
    return { id: j.id, status: j.status, params: j.params, error: j.error, createdAt: j.createdAt, finishedAt: j.finishedAt };
  }

  @Get('exports/:id/download')
  async download(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    const j = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!j || (j.createdById !== u.id && !isAdmin(u))) throw fail.notFound('The export');
    if (j.status !== 'DONE' || !j.storageKey) throw fail.bad('This export is not ready yet.', 'Wait for it to finish, then try again.');
    const pdf = await this.storage.get(j.storageKey);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Purchase-files-${toLocalIso(j.createdAt)}.pdf"`);
    res.send(pdf);
  }
}
