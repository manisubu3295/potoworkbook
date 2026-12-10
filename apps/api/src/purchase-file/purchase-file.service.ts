import { Injectable, Logger } from '@nestjs/common';
import { Bill, Order, SourceFile } from '@prisma/client';
import { displayDate, ExtractedBill, toLocalIso } from '@pow/core';
import { PDFDocument } from 'pdf-lib';
import { PrismaService } from '../common/prisma.service';
import { contentTotals, DocumentsService } from '../documents/documents.service';
import { PipelineService } from '../extraction/pipeline.service';
import { buildComparison } from '../quotations/comparison';
import { StorageService } from '../storage/storage.service';
import { estimateDateOf, estimateHtml, ratesLabel } from './estimate.controller';
import { ContentsEntry, coverHtml, noQuotationHtml, originalPagesHtml, originalUnavailableHtml, requestsHtml, reviewedDataHtml, workbookHtml } from './render-file';

interface Section {
  title: string;
  detail?: string;
  date?: string | Date | null;
  pdf: Buffer;
}

/**
 * The single purchase-file PDF of one order, in this order:
 *   cover and contents
 *   1. Internal Estimate (if made)
 *   2. Quotations: own-organisation quotation, store quotations as received (original pages + checked data),
 *      comparison statement, requests sent; or the "No store quotation" page
 *   3. Purchase Order / Work Order (with the Ratified mark when it applies)
 *   4. The bill / items list: original pages + the checked data table
 *   5. Workbook entries of this order
 * Every section starts on a new page with a band showing the order number, district, site and vendor.
 * Dates are printed exactly as recorded; nothing is generated.
 */
@Injectable()
export class PurchaseFileService {
  private log = new Logger('PurchaseFile');

  constructor(private prisma: PrismaService, private docs: DocumentsService, private pipeline: PipelineService, private storage: StorageService) {}

  private async originalPages(file: SourceFile, pages: number[]): Promise<{ png: Buffer; label: string }[]> {
    const list = pages.length ? pages : Array.from({ length: file.pageCount ?? 1 }, (_, i) => i + 1);
    const out: { png: Buffer; label: string }[] = [];
    for (const p of list) out.push({ png: await this.pipeline.pageImage(file, null, p, 110), label: `page ${p} of ${file.originalName}` });
    return out;
  }

  /** Original pages of a bill or store quotation, then its checked data. */
  private async billSections(b: Bill & { file: SourceFile }, caption: string, band: string, lh: any, cfg: any): Promise<Section[]> {
    const out: Section[] = [];
    let original: Buffer;
    try {
      const pages = await this.originalPages(b.file, b.pages);
      original = await this.docs.renderPdf(originalPagesHtml({ template: cfg, caption, pages }), `${caption} · original`, { band });
    } catch (e: any) {
      this.log.warn(`Original pages of ${b.id} could not be rendered: ${e.message}`);
      original = await this.docs.renderPdf(originalUnavailableHtml({ template: cfg, caption, fileName: b.file.originalName, sha256: b.file.sha256 }), caption, { band });
    }
    out.push({ title: `${caption}: original`, detail: [b.vendorName, b.billNo && `no. ${b.billNo}`].filter(Boolean).join(' · '), date: b.billDate ? toLocalIso(b.billDate) : null, pdf: original });
    const data = (b.data ?? b.extraction) as unknown as ExtractedBill | null;
    if (data) {
      const t = contentTotals({ lines: (data.lines ?? []) as any, charges: data.charges ?? [], supplyType: (data as any).supplyType, overrides: (data as any).overrides, amountInWords: data.printed?.amountInWords });
      const html = reviewedDataHtml({ letterhead: lh, template: cfg, title: `${caption.toUpperCase()}: CHECKED DATA`, data, status: b.status, reviewedAt: b.reviewedAt, path: b.path, totals: t, lineAmounts: t.lineAmounts });
      out.push({ title: `${caption}: checked data`, detail: b.reviewedAt ? `checked ${displayDate(b.reviewedAt)}` : b.status.replace(/_/g, ' ').toLowerCase(), pdf: await this.docs.renderPdf(html, `${caption} · checked data`, { band }) });
    }
    return out;
  }

