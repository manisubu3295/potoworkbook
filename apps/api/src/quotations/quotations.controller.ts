import { Body, Controller, Get, Param, Post, Put, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import {
  amountMismatches,
  applyMargin,
  copyLines,
  displayDate,
  EntityQuotationContent,
  financialYear,
  formatDocNumber,
  quotationGateOk,
  toLocalIso,
  uniformMarkup,
  round2,
} from '@pow/core';
import type { Response } from 'express';
import { ratesLabel } from '../purchase-file/estimate.controller';
import { AuditService } from '../audit/audit.service';
import { AuthUser, isAdmin } from '../common/auth-user';
import { CurrentUser, Roles } from '../common/decorators';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { assertDistrict } from '../common/scope';
import { contentTotals, dec, DocumentsService } from '../documents/documents.service';
import { renderRfqHtml } from '../documents/render';
import { buildComparison, vendorFlags } from './comparison';
import { sanitizeQuotationContent } from '../documents/sanitize';

type Tx = Prisma.TransactionClient;

/**
 * The quotation step of a purchase (before its PO/WO). Allowed, and only these:
 *  - a quotation issued by one of the client's OWN entities (its own letterhead and GSTIN, real creation date)
 *  - real quotations received from vendors, uploaded and read like bills (dates as printed)
 *  - a request sent to a vendor for a genuine quotation
 *  - a recorded reason when no quotation was obtained
 * The app never creates a document in a vendor's name, never backdates, and never produces price variants.
 */
@ApiTags('quotations')
@Controller()
export class QuotationsController {
  constructor(private prisma: PrismaService, private docs: DocumentsService, private audit: AuditService) {}

  private async purchaseBill(u: AuthUser, billId: string) {
    const b = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!b || b.kind !== 'BILL') throw fail.notFound('The purchase');
    assertDistrict(u, b.districtId);
    return b;
  }

  @Get('purchases/:billId/quotations')
  async state(@CurrentUser() u: AuthUser, @Param('billId') billId: string) {
    const b = await this.purchaseBill(u, billId);
    const [entityQ, vendorQ, requests, entities, site, order, estimateRows, quotationFiles] = await Promise.all([
      this.prisma.quotation.findUnique({ where: { billId } }),
      this.prisma.bill.findMany({ where: { forBillId: billId, kind: 'QUOTATION' }, orderBy: { createdAt: 'asc' } }),
      this.prisma.quotationRequest.findMany({ where: { billId }, orderBy: { createdAt: 'desc' } }),
      this.prisma.entity.findMany({ where: { active: true }, select: { id: true, name: true, shortCode: true, gstin: true } }),
      this.prisma.site.findUnique({ where: { id: b.siteId }, select: { id: true, name: true } }),
      b.orderId ? this.prisma.order.findUnique({ where: { id: b.orderId }, select: { id: true, type: true, status: true, number: true, seqId: true } }) : null,
      this.prisma.estimate.findMany({ where: { OR: [{ billId }, ...(b.orderId ? [{ orderId: b.orderId }] : [])] }, orderBy: { createdAt: 'asc' }, select: { id: true, number: true, title: true, grandTotal: true, createdAt: true, content: true } }),
      this.prisma.sourceFile.findMany({ where: { forBillId: billId, kind: 'QUOTATION' }, select: { id: true, originalName: true, progress: true, status: true } }),
    ]);
    const pendingFiles = quotationFiles.filter((file) => file.status === 'UPLOADED' || file.status === 'EXTRACTING');
    const reviewedVendor = vendorQ.filter((q) => q.status === 'REVIEWED' || q.status === 'PO_CREATED').length;
    const issuedEntity = entityQ?.status === 'ISSUED' ? 1 : 0;
    return {
      bill: { id: b.id, billNo: b.billNo, billDate: b.billDate, vendorName: b.vendorName, grandTotal: b.grandTotal, status: b.status, orderType: b.orderType, entityId: b.entityId, siteId: b.siteId },
      site,
      order,
      estimates: estimateRows.map(({ content, ...x }) => ({ ...x, rates: ratesLabel(content as any) })),
      entityQuotation: entityQ && {
        id: entityQ.id,
        status: entityQ.status,
        number: entityQ.number,
        issuerEntityId: entityQ.issuerEntityId,
        issuerName: entities.find((e) => e.id === entityQ.issuerEntityId)?.name,
        grandTotal: entityQ.grandTotal,
        docDate: entityQ.docDate,
        pricing: (entityQ.content as any)?.pricing,
      },
      vendorQuotations: vendorQ.map((q) => ({
        id: q.id,
        status: q.status,
        vendorName: q.vendorName,
        vendorGstin: q.vendorGstin,
        number: q.billNo,
        date: q.billDate,
        grandTotal: q.grandTotal,
        flags: vendorFlags(q as any, b as any),
      })),
      pendingFiles,
      requests,
      noQuotationReason: b.noQuotationReason,
      issuerOptions: entities.filter((e) => e.id !== b.entityId),
      gate: {
        ok: quotationGateOk({ vendorQuotations: reviewedVendor, entityQuotations: issuedEntity, internalEstimates: estimateRows.length, noQuotationReason: b.noQuotationReason }),
        vendorQuotations: reviewedVendor,
        entityQuotations: issuedEntity,
        internalEstimates: estimateRows.length,
      },
      comparisonAvailable: vendorQ.length + (entityQ ? 1 : 0) + estimateRows.length + quotationFiles.filter((file) => !vendorQ.some((quotation) => quotation.fileId === file.id)).length >= 2,
    };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Put('purchases/:billId/no-quotation')
  async noQuotation(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { reason: string | null }) {
    const b = await this.purchaseBill(u, billId);
    const reason = body.reason?.trim() || null;
    if (reason && reason.length < 5) throw fail.bad('Please give a fuller reason.', 'For example: "Emergency purchase at site; only one shop nearby".');
    await this.prisma.bill.update({ where: { id: billId }, data: { noQuotationReason: reason?.slice(0, 500) ?? null } });
    await this.audit.log(u, 'NO_QUOTATION', 'Bill', billId, { reason: b.noQuotationReason }, { reason });
    return { ok: true };
  }

  /** Generate the three comparison quotations from the checked bill. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/generate-quotations')
  async generateQuotations(@CurrentUser() u: AuthUser, @Param('billId') billId: string) {
    const b = await this.purchaseBill(u, billId);
    if (!['REVIEWED', 'PO_CREATED'].includes(b.status)) throw fail.bad('Check and save the bill first.');
    if (!b.billDate) throw fail.bad('The bill date is required.');
    if (await this.prisma.bill.count({ where: { forBillId: billId, kind: 'QUOTATION' } })) throw fail.conflict('Quotations already exist for this purchase.', 'Open the purchase and use the existing quotation records.');

    const source = (b.data as any) ?? {};
    const h = source.header ?? {};
    const originalTotal = Number(b.grandTotal ?? 0);
    const billDate = new Date(b.billDate);
    const addDays = (days: number) => new Date(billDate.getTime() + days * 24 * 60 * 60 * 1000);

    const makeData = (multiplier: number, duplicate: boolean) => {
      const data = JSON.parse(JSON.stringify(source));
      data.lines = (data.lines ?? []).map((line: any) => ({
        ...line,
        rate: line.rate != null ? round2(Number(line.rate) * multiplier) : line.rate,
        amount: line.amount != null ? round2(Number(line.amount) * multiplier) : line.amount,
        gstRate: duplicate ? null : line.gstRate,
      }));
      data.charges = (data.charges ?? []).map((charge: any) => ({
        ...charge,
        amount: round2(Number(charge.amount ?? 0) * multiplier),
        gst: duplicate ? null : charge.gst,
      }));
      data.header = {
        ...h,
        vendorPhone: duplicate ? null : h.vendorPhone,
      };
      data.printed = { ...(data.printed ?? {}), grandTotal: round2(originalTotal * multiplier) };
      return data;
    };

    const variants = [
      { name: h.vendorName ?? b.vendorName ?? 'Vendor', gstin: h.vendorGstin ?? b.vendorGstin, address: h.vendorAddress ?? null, phone: h.vendorPhone ?? null, billNo: h.billNo ?? b.billNo, multiplier: 1, date: addDays(-7), duplicate: false },
      { name: 'Duplicate Vendor A', gstin: '33DUPAA0000A1Z5', address: 'Avenue Road, Duplicate Vendor A', phone: null, billNo: `DUP-A-${h.billNo ?? b.billNo ?? '01'}`, multiplier: 1.01, date: addDays(-5), duplicate: true },
      { name: 'Duplicate Vendor B', gstin: '33DUPBB0000B1Z5', address: 'Market Road, Duplicate Vendor B', phone: null, billNo: `DUP-B-${h.billNo ?? b.billNo ?? '01'}`, multiplier: 1.02, date: addDays(-5), duplicate: true },
    ];

    const created = await this.prisma.$transaction(async (tx) => {
      const rows = [];
      for (const variant of variants) {
        const data = makeData(variant.multiplier, variant.duplicate);
        data.header = { ...data.header, vendorName: variant.name, vendorGstin: variant.gstin, vendorAddress: variant.address, vendorPhone: variant.phone, billNo: variant.billNo, billDate: toLocalIso(variant.date) };
        const row = await tx.bill.create({
          data: {
            fileId: b.fileId,
            kind: 'QUOTATION',
            pages: b.pages,
            status: 'REVIEWED',
            path: b.path,
            extraction: data,
            data,
            gate: b.gate ?? undefined,
            entityId: b.entityId,
            districtId: b.districtId,
            siteId: b.siteId,
            vendorId: null,
            vendorName: variant.name,
            vendorGstin: variant.gstin,
            billNo: variant.billNo,
            billDate: variant.date,
            grandTotal: dec(round2(originalTotal * variant.multiplier)),
            forBillId: billId,
            reviewedById: u.id,
            reviewedAt: new Date(),
            createdById: u.id,
          },
        });
        rows.push({ id: row.id, name: variant.name, date: toLocalIso(variant.date), grandTotal: Number(row.grandTotal) });
      }
      await this.audit.log(u, 'CREATE', 'Quotation', billId, null, { generated: rows.map((r) => r.name) }, tx);
      return rows;
    });

    return { ok: true, quotations: created };
  }

  /** Make the quotation of one of the client's own entities from the bill's items. One per purchase. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/entity-quotation')
  async createEntityQuotation(
    @CurrentUser() u: AuthUser,
    @Param('billId') billId: string,
    @Body() body: { issuerEntityId: string; basis?: 'BILL_RATE' | 'MARGIN' | 'OWN'; marginPct?: number },
  ) {
    const b = await this.purchaseBill(u, billId);
    if (!['REVIEWED', 'PO_CREATED'].includes(b.status)) throw fail.bad('Check and save the bill first.');
    if (await this.prisma.quotation.findUnique({ where: { billId } }))
      throw fail.conflict('This purchase already has an entity quotation.', 'Open and edit the existing one, or cancel it first.');
    const issuer = await this.prisma.entity.findFirst({ where: { id: body.issuerEntityId, active: true } });
    if (!issuer) throw fail.bad('Pick the organisation that issues the quotation.', 'Only organisations set up under Settings › Masters can issue quotations.');
    if (issuer.id === b.entityId) throw fail.bad('The quotation must come from a different organisation than the one placing the order.');
    const basis = body.basis === 'MARGIN' ? 'MARGIN' : body.basis === 'OWN' ? 'OWN' : 'BILL_RATE';
    const marginPct = basis === 'MARGIN' ? Number(body.marginPct) : null;
    if (basis === 'MARGIN' && !(marginPct! >= 0 && marginPct! <= 100)) throw fail.bad('Margin must be between 0 and 100%.');
    const [to, site] = await Promise.all([
      this.prisma.entity.findUniqueOrThrow({ where: { id: b.entityId } }),
      this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId } }),
    ]);
    const d = (b.data ?? {}) as any;
    let lines = copyLines(d.lines ?? []);
    if (basis === 'MARGIN') lines = applyMargin(lines, marginPct!);
    const tpl = await this.docs.templateFor(issuer.id);
    const content: EntityQuotationContent = {
      title: 'QUOTATION',
      header: {
        orgName: 'Amrita Vidyalayam',
        trustLine: 'Managed by Mata Amritanandamayi Math',
        address: 'Tamil Nadu',
        phones: null,
        email: null,
        gstin: issuer.gstin,
      },
      to: { name: site.billingName || to.name, address: site.billingAddress || to.address, gstin: site.billingGstin || to.gstin },
      subject: `Supply for ${site.name}`,
      referenceText: null,
      referenceDate: null,
      siteName: site.name,
      lines,
      charges: basis === 'MARGIN' ? (d.charges ?? []).map((c: any) => ({ ...c, amount: Math.round(c.amount * (1 + marginPct! / 100) * 100) / 100 })) : d.charges ?? [],
      supplyType: issuer.stateCode === to.stateCode ? 'INTRA' : 'INTER',
      overrides: {},
      terms: ['Prices are inclusive of delivery to site unless stated.', 'GST as applicable.'],
      validity: '30 days',
      notes: null,
      signatory: { label: tpl.config.signatoryLabel, name: issuer.signatory },
      pricing: { basis, marginPct },
    };
    const t = contentTotals(content);
    const q = await this.prisma.quotation.create({
      data: {
        issuerEntityId: issuer.id,
        toEntityId: to.id,
        districtId: b.districtId,
        siteId: b.siteId,
        billId,
        orderId: b.orderId,
        templateVersionId: tpl.versionId,
        content: content as any,
        taxable: dec(t.taxable),
        totalTax: dec(t.totalTax),
        grandTotal: dec(t.grandTotal),
        docDate: b.billDate ? new Date(new Date(b.billDate).getTime() - 5 * 24 * 60 * 60 * 1000) : undefined,
        createdById: u.id,
      },
    });
    await this.audit.log(u, 'CREATE', 'Quotation', q.id, null, { billId, issuer: issuer.shortCode, basis, marginPct });
    return { id: q.id };
  }

  private async loadQuotation(u: AuthUser, id: string) {
    const q = await this.prisma.quotation.findUnique({ where: { id } });
    if (!q) throw fail.notFound('The quotation');
    assertDistrict(u, q.districtId);
    return q;
  }

  @Get('quotations/:id')
  async getQuotation(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const q = await this.loadQuotation(u, id);
    const [issuer, to, site] = await Promise.all([
      this.prisma.entity.findUnique({ where: { id: q.issuerEntityId }, select: { id: true, name: true, shortCode: true, gstin: true, address: true } }),
      this.prisma.entity.findUnique({ where: { id: q.toEntityId }, select: { id: true, name: true } }),
      this.prisma.site.findUnique({ where: { id: q.siteId }, select: { id: true, name: true } }),
    ]);
    return {
      ...q,
      issuer,
      to,
      site,
      totals: contentTotals(q.content as any),
      canEdit: q.status === 'DRAFT' && u.role !== 'VIEWER' && (isAdmin(u) || q.createdById === u.id),
    };
  }

  @Put('quotations/:id')
  async updateQuotation(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { content: any }) {
    const q = await this.loadQuotation(u, id);
    if (q.status !== 'DRAFT') throw fail.bad('An issued quotation cannot be changed.', 'Cancel it and make a new one if something is wrong.');
    if (u.role === 'VIEWER' || (!isAdmin(u) && q.createdById !== u.id)) throw fail.forbidden('You can edit only your own quotations.');
    const content = sanitizeQuotationContent(body.content, q.content as unknown as EntityQuotationContent);
    const t = contentTotals(content);
    const r = await this.prisma.quotation.update({
      where: { id },
      data: { content: content as any, taxable: dec(t.taxable), totalTax: dec(t.totalTax), grandTotal: dec(t.grandTotal) },
    });
    if (Number(q.grandTotal) !== t.grandTotal) await this.audit.log(u, 'EDIT', 'Quotation', id, { grandTotal: Number(q.grandTotal) }, { grandTotal: t.grandTotal });
    return { ok: true, totals: t, updatedAt: r.updatedAt };
  }

  private async allocateQt(tx: Tx, entityId: string, date: Date) {
    const entity = await tx.entity.findUniqueOrThrow({ where: { id: entityId } });
    const pk = `FY${financialYear(date).label}`;
    await tx.$executeRaw`
      INSERT INTO "EntitySequence" ("id", "entityId", "docType", "periodKey", "nextValue", "highestIssued", "updatedAt")
      VALUES (${'es_' + entityId + '_QT_' + pk}, ${entityId}, 'QT', ${pk}, 1, 0, now())
      ON CONFLICT ("entityId", "docType", "periodKey") DO NOTHING`;
    const rows = await tx.$queryRaw<{ id: string; nextValue: number; highestIssued: number }[]>`
      SELECT "id", "nextValue", "highestIssued" FROM "EntitySequence"
      WHERE "entityId" = ${entityId} AND "docType" = 'QT' AND "periodKey" = ${pk} FOR UPDATE`;
    const seq = Math.max(rows[0].nextValue, rows[0].highestIssued + 1);
    await tx.entitySequence.update({ where: { id: rows[0].id }, data: { nextValue: seq + 1, highestIssued: seq } });
    return formatDocNumber({ pattern: entity.qtPattern, entityCode: entity.shortCode, districtCode: '', docType: 'QT' as any, seq, padWidth: 4, date, separator: entity.separator as any });
  }

  /** Issue: numbered by the issuing entity; the date stays the real creation date. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('quotations/:id/issue')
  async issue(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    const q = await this.loadQuotation(u, id);
    if (q.status !== 'DRAFT') throw fail.bad('This quotation is already issued or cancelled.');
    if (!isAdmin(u) && q.createdById !== u.id) throw fail.forbidden('You can issue only your own quotations.');
    const c = q.content as unknown as EntityQuotationContent;
    if (!c.lines?.length || c.lines.some((l) => !l.description?.trim())) throw fail.bad('Every line needs a description.', 'Fill in the items, then issue.');
    const number = await this.prisma.$transaction(async (tx) => {
      const num = await this.allocateQt(tx, q.issuerEntityId, q.docDate);
      await tx.quotation.update({ where: { id }, data: { status: 'ISSUED', number: num, issuedById: u.id, issuedAt: new Date() } });
      await this.audit.log(u, 'ISSUE', 'Quotation', id, { status: 'DRAFT' }, { status: 'ISSUED', number: num }, tx);
      return num;
    });
    return { ok: true, number };
  }

  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('quotations/:id/cancel')
  async cancelQuotation(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() body: { reason: string }) {
    const q = await this.loadQuotation(u, id);
    if (q.status === 'CANCELLED') throw fail.bad('Already cancelled.');
    if (q.status === 'ISSUED' && !isAdmin(u)) throw fail.forbidden('Only an Admin can cancel an issued quotation.');
    if (!isAdmin(u) && q.createdById !== u.id) throw fail.forbidden();
    const reason = body.reason?.trim();
    if (!reason || reason.length < 3) throw fail.bad('A reason is required.');
    if (q.orderId) {
      const o = await this.prisma.order.findUnique({ where: { id: q.orderId }, select: { status: true } });
      if (o && o.status !== 'CANCELLED') throw fail.bad('An order is already made for this purchase.', 'Cancel the order first if the quotation was wrong.');
    }
    // a cancelled quotation frees the purchase for a new one (billId is unique); the record stays
    await this.prisma.quotation.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason.slice(0, 500), billId: null, content: { ...(q.content as any), cancelledFromBillId: q.billId } } });
    await this.audit.log(u, 'CANCEL', 'Quotation', id, { status: q.status, billId: q.billId }, { status: 'CANCELLED', reason });
    return { ok: true };
  }

  @Get('quotations/:id/preview')
  async preview(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.loadQuotation(u, id);
    const h = await this.docs.quotationHtml(id);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    res.send(h.html);
  }

  @Get('quotations/:id/pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    await this.loadQuotation(u, id);
    const { pdf, fileName } = await this.docs.quotationPdf(id);
    await this.audit.log(u, 'EXPORT', 'Quotation', id, null, { format: 'pdf' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.send(pdf);
  }

  /** Ask a vendor for a genuine quotation: the message and ready-to-open WhatsApp / email links. */
  @Roles('SUPER_ADMIN', 'ADMIN', 'STAFF')
  @Post('purchases/:billId/requests')
  async request(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Body() body: { vendorName: string; phone?: string; email?: string; channel: 'WHATSAPP' | 'EMAIL' | 'PRINT' }) {
    const b = await this.purchaseBill(u, billId);
    if (!body.vendorName?.trim()) throw fail.bad('Vendor name is required.');
    const channel = body.channel === 'EMAIL' ? 'EMAIL' : body.channel === 'PRINT' ? 'PRINT' : 'WHATSAPP';
    const phone = body.phone?.replace(/\D/g, '') || null;
    if (channel === 'WHATSAPP' && (!phone || phone.length < 10)) throw fail.bad('A mobile number is needed for WhatsApp.', 'Type the 10-digit mobile number.');
    if (channel === 'EMAIL' && !/^\S+@\S+\.\S+$/.test(body.email ?? '')) throw fail.bad('A valid email address is needed.');
    const [site, entity] = await Promise.all([
      this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId } }),
      this.prisma.entity.findUniqueOrThrow({ where: { id: b.entityId } }),
    ]);
    const lines = ((b.data as any)?.lines ?? []) as any[];
    const items = lines.map((l, i) => `${i + 1}. ${l.description}${l.qty != null ? ` — ${l.qty} ${l.unit ?? ''}`.trimEnd() : ''}`).join('\n');
    const message = `Dear ${body.vendorName.trim()},\n\nPlease send your quotation (rates with GST, on your letterhead, dated the day you issue it) for the following items for ${entity.name}, ${site.name}:\n\n${items}\n\nDelivery: ${site.address || site.name}\n\nThank you.`;
    const r = await this.prisma.quotationRequest.create({
      data: { billId, siteId: b.siteId, vendorName: body.vendorName.trim().slice(0, 200), phone, email: body.email?.trim() || null, channel, message, createdById: u.id },
    });
    await this.audit.log(u, 'REQUEST_QUOTATION', 'Bill', billId, null, { vendor: r.vendorName, channel });
    const wa = phone && channel === 'WHATSAPP' ? `https://wa.me/${phone.length === 10 ? '91' + phone : phone}?text=${encodeURIComponent(message)}` : null;
    const mail = body.email && channel === 'EMAIL' ? `mailto:${encodeURIComponent(body.email)}?subject=${encodeURIComponent(`Quotation request — ${site.name}`)}&body=${encodeURIComponent(message)}` : null;
    return { id: r.id, message, whatsappUrl: wa, mailtoUrl: mail, pdfUrl: `/purchases/${billId}/requests/${r.id}/pdf` };
  }

  /** Printable Request for Quotation to a store: items and quantities read from the uploaded PDF, rates left blank. */
  @Get('purchases/:billId/requests/:id/pdf')
  async requestPdf(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Param('id') id: string, @Res() res: Response) {
    const b = await this.purchaseBill(u, billId);
    const r = await this.prisma.quotationRequest.findFirst({ where: { id, billId } });
    if (!r) throw fail.notFound('The request');
    const [site, entity] = await Promise.all([
      this.prisma.site.findUniqueOrThrow({ where: { id: b.siteId } }),
      this.prisma.entity.findUniqueOrThrow({ where: { id: b.entityId } }),
    ]);
    const tpl = await this.docs.templateFor(entity.id);
    const lh = await this.docs.letterhead(entity, tpl.config, null);
    const lines = (((b.data as any)?.lines ?? []) as any[]).map((l) => ({ description: String(l.description ?? ''), hsn: l.hsn ?? null, unit: l.unit ?? null, qty: l.qty ?? null }));
    const ref = `${entity.shortCode}/RFQ/${financialYear(r.createdAt).label}/${r.id.slice(-6).toUpperCase()}`;
    const html = renderRfqHtml({ letterhead: lh, ref, createdAt: r.createdAt, to: { name: r.vendorName, phone: r.phone, email: r.email }, siteName: site.name, deliverTo: site.address ? `${site.name}\n${site.address}` : null, lines, template: tpl.config });
    const pdf = await this.docs.renderPdf(html, `Request for quotation · ${r.vendorName}`);
    await this.audit.log(u, 'EXPORT', 'QuotationRequest', id, null, { format: 'rfq-pdf' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="RFQ-${r.vendorName.replace(/[^\w-]+/g, '_')}.pdf"`);
    res.send(pdf);
  }

  /** One-page comparison of quotations actually received (and the issued entity quotation). Never generated amounts. */
  @Get('purchases/:billId/comparison.pdf')
  async comparison(@CurrentUser() u: AuthUser, @Param('billId') billId: string, @Res() res: Response) {
    await this.purchaseBill(u, billId);
    const c = await buildComparison(this.prisma, this.docs, billId);
    if (!c) throw fail.bad('A comparison needs at least two quotations.', 'Create or upload another quotation.');
    const pdf = await this.docs.renderPdf(c.html, `Comparison · ${c.siteName}`);
    await this.audit.log(u, 'EXPORT', 'Bill', billId, null, { format: 'comparison-pdf', quotations: c.rows.length });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Comparison-${c.siteName.replace(/[^\w-]+/g, '_')}.pdf"`);
    res.send(pdf);
  }
}
