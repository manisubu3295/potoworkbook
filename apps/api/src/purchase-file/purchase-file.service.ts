import { Injectable, Logger } from '@nestjs/common';
import { Bill, Order } from '@prisma/client';
import { ExtractedBill, FileSection, FileSectionKey, toLocalIso } from '@pow/core';
import { PDFDocument } from 'pdf-lib';
import { fail } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { contentTotals, DocumentsService } from '../documents/documents.service';
import { buildComparison } from '../quotations/comparison';
import { StorageService } from '../storage/storage.service';
import { estimateHtml } from './estimate.controller';
import { indentHtml, noQuotationHtml, requestsHtml, reviewedDataHtml, workbookHtml } from './render-file';

interface Section {
  title: string;
  html: string;
  key?: FileSectionKey;
}

/** Put the sections in the order chosen for this purchase and leave out the hidden ones (unset: as built). */
export function arrangeSections<T extends { key?: FileSectionKey }>(sections: T[], chosen: FileSection[] | null | undefined): T[] {
  if (!chosen?.length) return sections;
  const rank = new Map(chosen.map((c, i) => [c.key, i]));
  const hidden = new Set(chosen.filter((c) => !c.show).map((c) => c.key));
  return sections
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => !s.key || !hidden.has(s.key))
    .sort((a, b) => (rank.get(a.s.key!) ?? 99) - (rank.get(b.s.key!) ?? 99) || a.i - b.i)
    .map(({ s }) => s);
}

/**
 * The purchase file of one order: its reports one after another, with no blank space between them and no
 * scanned pages:
 *   1. Quotation (internal estimate), if made
 *   2. Store quotations as checked, comparison statement and requests sent; or "No store quotation"
 *   3. General purchase indent (the order's items, indent no. and date)
 *   4. Purchase Order / Work Order
 *   4. The bill as checked
 *   5. Workbook entries of this order
 * Dates are printed exactly as recorded; nothing is generated.
 */
@Injectable()
export class PurchaseFileService {
  private log = new Logger('PurchaseFile');

  constructor(private prisma: PrismaService, private docs: DocumentsService, private storage: StorageService) {}

  /** The checked data of a bill or store quotation (no scanned pages). */
  private billSection(b: Bill, caption: string, lh: any, cfg: any, fields?: Record<string, boolean>): Section | null {
    const data = (b.data ?? b.extraction) as unknown as ExtractedBill | null;
    if (!data) return null;
    const t = contentTotals({ lines: (data.lines ?? []) as any, charges: data.charges ?? [], supplyType: (data as any).supplyType, overrides: (data as any).overrides, amountInWords: data.printed?.amountInWords });
    return { title: caption, html: reviewedDataHtml({ letterhead: lh, template: cfg, title: caption.toUpperCase(), data, status: b.status, reviewedAt: b.reviewedAt, path: b.path, totals: t, lineAmounts: t.lineAmounts, fields }) };
  }

