import { Body, Controller, Get, Param, Post, Put, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { copyLines, EntityQuotationContent, OrderContent } from '@pow/core';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict } from '../common/scope';
import { contentTotals, dec, DocumentsService } from '../documents/documents.service';
import { renderDocumentHtml, RenderDoc } from '../documents/render';
import { sanitizeQuotationContent } from '../documents/sanitize';
import { NumberingService } from '../numbering/numbering.service';

/**
 * Internal Estimate (Rate Statement): issued by the ordering entity on its OWN letterhead, from the order's items,
 * with its true creation date (never editable) and the label "Internal, not a vendor quotation".
 * It is numbered from the entity/district EST series when it is made. One per order.
 */
export const INTERNAL_LABEL = 'INTERNAL, NOT A VENDOR QUOTATION';

@ApiTags('estimates')
@Controller()
export class EstimateController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private numbering: NumberingService, private audit: AuditService) {}

  private async order(u: AuthUser, orderId: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw fail.notFound('The order');
    assertDistrict(u, o.districtId);
    return o;
  }

  /** The estimate and what it belongs to: its order when one exists, otherwise the purchase (bill) it was made from. */
  private async load(u: AuthUser, id: string) {
    const e = await this.prisma.estimate.findUnique({ where: { id } });
    if (!e) throw fail.notFound('The estimate');
    if (e.orderId) return { e, o: await this.order(u, e.orderId) };
    const b = e.billId ? await this.prisma.bill.findUnique({ where: { id: e.billId } }) : null;
    if (!b) throw fail.notFound('The estimate');
    assertDistrict(u, b.districtId);
    return { e, o: null };
  }

  /** Make the estimate from the checked items list, before the PO/WO. This is the usual way. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/estimate')
  async fromBill(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { title?: string }) {
    const b = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!b || b.kind !== 'BILL') throw fail.notFound('The purchase');
    assertDistrict(u, b.districtId);
    if (b.status !== 'REVIEWED' && b.status !== 'PO_CREATED') throw fail.bad('Check the items list first.', 'Open the items, check them and save.');
    if (await this.prisma.estimate.findUnique({ where: { billId } })) throw fail.conflict('This purchase already has an internal estimate.', 'Open it and edit it.');
    const order = b.orderId ? await this.prisma.order.findUnique({ where: { id: b.orderId } }) : null;
    if (order && (await this.prisma.estimate.findUnique({ where: { orderId: order.id } }))) throw fail.conflict('This order already has an internal estimate.', 'Open it and edit it.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId } });
    const d = (b.data ?? {}) as any;
    const lines = copyLines(d.lines ?? []).map((l: any, i: number) => ({ ...l, amountOverride: d.lines?.[i]?.amountOverride }));
    const content = estimateContent(site, body.title, {
      lines,
      charges: d.charges ?? [],
      supplyType: d.supplyType,
      overrides: Object.fromEntries(Object.entries(d.overrides ?? {}).filter(([k]) => !k.startsWith('lines.'))) as any,
      roundToRupee: d.roundToRupee !== false,
    });
    return this.save(u, content, { entityId: b.entityId, districtId: b.districtId, billId, orderId: order?.id ?? null });
  }

  /** For an order made without an items list. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('orders/:orderId/estimate')
  async create(@CurrentUser() u: AuthUser, @Param('orderId') orderId: string, @Body() body: { title?: string }) {
    const o = await this.order(u, orderId);
    if (o.status === 'CANCELLED') throw fail.bad('This order is cancelled.');
    if (await this.prisma.estimate.findUnique({ where: { orderId } })) throw fail.conflict('This order already has an internal estimate.', 'Open it and edit it.');
    if (o.billId && (await this.prisma.estimate.findUnique({ where: { billId: o.billId } }))) throw fail.conflict('This purchase already has an internal estimate.', 'Open it and edit it.');
    const site = await this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId } });
    const c = o.content as unknown as OrderContent;
    const content = estimateContent(site, body.title, { lines: (c.lines ?? []).map((l) => ({ ...l })), charges: c.charges ?? [], supplyType: c.supplyType, overrides: c.overrides, roundToRupee: c.roundToRupee }, c.subject ?? null);
    return this.save(u, content, { entityId: o.entityId, districtId: o.districtId, billId: o.billId, orderId });
  }

  private async save(u: AuthUser, content: EntityQuotationContent, to: { entityId: string; districtId: string; billId: string | null; orderId: string | null }) {
    const totals = contentTotals(content);
    const e = await this.prisma.$transaction(async (tx) => {
      const created = await tx.estimate.create({ data: { orderId: to.orderId, billId: to.billId, title: content.title, content: content as any, grandTotal: dec(totals.grandTotal), createdById: u.id } });
      // the estimate's own date (createdAt) is its real date; the number comes from the EST series of that date
      const alloc = await this.numbering.allocate(tx, { entityId: to.entityId, districtId: to.districtId, docType: 'EST', date: created.createdAt, userId: u.id, estimateId: created.id });
      const done = await tx.estimate.update({ where: { id: created.id }, data: { number: alloc.number } });
      await this.audit.log(u, 'CREATE', 'Estimate', created.id, null, { orderId: to.orderId, billId: to.billId, number: alloc.number, title: content.title }, tx);
      return done;
    });
    return { id: e.id, number: e.number };
  }

  @Get('estimates/:id')
  async get(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const { e, o } = await this.load(u, id);
    return {
      ...e,
      editable: this.editable(u, o?.status ?? null),
      order: o && { id: o.id, type: o.type, status: o.status, number: o.number, revision: o.revision, siteId: o.siteId },
      billId: e.billId,
      label: INTERNAL_LABEL,
    };
  }

  private editable(u: AuthUser, orderStatus: string | null) {
    if (u.role === 'VIEWER') return false;
    if (!orderStatus) return true;
    // the estimate is part of the record once the order is approved; only an admin may correct it then
    return orderStatus === 'APPROVED' ? isAdmin(u) : orderStatus !== 'CANCELLED';
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('estimates/:id')
  async update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { content: any }) {
    const { e, o } = await this.load(u, id);
    if (!this.editable(u, o?.status ?? null)) throw fail.forbidden('This estimate can no longer be edited.');
    const prev = e.content as unknown as EntityQuotationContent;
    const content = sanitizeQuotationContent(body.content, prev);
    const totals = contentTotals(content);
    const updated = await this.prisma.estimate.update({ where: { id }, data: { content: content as any, title: content.title, grandTotal: dec(totals.grandTotal) } });
    await this.audit.log(u, 'EDIT', 'Estimate', id, { grandTotal: e.grandTotal, content: prev }, { grandTotal: updated.grandTotal, content });
    return { ok: true, updatedAt: updated.updatedAt, grandTotal: updated.grandTotal };
  }

  @Get('estimates/:id/preview')
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.load(u, id);
    const h = await estimateHtml(this.prisma, this.docs, id);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    res.send(h.html);
  }

  @Get('estimates/:id/pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.load(u, id);
    const h = await estimateHtml(this.prisma, this.docs, id);
    const pdf = await this.docs.renderPdf(h.html, h.footer);
    await this.audit.log(u, 'EXPORT', 'Estimate', id, null, { format: 'pdf' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${h.fileName}"`);
    res.send(pdf);
  }
}

export async function estimateHtml(prisma: PrismaService, docs: DocumentsService, id: string) {
  const e = await prisma.estimate.findUniqueOrThrow({ where: { id } });
  const o = e.orderId ? await prisma.order.findUniqueOrThrow({ where: { id: e.orderId } }) : null;
  const b = !o && e.billId ? await prisma.bill.findUniqueOrThrow({ where: { id: e.billId } }) : null;
  const owner = (o ?? b)!;
  const [entity, district, site] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: owner.entityId } }),
    prisma.district.findUniqueOrThrow({ where: { id: owner.districtId } }),
    prisma.site.findUniqueOrThrow({ where: { id: owner.siteId } }),
  ]);
  const cfg = (await docs.templateFor(owner.entityId)).config;
  const lh = await docs.letterhead(entity, cfg, district);
  const c = e.content as unknown as EntityQuotationContent;
  const totals = contentTotals(c);
  const orderNo = o?.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : null;
  const doc: RenderDoc = {
    kind: 'ESTIMATE',
    title: c.title || 'INTERNAL ESTIMATE',
    status: 'APPROVED',
    number: e.number,
    draftRef: e.number ?? '',
    docDate: e.createdAt,
    letterhead: lh,
    refs: [
      ['Site', c.siteName || site.name],
      ['District', district.name],
      ...(orderNo ? ([[`${o!.type} no.`, orderNo]] as [string, string][]) : []),
    ],
    party: { label: 'For', name: c.to?.name ?? site.name, address: c.to?.address },
    subject: c.subject,
    lines: c.lines ?? [],
    charges: c.charges ?? [],
    totals,
    amountInWords: c.amountInWords || totals.amountInWords,
    terms: c.terms ?? [],
    notes: c.notes,
    signatory: { label: c.signatory?.label || 'Prepared by', name: c.signatory?.name, designation: c.signatory?.designation, forName: lh.orgName },
    internalNote: INTERNAL_LABEL,
    footer: cfg.footer,
    template: cfg,
  };
  const num = e.number ?? 'Estimate';
  return { html: renderDocumentHtml(doc), fileName: `Estimate-${num.replace(/[^\w-]+/g, '_')}.pdf`, footer: `Internal estimate ${num}` };
}

function estimateContent(
  site: { name: string; address: string | null },
  title: string | undefined,
  from: Pick<EntityQuotationContent, 'lines' | 'charges' | 'supplyType' | 'overrides' | 'roundToRupee'>,
  subject: string | null = null,
): EntityQuotationContent {
  return {
    title: title === 'RATE STATEMENT' ? 'RATE STATEMENT' : 'INTERNAL ESTIMATE',
    to: { name: `${site.name} (site)`, address: site.address },
    subject,
    siteName: site.name,
    ...from,
    terms: [],
    notes: null,
    signatory: { label: 'Prepared by', name: null, designation: null },
    pricing: { basis: 'BILL_RATE' },
  };
}