  /**
   * The purchase file of one order. With reports: true it holds only the four reports of the purchase, in this
   * order: internal estimate(s), the bill (checked data, then its scanned pages), the PO/WO and the workbook
   * rows; each on its own pages with the letterhead at the top and the footer with page numbers.
   */
  async build(orderId: string, opts: { reports?: boolean } = {}): Promise<{ pdf: Buffer; fileName: string; sections: { title: string; page: number }[] }> {
    const four = !!opts.reports;
    const o = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const [entity, district, site, bill, estimates] = await Promise.all([
      this.prisma.entity.findUniqueOrThrow({ where: { id: o.entityId } }),
      this.prisma.district.findUniqueOrThrow({ where: { id: o.districtId } }),
      this.prisma.site.findUniqueOrThrow({ where: { id: o.siteId } }),
      o.billId ? this.prisma.bill.findUnique({ where: { id: o.billId }, include: { file: true } }) : null,
      this.prisma.estimate.findMany({ where: { OR: [{ orderId }, ...(o.billId ? [{ billId: o.billId }] : [])] }, orderBy: { createdAt: 'asc' } }),
    ]);
    const cfg = (await this.docs.templateFor(o.entityId)).config;
    const lh = await this.docs.letterhead(entity, cfg, district);
    const vendor = (o.content as any)?.vendor?.name ?? bill?.vendorName ?? '';
    const orderNo = o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : `DRAFT-${String(o.seqId).padStart(4, '0')}`;
    const band = `${o.type} ${orderNo}  ·  ${district.name}  ·  ${site.name}${vendor ? `  ·  ${vendor}` : ''}`;
    const sections: Section[] = [];

    // 1. Internal Estimate
    for (const estimate of estimates) {
      const h = await estimateHtml(this.prisma, this.docs, estimate.id);
      sections.push({ title: 'Internal Estimate', detail: `${estimate.number ?? ''} · ${ratesLabel(estimate.content as any)}`, date: new Date(`${estimateDateOf(estimate)}T12:00:00+05:30`), pdf: await this.docs.renderPdf(h.html, h.footer, { band }) });
    }

    // 2. Quotations (not in the four-report file)
    const qSections: Section[] = [];
    if (four) {
      // skipped
    } else if (bill) {
      const [entityQ, storeQ, requests] = await Promise.all([
        this.prisma.quotation.findFirst({ where: { billId: bill.id, status: 'ISSUED' } }),
        this.prisma.bill.findMany({ where: { forBillId: bill.id, kind: 'QUOTATION', status: { in: ['REVIEWED', 'PO_CREATED'] } }, include: { file: true }, orderBy: { createdAt: 'asc' } }),
        this.prisma.quotationRequest.findMany({ where: { billId: bill.id }, orderBy: { createdAt: 'asc' } }),
      ]);
      if (entityQ) {
        const h = await this.docs.quotationHtml(entityQ.id);
        const issuer = await this.prisma.entity.findUnique({ where: { id: entityQ.issuerEntityId }, select: { name: true } });
        qSections.push({ title: 'Quotation from own organisation', detail: [issuer?.name, entityQ.number].filter(Boolean).join(' · '), date: entityQ.docDate, pdf: await this.docs.renderPdf(h.html, h.footer, { band }) });
      }
      for (const [i, q] of storeQ.entries()) qSections.push(...(await this.billSections(q, `Store quotation ${i + 1}`, band, lh, cfg)));
      const cmp = await buildComparison(this.prisma, this.docs, bill.id);
      if (cmp) qSections.push({ title: 'Comparison statement', detail: `${cmp.rows.length} quotations`, date: new Date(), pdf: await this.docs.renderPdf(cmp.html, 'Comparison statement', { band }) });
      if (qSections.length && requests.length) qSections.push({ title: 'Quotation requests sent', detail: `${requests.length} store${requests.length > 1 ? 's' : ''}`, pdf: await this.docs.renderPdf(requestsHtml({ letterhead: lh, template: cfg, requests }), 'Quotation requests', { band }) });
      if (!qSections.length) {
        qSections.push({ title: 'No store quotation', detail: bill.noQuotationReason ?? '', pdf: await this.docs.renderPdf(noQuotationHtml({ letterhead: lh, template: cfg, reason: bill.noQuotationReason, requests }), 'Quotations', { band }) });
      }
    } else {
      qSections.push({ title: 'No store quotation', detail: o.noQuotationReason ?? '', pdf: await this.docs.renderPdf(noQuotationHtml({ letterhead: lh, template: cfg, reason: o.noQuotationReason, requests: [] }), 'Quotations', { band }) });
    }
    sections.push(...qSections);

    // in the four-report file the bill comes before the order, checked data first
    if (four && bill) sections.push(...(await this.billSections(bill, 'Bill', band, lh, cfg)).reverse());

    // 3. The order itself
    const oh = await this.docs.orderHtml(o.id);
    sections.push({ title: o.type === 'WO' ? 'Work Order' : 'Purchase Order', detail: `${orderNo}${o.ratified ? ' · ratified after purchase' : ''} · ${o.status.replace(/_/g, ' ').toLowerCase()}`, date: o.docDate, pdf: await this.docs.renderPdf(oh.html, oh.footer, { band, paper: oh.paper }) });

    // 4. The bill / items list
    if (bill && !four) sections.push(...(await this.billSections(bill, 'Bill', band, lh, cfg)));

    // 5. Workbook entries of this order
    const wb = await this.prisma.workbookEntry.findMany({ where: { orderId }, orderBy: [{ createdAt: 'asc' }] });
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
    const wbHtml = workbookHtml({
      letterhead: lh,
      template: cfg,
      title: 'WORKBOOK ENTRIES FOR THIS PURCHASE',
      meta: [
        [`${o.type} no.`, orderNo],
        ['Site', site.name],
        ...(rows.length ? [] : ([['Note', o.status === 'APPROVED' ? 'No lines.' : 'Entries are made when the order is approved.']] as [string, string][])),
      ],
      rows,
      showSite: false,
      landscape: true,
    });
    sections.push({ title: 'Workbook entries', detail: `${rows.length} row${rows.length === 1 ? '' : 's'}`, date: o.approvedAt, pdf: await this.docs.renderPdf(wbHtml, 'Workbook entries', { band, landscape: true }) });

    // assemble: cover first, then each section
    const counts: number[] = [];
    for (const s of sections) counts.push((await PDFDocument.load(s.pdf)).getPageCount());
    const contents: ContentsEntry[] = [];
    let page = four ? 1 : 2;
    sections.forEach((s, i) => {
      contents.push({ title: s.title, detail: s.detail, date: s.date ?? null, page });
      page += counts[i];
    });
    const cover = four ? Buffer.alloc(0) : await this.docs.renderPdf(
      coverHtml({
        letterhead: lh,
        template: cfg,
        meta: [
          [`${o.type} no.`, orderNo],
          [`${o.type} date`, displayDate(o.docDate)],
          ...(o.billDate ? ([['Bill date', displayDate(toLocalIso(o.billDate))]] as [string, string][]) : []),
          ['District', district.name],
          ['Site', site.name],
          ['Store / vendor', vendor],
          ['Grand total', `₹ ${Number(o.grandTotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`],
          ['Status', o.status.replace(/_/g, ' ').toLowerCase()],
        ],
        contents,
        generatedAt: new Date(),
      }),
      `Purchase file · ${o.type} ${orderNo}`,
      { band },
    );
    const out = await PDFDocument.create();
    out.setTitle(`Purchase file ${o.type} ${orderNo}`);
    out.setCreator('PO Workbook');
    for (const buf of [...(four ? [] : [cover]), ...sections.map((s) => s.pdf)]) {
      const src = await PDFDocument.load(buf);
      for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p);
    }
    const pdf = Buffer.from(await out.save());
    return { pdf, fileName: `${four ? 'Reports' : 'Purchase-file'}-${o.type}-${orderNo.replace(/[^\w-]+/g, '_')}.pdf`, sections: contents.map((c) => ({ title: c.title, page: c.page })) };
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
