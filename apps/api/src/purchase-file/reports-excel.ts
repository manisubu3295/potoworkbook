import { amountInWords, displayDate, DocCharge, DocLine, toLocalIso } from '@pow/core';
import type { Worksheet } from 'exceljs';
import { PrismaService } from '../common/prisma.service';
import { contentTotals, DocumentsService } from '../documents/documents.service';
import { Letterhead } from '../documents/render';
import { estimateDateOf, INTERNAL_LABEL, ratesLabel } from './estimate.controller';

/**
 * The four reports of one purchase as one Excel file, one sheet each, laid out like the printed documents:
 * letterhead at the top, the document's own number and dates, the item table with totals and amount in words,
 * and a footer with terms and signatory. Each sheet also prints with a page header and footer (A4, fit to width).
 *   1. Internal estimate (one sheet per estimate)   2. Bill   3. Purchase / Work order   4. Workbook
 */
const NAVY = 'FF1E3A6E';
const COLS = 9; // S.No, Item, HSN, Unit, Qty, Rate, GST %, Amount (+ spare for wide sheets)
const money = '#,##,##0.00';
type Content = { lines?: DocLine[]; charges?: DocCharge[]; supplyType?: any; overrides?: any; roundToRupee?: boolean; amountInWords?: string | null };

function letterhead(ws: Worksheet, lh: Letterhead, width: number) {
  const put = (text: string, size: number, bold = false, color = 'FF1F2937') => {
    const r = ws.addRow([text]);
    ws.mergeCells(r.number, 1, r.number, width);
    r.getCell(1).font = { size, bold, color: { argb: color } };
    r.getCell(1).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
  };
  put(lh.orgName, 16, true, NAVY);
  if (lh.trustLine) put(lh.trustLine, 10, false, 'FF4B5563');
  if (lh.address) put(lh.address.replace(/\s*\n\s*/g, ', '), 9, false, 'FF4B5563');
  const contact = [lh.phones && `Phone: ${lh.phones}`, lh.email && `Email: ${lh.email}`, lh.gstin && `GSTIN: ${lh.gstin}`].filter(Boolean).join('   ');
  if (contact) put(contact, 9, false, 'FF4B5563');
  const rule = ws.addRow([]);
  for (let c = 1; c <= width; c++) rule.getCell(c).border = { bottom: { style: 'medium', color: { argb: NAVY } } };
}

function title(ws: Worksheet, text: string, width: number, note?: string) {
  ws.addRow([]);
  const r = ws.addRow([text]);
  ws.mergeCells(r.number, 1, r.number, width);
  r.getCell(1).font = { size: 13, bold: true, color: { argb: NAVY } };
  r.getCell(1).alignment = { horizontal: 'center' };
  if (note) {
    const n = ws.addRow([note]);
    ws.mergeCells(n.number, 1, n.number, width);
    n.getCell(1).font = { size: 9, bold: true, color: { argb: 'FFB45309' } };
    n.getCell(1).alignment = { horizontal: 'center' };
  }
  ws.addRow([]);
}

/** Two columns of label: value pairs (left: party, right: document references). */
function refs(ws: Worksheet, left: [string, string][], right: [string, string][], width: number) {
  const rows = Math.max(left.length, right.length);
  const half = Math.ceil(width / 2);
  for (let i = 0; i < rows; i++) {
    const r = ws.addRow([]);
    const [ll, lv] = left[i] ?? ['', ''];
    const [rl, rv] = right[i] ?? ['', ''];
    r.getCell(1).value = ll;
    r.getCell(2).value = lv.replace(/\s*\n\s*/g, ', ');
    if (half > 2) ws.mergeCells(r.number, 2, r.number, half);
    r.getCell(half + 1).value = rl;
    r.getCell(half + 2).value = rv.replace(/\s*\n\s*/g, ', ');
    if (width > half + 2) ws.mergeCells(r.number, half + 2, r.number, width);
    for (const c of [1, half + 1]) r.getCell(c).font = { size: 9, color: { argb: 'FF6B7280' } };
    for (const c of [2, half + 2]) {
      r.getCell(c).font = { size: 10, bold: c === half + 2 && i === 0 };
      r.getCell(c).alignment = { wrapText: true, vertical: 'top' };
    }
  }
  ws.addRow([]);
}

function header(ws: Worksheet, labels: string[]) {
  const r = ws.addRow(labels);
  r.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.alignment = { vertical: 'middle', wrapText: true };
  });
  ws.views = [{ state: 'normal' }];
  return r.number;
}