  async build(orderId: string): Promise<{ pdf: Buffer; fileName: string; sections: { title: string }[] }> {
    const o = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const [entity, district, site, bill] = await Promise.all([
      this.prisma.entity.findUniqueOrThrow({ where: { id: o.entityId } }),
      this.prisma.district.findUniqueOrThrow({ where: { id: o.districtId } }),
      this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId } }),
      o.billId ? this.prisma.bill.findUnique({ where: { id: o.billId } }) : this.prisma.bill.findFirst({ where: { orderId, kind: 'BILL' } }),
    ]);
    const estimates = await this.prisma.estimate.findMany({ where: { OR: [{ orderId }, ...(bill ? [{ billId: bill.id }] : [])] }, orderBy: { createdAt: 'asc' } });
    const cfg = (await this.docs.templateFor(o.entityId)).config;
    const lh = await this.docs.letterhead(entity, cfg, district);
    const pf = await this.docs.pdfFields();
    const vendor = (o.content as any)?.vendor?.name ?? bill?.vendorName ?? '';
    const orderNo = o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : `DRAFT-${String(o.seqId).padStart(4, '0')}`;
    const sections: Section[] = [];

    // 1. Quotation (internal estimate)
    for (const estimate of estimates) sections.push({ key: 'estimate', title: 'Quotation', html: (await estimateHtml(this.prisma, this.docs, estimate.id)).html });

    // 2. Store quotations
    if (bill) {
      const [entityQ, storeQ, requests] = await Promise.all([
        this.prisma.quotation.findFirst({ where: { billId: bill.id, status: 'ISSUED' } }),
        this.prisma.bill.findMany({ where: { forBillId: bill.id, kind: 'QUOTATION', status: { in: ['REVIEWED', 'PO_CREATED'] } }, orderBy: { createdAt: 'asc' } }),
        this.prisma.quotationRequest.findMany({ where: { billId: bill.id }, orderBy: { createdAt: 'asc' } }),
      ]);
      const q: Section[] = [];
      if (entityQ) q.push({ key: 'orgQuotation', title: 'Quotation from own organisation', html: (await this.docs.quotationHtml(entityQ.id)).html });
      for (const [i, sq] of storeQ.entries()) {
        const sec = this.billSection(sq, `Store quotation ${i + 1}`, lh, cfg, pf.bill);
        if (sec) q.push({ ...sec, key: 'storeQuotations' });
      }
      const cmp = await buildComparison(this.prisma, this.docs, bill.id);
      if ((q.length || cmp) && requests.length) q.push({ key: 'requests', title: 'Quotation requests sent', html: requestsHtml({ letterhead: lh, template: cfg, requests }) });
      if (cmp) q.push({ key: 'comparison', title: 'Comparison statement', html: cmp.html });
      if (!q.length && !estimates.length) q.push({ key: 'noQuotation', title: 'No store quotation', html: noQuotationHtml({ letterhead: lh, template: cfg, reason: bill.noQuotationReason, requests }) });
      sections.push(...q);
    } else if (!estimates.length) {
      sections.push({ key: 'noQuotation', title: 'No store quotation', html: noQuotationHtml({ letterhead: lh, template: cfg, reason: o.noQuotationReason, requests: [] }) });
    }

    // 3. General purchase indent, just before the order
    const oc = (o.content ?? {}) as any;
    if (pf.indent?.show !== false)
      sections.push({
        key: 'indent',
        title: 'Purchase indent',
        html: indentHtml({
          template: cfg,
          heading: oc.indentHeading || (lh.trustLine ? String(lh.trustLine).replace(/^managed by\s+/i, '') : lh.orgName),
          indentNo: oc.indentNo ?? null,
          indentDate: oc.indentDate ?? null,
          institution: oc.indentInstitution || lh.orgName,
          department: oc.indentDepartment || 'Construction store',
          lines: (oc.lines ?? []).filter((l: any) => String(l.description ?? '').trim()).map((l: any) => ({ description: l.description, qty: l.qty ?? null, unit: l.unit ?? null })),
        }),
      });

    // 4. The order itself
    sections.push({ key: 'order', title: o.type === 'WO' ? 'Work Order' : 'Purchase Order', html: (await this.docs.orderHtml(o.id)).html });

    // 4. The bill as checked
    if (bill) {
      const sec = this.billSection(bill, 'Bill', lh, cfg, pf.bill);
      if (sec) sections.push({ ...sec, key: 'bill' });
    }

    // 5. Workbook entries of this order
    const wb = await this.prisma.workbookEntry.findMany({ where: { orderId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const rows = wb.map((r) => ({
      date: toLocalIso(r.date),
      vendorName: r.vendorName,
      billNo: r.billNo,
      poNumber: `${r.poNumber}${r.revision ? `-R${r.revision}` : ''}`,
      item: r.item,
      hsn: r.hsn,
      unit: r.unit,
      qty: r.qty == null ? null : Number(r.qty),
      rate: r.rate == null ? null : Number(r.rate),
      gstRate: r.gstRate == null ? null : Number(r.gstRate),
      taxable: Number(r.taxable),
      gstAmount: Number(r.gstAmount),
      total: Number(r.total),
      category: r.category,
      remarks: r.remarks,
      isAdjustment: r.isAdjustment,
    }));
    sections.push({
      key: 'workbook',
      title: 'Workbook entries',
      html: workbookHtml({
        letterhead: lh,
        template: cfg,
        title: 'WORKBOOK ENTRIES FOR THIS PURCHASE',
        meta: [
          [`${o.type} no.`, orderNo],
          ['Site', site.name],
          ...(vendor ? ([['Shop', vendor]] as [string, string][]) : []),
          ...(bill?.billNo ? ([['Bill no.', bill.billNo]] as [string, string][]) : []),
          ...(rows.length ? [] : ([['Note', o.status === 'APPROVED' ? 'No lines.' : 'Entries are made when the order is approved.']] as [string, string][])),
        ],
        rows,
        showSite: false,
        compact: true,
        fields: pf.workbook,
      }),
    });

    const arranged = arrangeSections(sections, oc.fileSections);
    if (!arranged.length) throw fail.bad('Every report section is hidden.', 'Show at least one section under "Arrange reports".');
    const pdf = await this.docs.renderFlow(arranged.map((s) => s.html), '');
    return { pdf, fileName: `Purchase-file-${o.type}-${orderNo.replace(/[^\w-]+/g, '_')}.pdf`, sections: arranged.map((s) => ({ title: s.title })) };
  }

  /** Several purchase files joined into one PDF (bulk export by date range, district or vendor). */
  async buildMany(orderIds: string[]): Promise<Buffer> {
    const out = await PDFDocument.create();
    out.setTitle('Purchase files');
    for (const id of orderIds) {
      const f = await this.build(id);
      const src = await PDFDocument.load(f.pdf);
      for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
    }
    return Buffer.from(await out.save());
  }

  async store(key: string, pdf: Buffer) {
    await this.storage.put(key, pdf, 'application/pdf');
  }

  orderLabel(o: Pick<Order, 'type' | 'number' | 'revision' | 'seqId'>) {
    return o.number ? `${o.type} ${o.number}${o.revision ? `-R${o.revision}` : ''}` : `${o.type} DRAFT-${String(o.seqId).padStart(4, '0')}`;
  }
}