/** Items, charges, GST rows, round-off, grand total and amount in words of one document. */
function itemTable(ws: Worksheet, c: Content) {
  const t = contentTotals(c as any);
  header(ws, ['S.No', 'Description', 'HSN/SAC', 'Unit', 'Qty', 'Rate', 'Disc %', 'GST %', 'Amount']);
  (c.lines ?? []).forEach((l, i) => {
    const r = ws.addRow([i + 1, l.description, l.hsn ?? '', l.unit ?? '', l.qty ?? null, l.rate ?? null, l.discountPct || null, l.gstRate ?? null, t.lineAmounts[i] ?? 0]);
    r.getCell(2).alignment = { wrapText: true };
  });
  const label = (text: string, value: number, bold = false) => {
    const r = ws.addRow([]);
    r.getCell(2).value = text;
    ws.mergeCells(r.number, 2, r.number, 8);
    r.getCell(2).alignment = { horizontal: 'right' };
    r.getCell(9).value = value;
    r.getCell(9).numFmt = money;
    if (bold) r.font = { bold: true };
    return r;
  };
  for (const ch of c.charges ?? []) if (ch.amount) label(`${ch.label}${ch.taxable ? '' : ' (no GST)'}`, ch.amount);
  label('Taxable value', t.taxable + t.nonTaxable);
  for (const tr of t.taxRows) {
    if (tr.cgst) label(`CGST @ ${tr.rate / 2}% on ${tr.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, tr.cgst);
    if (tr.sgst) label(`SGST @ ${tr.rate / 2}% on ${tr.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, tr.sgst);
    if (tr.igst) label(`IGST @ ${tr.rate}% on ${tr.taxable.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, tr.igst);
  }
  if (t.roundOff) label('Round off', t.roundOff);
  const g = label('Grand total', t.grandTotal, true);
  g.getCell(9).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
  ws.addRow([]);
  const w = ws.addRow(['Amount in words:', c.amountInWords || t.amountInWords || amountInWords(t.grandTotal)]);
  ws.mergeCells(w.number, 2, w.number, 9);
  w.getCell(1).font = { size: 9, color: { argb: 'FF6B7280' } };
  w.getCell(2).font = { bold: true };
}

function footer(ws: Worksheet, terms: string[], notes: string | null | undefined, sign: { label?: string | null; name?: string | null; designation?: string | null } | null, orgName: string) {
  if (terms.length) {
    ws.addRow([]);
    ws.addRow(['Terms and conditions']).getCell(1).font = { bold: true, size: 10 };
    terms.forEach((x, i) => {
      const r = ws.addRow([`${i + 1}.`, x]);
      ws.mergeCells(r.number, 2, r.number, 9);
      r.getCell(2).alignment = { wrapText: true };
    });
  }
  if (notes) {
    ws.addRow([]);
    const r = ws.addRow(['Notes', notes]);
    ws.mergeCells(r.number, 2, r.number, 9);
    r.getCell(2).alignment = { wrapText: true };
  }
  ws.addRow([]);
  ws.addRow([]);
  const a = ws.addRow([]);
  a.getCell(7).value = `For ${orgName}`;
  ws.mergeCells(a.number, 7, a.number, 9);
  a.getCell(7).alignment = { horizontal: 'right' };
  ws.addRow([]);
  ws.addRow([]);
  const b = ws.addRow([]);
  b.getCell(7).value = [sign?.name, sign?.designation, sign?.label || 'Authorised Signatory'].filter(Boolean).join(' · ');
  ws.mergeCells(b.number, 7, b.number, 9);
  b.getCell(7).alignment = { horizontal: 'right' };
  b.getCell(7).border = { top: { style: 'thin' } };
}

function sheetSetup(ws: Worksheet, docName: string, orgName: string, widths: number[], landscape = false) {
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.getColumn(5).numFmt = '#,##0.###';
  for (const c of [6, 9]) ws.getColumn(c).numFmt = money;
  ws.pageSetup = { paperSize: 9, orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } };
  const esc = (x: string) => x.replace(/&/g, '&&');
  ws.headerFooter = { oddHeader: `&L&8${esc(orgName)}&R&8${esc(docName)}`, oddFooter: `&L&8${esc(docName)}&RPage &P of &N` };
}

const ITEM_WIDTHS = [6, 40, 11, 8, 10, 12, 8, 8, 15];

export async function purchaseReportsXlsx(prisma: PrismaService, docs: DocumentsService, orderId: string): Promise<{ buf: Buffer; fileName: string }> {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const [entity, district, site, bill, estimates, wb] = await Promise.all([
    prisma.entity.findUniqueOrThrow({ where: { id: o.entityId } }),
    prisma.district.findUniqueOrThrow({ where: { id: o.districtId } }),
    prisma.site.findUniqueOrThrow({ where: { id: o.siteId } }),
    o.billId ? prisma.bill.findUnique({ where: { id: o.billId } }) : null,
    prisma.estimate.findMany({ where: { OR: [{ orderId }, ...(o.billId ? [{ billId: o.billId }] : [])] }, orderBy: { createdAt: 'asc' } }),
    prisma.workbookEntry.findMany({ where: { orderId }, orderBy: [{ createdAt: 'asc' }] }),
  ]);
  const cfg = (await docs.templateFor(o.entityId)).config;
  const lh = await docs.letterhead(entity, cfg, district);
  const oc = o.content as any;
  const orderNo = o.number ? `${o.number}${o.revision ? `-R${o.revision}` : ''}` : `DRAFT-${String(o.seqId).padStart(4, '0')}`;
  const vendor = oc?.vendor?.name ?? bill?.vendorName ?? '';
  const ExcelJS = await import('exceljs');
  const book = new ExcelJS.Workbook();
  book.creator = 'PO Workbook';

  // 1. Internal estimates
  estimates.forEach((e, i) => {
    const c = e.content as any;
    const name = estimates.length > 1 ? `Estimate ${i + 1}` : 'Internal estimate';
    const ws = book.addWorksheet(name);
    sheetSetup(ws, `${c.title || 'Internal estimate'} ${e.number ?? ''}`, lh.orgName, ITEM_WIDTHS);
    letterhead(ws, lh, COLS);
    title(ws, c.title || 'INTERNAL ESTIMATE', COLS, INTERNAL_LABEL);
    refs(
      ws,
      [['For', [c.to?.name, c.to?.address].filter(Boolean).join(', ')], ['Subject', c.subject ?? ''], ...(c.referenceText || c.referenceDate ? ([['Reference', `${c.referenceText ?? ''}${c.referenceDate ? ` dated ${displayDate(c.referenceDate)}` : ''}`]] as [string, string][]) : [])],
      [['Estimate no.', e.number ?? ''], ['Date', displayDate(estimateDateOf(e))], ['Site', c.siteName || site.name], ['District', district.name], ['Rates', ratesLabel(c)], [`${o.type} no.`, orderNo]],
      COLS,
    );
    itemTable(ws, c);
    footer(ws, c.terms ?? [], c.notes, c.signatory ?? { label: 'Prepared by' }, lh.orgName);
  });

  // 2. Bill (as checked)
  if (bill) {
    const d = (bill.data ?? bill.extraction ?? {}) as any;
    const h = d.header ?? {};
    const ws = book.addWorksheet('Bill');
    sheetSetup(ws, `Bill ${bill.billNo ?? ''} · ${bill.vendorName ?? ''}`, lh.orgName, ITEM_WIDTHS);
    letterhead(ws, lh, COLS);
    title(ws, 'BILL (AS CHECKED)', COLS, 'Copied from the vendor bill and checked; the original is kept unchanged');
    refs(
      ws,
      [['Store', [bill.vendorName, h.vendorAddress].filter(Boolean).join(', ')], ['GSTIN', bill.vendorGstin ?? h.vendorGstin ?? ''], ...(h.vehicleNo ? ([['Vehicle no.', h.vehicleNo]] as [string, string][]) : [])],
      [['Bill no.', bill.billNo ?? ''], ['Bill date', bill.billDate ? displayDate(toLocalIso(bill.billDate)) : ''], ['Site', site.name], ['District', district.name], ['Checked on', bill.reviewedAt ? displayDate(bill.reviewedAt) : '']],
      COLS,
    );
    itemTable(ws, { lines: d.lines ?? [], charges: d.charges ?? [], supplyType: d.supplyType, overrides: d.overrides, roundToRupee: d.roundToRupee, amountInWords: d.printed?.amountInWords });
  }

  // 3. Purchase / Work order
  {
    const ws = book.addWorksheet(o.type === 'WO' ? 'Work order' : 'Purchase order');
    sheetSetup(ws, `${o.type} ${orderNo}`, lh.orgName, ITEM_WIDTHS);
    letterhead(ws, lh, COLS);
    title(ws, oc?.title || (o.type === 'WO' ? 'WORK ORDER' : 'PURCHASE ORDER'), COLS, o.ratified ? `RATIFIED AFTER PURCHASE · Bill dated ${o.billDate ? displayDate(toLocalIso(o.billDate)) : ''}` : o.status === 'APPROVED' ? undefined : `${o.status.replace(/_/g, ' ')}`);
    refs(
      ws,
      [
        ['To', [oc?.vendor?.name, oc?.vendor?.address].filter(Boolean).join(', ')],
        ['GSTIN', oc?.vendor?.gstin ?? ''],
        ['Bill to', [oc?.billTo?.name ?? site.billingName ?? entity.name, oc?.billTo?.address ?? site.billingAddress ?? entity.address].filter(Boolean).join(', ')],
        ['Deliver to', String(oc?.deliverTo ?? [site.name, site.address].filter(Boolean).join(', ')).replace(/\s*\n\s*/g, ', ')],
        ...(oc?.referenceText || oc?.referenceDate ? ([['Reference', `${oc.referenceText ?? ''}${oc.referenceDate ? ` dated ${displayDate(oc.referenceDate)}` : ''}`]] as [string, string][]) : []),
      ],
      [[`${o.type} no.`, orderNo], ['Date', displayDate(o.docDate)], ['Site', oc?.siteName || site.name], ['District', district.name], ['Vendor bill no.', oc?.bill?.no ?? ''], ['Bill date', o.billDate ? displayDate(toLocalIso(o.billDate)) : '']],
      COLS,
    );
    itemTable(ws, oc);
    footer(ws, oc?.terms ?? [], oc?.notes, oc?.signatory ?? null, lh.orgName);
  }

  // 4. Workbook rows of this purchase
  {
    const ws = book.addWorksheet('Workbook');
    const W = [11, 36, 10, 7, 9, 11, 7, 13, 12, 13, 14, 18];
    sheetSetup(ws, `Workbook · ${o.type} ${orderNo}`, lh.orgName, W, true);
    for (const c of [6, 8, 9, 10]) ws.getColumn(c).numFmt = money;
    ws.getColumn(9).numFmt = money;
    letterhead(ws, lh, W.length);
    title(ws, 'WORKBOOK ENTRIES FOR THIS PURCHASE', W.length);
    refs(ws, [['Store', vendor], ['Bill no.', bill?.billNo ?? '']], [[`${o.type} no.`, orderNo], ['Site', site.name], ['District', district.name]], W.length);
    header(ws, ['Date', 'Item', 'HSN/SAC', 'Unit', 'Qty', 'Rate', 'GST %', 'Taxable', 'GST', 'Total', 'Category', 'Remarks']);
    if (!wb.length) {
      const r = ws.addRow([o.status === 'APPROVED' ? 'No rows.' : 'Rows are added when the order is approved.']);
      ws.mergeCells(r.number, 1, r.number, W.length);
      r.getCell(1).font = { italic: true, color: { argb: 'FF6B7280' } };
    }
    const n = (x: any) => (x == null ? null : Number(x));
    for (const r of wb) {
      const row = ws.addRow([toLocalIso(r.date).split('-').reverse().join('-'), `${r.item}${r.isAdjustment ? ' (adjustment)' : ''}`, r.hsn ?? '', r.unit ?? '', n(r.qty), n(r.rate), n(r.gstRate), n(r.taxable), n(r.gstAmount), n(r.total), r.category ?? '', r.remarks ?? '']);
      row.getCell(2).alignment = { wrapText: true };
    }
    if (wb.length) {
      const sum = (k: 'taxable' | 'gstAmount' | 'total') => Math.round(wb.reduce((a, r) => a + Number(r[k]), 0) * 100) / 100;
      const t = ws.addRow(['Total', '', '', '', null, null, null, sum('taxable'), sum('gstAmount'), sum('total')]);
      t.font = { bold: true };
      for (const c of [8, 9, 10]) t.getCell(c).border = { top: { style: 'thin' }, bottom: { style: 'double' } };
    }
  }

  const buf = Buffer.from(await book.xlsx.writeBuffer());
  return { buf, fileName: `Reports-${o.type}-${orderNo.replace(/[^\w-]+/g, '_')}.xlsx` };
}
