import { displayDate } from '@pow/core';
import { esc, fonts, Letterhead, money, nl } from '../documents/render';
import { TemplateConfig } from '../templates/default-template';

/**
 * HTML pages of the purchase file and the workbook report that are not documents in their own right:
 * cover and contents, original pages, the reviewed data of a bill or quotation, the "no quotation" page,
 * and workbook tables. Every date printed here is the date recorded in the app, never a computed one.
 */

const qty = (n: unknown) => (n == null || n === '' ? '' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 }));

function base(t: TemplateConfig, extra = '', landscape = false) {
  const th = t.theme;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts()}
@page { size: A4 ${landscape ? 'landscape' : ''}; margin: 16mm 12mm 16mm 12mm; }
* { box-sizing: border-box; }
body { font-family: 'Noto Sans','Noto Sans Tamil',sans-serif; font-size: 9.5pt; color: #1c2533; margin: 0; }
.hd { display: flex; gap: 12px; align-items: center; border-bottom: 2.5px solid ${th.primary}; padding-bottom: 6px; margin-bottom: 10px; }
.hd img { max-height: 52px; } .hd h1 { font-size: 15pt; color: ${th.primary}; margin: 0; } .sub { color: ${th.muted}; font-size: 8.6pt; }
.title { text-align: center; font-weight: 700; font-size: 13pt; color: ${th.primary}; letter-spacing: 1px; margin: 6px 0 10px; }
h2 { font-size: 11pt; color: ${th.primary}; margin: 14px 0 6px; }
table { width: 100%; border-collapse: collapse; }
table.grid th { background: ${th.primary}; color: #fff; text-align: left; padding: 4px 5px; font-size: 8.4pt; font-weight: 700; }
table.grid td { border-bottom: 1px solid #dfe5ee; padding: 4px 5px; vertical-align: top; font-size: 8.6pt; }
table.grid tr.tot td { font-weight: 700; border-top: 1.5px solid ${th.primary}; }
table.grid tr.adj td { color: #a05a00; }
.r { text-align: right; white-space: nowrap; }
table.meta td { padding: 2px 4px; border: none; } table.meta td:first-child { color: ${th.muted}; width: 32%; }
.box { border: 1px solid #dfe5ee; border-radius: 4px; padding: 8px 10px; margin-top: 8px; }
.note { margin-top: 10px; font-size: 8.4pt; color: ${th.muted}; }
${extra}
</style></head><body>`;
}

function head(lh: Letterhead) {
  return `<div class="hd">${lh.logoDataUrl ? `<img src="${lh.logoDataUrl}" alt="">` : ''}<div><h1>${esc(lh.orgName)}</h1>${lh.trustLine ? `<div class="sub">${esc(lh.trustLine)}</div>` : ''}${lh.address ? `<div class="sub">${nl(lh.address)}</div>` : ''}</div></div>`;
}

export interface ContentsEntry {
  title: string;
  detail?: string;
  date?: string | Date | null;
  page: number;
}

/** Cover page: purchase details and the contents list with the dates as recorded. */
export function coverHtml(o: { letterhead: Letterhead; template: TemplateConfig; meta: [string, string][]; contents: ContentsEntry[]; generatedAt: Date }) {
  return `${base(o.template, `.cover-title { font-size: 20pt; margin: 40px 0 18px; }`)}
${head(o.letterhead)}
<div class="title cover-title">PURCHASE FILE</div>
<table class="meta">${o.meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${nl(v)}</b></td></tr>`).join('')}</table>
<h2>Contents</h2>
<table class="grid"><thead><tr><th>#</th><th>Section</th><th>Details</th><th>Date as recorded</th><th class="r">Page</th></tr></thead><tbody>
${o.contents.map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.title)}</td><td>${esc(c.detail ?? '')}</td><td>${c.date ? esc(displayDate(c.date)) : ''}</td><td class="r">${c.page}</td></tr>`).join('')}
</tbody></table>
<div class="note">File prepared on ${esc(displayDate(o.generatedAt))}. Each document keeps its own date as recorded in the app.</div>
</body></html>`;
}

/** Original pages (scans, photos, PDF pages rendered as images), one per printed page. */
export function originalPagesHtml(o: { template: TemplateConfig; caption: string; pages: { png: Buffer; label: string }[] }) {
  return `${base(o.template, `.pg { page-break-after: always; text-align: center; } .pg:last-child { page-break-after: auto; }
.pg img { max-width: 100%; max-height: 245mm; border: 1px solid #dfe5ee; } .cap { font-size: 8.4pt; color: #556; margin-bottom: 4px; text-align: left; }`)}
${o.pages.map((p) => `<div class="pg"><div class="cap">${esc(o.caption)} · ${esc(p.label)}</div><img src="data:image/png;base64,${p.png.toString('base64')}" alt=""></div>`).join('')}
</body></html>`;
}

/** The reviewed (checked) data of a bill or a store quotation, as saved after review. */
export function reviewedDataHtml(o: {
  letterhead: Letterhead;
  template: TemplateConfig;
  title: string;
  data: any;
  status: string;
  reviewedAt?: Date | null;
  path?: string | null;
  totals: { itemsTotal: number; taxRows: { rate: number; taxable: number; cgst: number; sgst: number; igst: number }[]; roundOff: number; grandTotal: number; amountInWords: string };
  lineAmounts: number[];
  /** Settings › PDF fields › Bill */
  fields?: Record<string, boolean>;
}) {
  const F = (k: string) => o.fields?.[k] !== false;
  const h = o.data?.header ?? {};
  const lines: any[] = o.data?.lines ?? [];
  const charges: any[] = o.data?.charges ?? [];
  const p = o.data?.printed ?? {};
  const meta: [string, string][] = [
    ['From', [h.vendorName, h.vendorAddress].filter(Boolean).join('\n')],
    ['GSTIN', F('gstin') ? h.vendorGstin ?? '' : ''],
    ['No.', h.billNo ?? ''],
    ['Date', h.billDate ? displayDate(h.billDate) : ''],
    ...(h.vehicleNo ? ([['Vehicle no.', h.vehicleNo]] as [string, string][]) : []),
    ...(F('billedTo') && (h.billingName || h.billingAddress) ? ([['Billed to', [h.billingName, h.billingAddress].filter(Boolean).join('\n')]] as [string, string][]) : []),
    ...(h.partyGstin ? ([['Party GSTIN', h.partyGstin]] as [string, string][]) : []),
    ...(h.irn ? ([['IRN', h.irn]] as [string, string][]) : []),
  ];
  const cols = [
    F('serial') && { th: '#', td: (l: any, i: number) => esc(l.serial ?? i + 1) },
    { th: 'Description', td: (l: any) => nl(l.description) },
    F('hsn') && { th: 'HSN', td: (l: any) => esc(l.hsn ?? '') },
    F('unit') && { th: 'Unit', td: (l: any) => esc(l.unit ?? '') },
    F('qty') && { th: 'Qty', r: true, td: (l: any) => qty(l.qty) },
    F('rate') && { th: 'Rate', r: true, td: (l: any) => (l.rate != null ? money(Number(l.rate)) : '') },
    F('discount') && { th: 'Disc %', r: true, td: (l: any) => (l.discountPct ? qty(l.discountPct) : '') },
    F('gstRate') && { th: 'GST %', r: true, td: (l: any) => String(l.gstRate ?? '') },
    { th: 'Amount (₹)', r: true, td: (_l: any, i: number) => money(o.lineAmounts[i]) },
  ].filter(Boolean) as { th: string; r?: boolean; td: (l: any, i: number) => string }[];
  const span = cols.length - 1;
  return `${base(o.template)}
${head(o.letterhead)}
<div class="title">${esc(o.title)}</div>
<table class="meta">${meta.filter(([, v]) => v).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${nl(v)}</td></tr>`).join('')}</table>
<h2>Items</h2>
<table class="grid"><thead><tr>${cols.map((c) => `<th class="${c.r ? 'r' : ''}">${c.th}</th>`).join('')}</tr></thead><tbody>
${lines.map((l, i) => `<tr>${cols.map((c) => `<td class="${c.r ? 'r' : ''}">${c.td(l, i)}</td>`).join('')}</tr>`).join('')}
<tr class="tot"><td colspan="${span}" class="r">Total of items</td><td class="r">${money(o.totals.itemsTotal)}</td></tr>
${charges.map((c) => `<tr><td colspan="${span}" class="r">${esc(c.label)}${c.taxable ? '' : ' (no GST)'}</td><td class="r">${money(Number(c.amount))}</td></tr>`).join('')}
${o.totals.taxRows
  .filter((r) => r.taxable || r.cgst || r.sgst || r.igst)
  .map((r) => `<tr><td colspan="${span}" class="r">GST ${r.rate}% on ${money(r.taxable)}${r.igst ? ' (IGST)' : ' (CGST + SGST)'}</td><td class="r">${money(r.cgst + r.sgst + r.igst)}</td></tr>`)
  .join('')}
${o.totals.roundOff ? `<tr><td colspan="${span}" class="r">Round off</td><td class="r">${money(o.totals.roundOff)}</td></tr>` : ''}
<tr class="tot"><td colspan="${span}" class="r">Grand total (checked)</td><td class="r">₹ ${money(o.totals.grandTotal)}</td></tr>
${F('printedTotal') && p.grandTotal != null ? `<tr><td colspan="${span}" class="r">Grand total as printed</td><td class="r">₹ ${money(Number(p.grandTotal))}</td></tr>` : ''}
</tbody></table>
${F('amountInWords') ? `<div class="note">Amount in words: ${esc(o.totals.amountInWords)}</div>` : ''}
</body></html>`;
}

/** Shown in place of quotations when none was obtained. */
export function noQuotationHtml(o: { letterhead: Letterhead; template: TemplateConfig; reason: string | null; requests: { vendorName: string; channel: string; createdAt: Date }[] }) {
  return `${base(o.template)}
${head(o.letterhead)}
<div class="title">QUOTATIONS</div>
<div class="box"><b>No store quotation attached.</b>${o.reason ? `<br>Reason: ${nl(o.reason)}` : ''}</div>
${
  o.requests.length
    ? `<h2>Quotation requests sent</h2><table class="grid"><thead><tr><th>#</th><th>Store</th><th>Sent by</th><th>Date</th></tr></thead><tbody>${o.requests
        .map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.vendorName)}</td><td>${esc(r.channel === 'PRINT' ? 'Printed request' : r.channel === 'EMAIL' ? 'Email' : 'WhatsApp')}</td><td>${esc(displayDate(r.createdAt))}</td></tr>`)
        .join('')}</tbody></table>`
    : ''
}
</body></html>`;
}

/** A list of quotation requests sent to stores (printed after the quotations when any exist). */
export function requestsHtml(o: { letterhead: Letterhead; template: TemplateConfig; requests: { vendorName: string; channel: string; createdAt: Date }[] }) {
  return `${base(o.template)}
${head(o.letterhead)}
<div class="title">QUOTATION REQUESTS SENT</div>
<table class="grid"><thead><tr><th>#</th><th>Store</th><th>Sent by</th><th>Date</th></tr></thead><tbody>${o.requests
    .map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.vendorName)}</td><td>${esc(r.channel === 'PRINT' ? 'Printed request' : r.channel === 'EMAIL' ? 'Email' : 'WhatsApp')}</td><td>${esc(displayDate(r.createdAt))}</td></tr>`)
    .join('')}</tbody></table>
</body></html>`;
}

/**
 * General purchase indent, in the client's paper format: heading, indent no. and date, institution and
 * department, the items with quantity to purchase, then the sign-off rows. Price columns are left for hand entry.
 */
export function indentHtml(o: {
  template: TemplateConfig;
  heading: string;
  indentNo: string | null;
  indentDate: string | null;
  institution: string;
  department: string;
  lines: { description: string; qty: number | null; unit: string | null }[];
}) {
  const css = `
table.ind { border: 1.2px solid #222; font-size: 9pt; }
table.ind td, table.ind th { border: 1px solid #222; padding: 3px 5px; vertical-align: middle; font-weight: 400; }
table.ind th { font-size: 8pt; text-align: center; }
table.ind .h1 { text-align: center; font-size: 13pt; font-weight: 600; }
table.ind .c { text-align: center; } table.ind .row { height: 22px; }
table.sg { margin-top: 10px; border: 1.2px solid #222; font-size: 9pt; }
table.sg td { border: 1px solid #222; padding: 4px 6px; height: 26px; vertical-align: top; }
table.sg td.tall { height: 46px; }`;
  const q = (l: { qty: number | null; unit: string | null }) => [qty(l.qty), l.unit ?? ''].filter(Boolean).join(' ');
  const rows = o.lines
    .map((l, i) => `<tr class="row"><td class="c">${i + 1}.</td><td>${esc(l.description)}</td><td></td><td></td><td class="c">${esc(q(l))}</td><td></td><td></td><td></td></tr>`)
    .join('');
  return `${base(o.template, css)}
<table class="ind">
  <colgroup><col style="width:6%"><col style="width:30%"><col style="width:10%"><col style="width:13%"><col style="width:12%"><col style="width:8%"><col style="width:8%"><col style="width:13%"></colgroup>
  <tr><td colspan="7" class="h1">${esc(o.heading.toUpperCase())}</td><td></td></tr>
  <tr><td colspan="4" style="border-bottom:none"></td><td colspan="2" class="c"><b>INDENT NO:</b></td><td colspan="2" class="c">${esc((o.indentNo ?? '').toUpperCase())}</td></tr>
  <tr><td colspan="3">GENERAL PURCHASE INDENT</td><td colspan="5"></td></tr>
  <tr><td colspan="3">INSTITUTION: ${esc(o.institution.toUpperCase())}</td><td colspan="2">DEPARTMENT:<br>${esc(o.department.toUpperCase())}</td><td>DATE :</td><td colspan="2" class="c">${esc(o.indentDate ? displayDate(o.indentDate) : '')}</td></tr>
  <tr><th>S.NO</th><th>ITEM DESCRIPTION</th><th>CO'S NAME</th><th>REQD QTY CURRENT STOCK IF ANY</th><th>QTY TO PURCHASE</th><th>UNITS</th><th>UNIT PRICE</th><th>TOTAL AMOUNT</th></tr>
  ${rows}
  <tr class="row"><td colspan="8"></td></tr>
  <tr><td colspan="2">Requested by :</td><td colspan="2"></td><td colspan="2">Stock Verified By:</td><td colspan="2"></td></tr>
</table>
<table class="sg">
  <colgroup><col style="width:17%"><col style="width:17%"><col style="width:13%"><col style="width:13%"><col style="width:10%"><col style="width:10%"><col style="width:10%"><col style="width:10%"></colgroup>
  <tr><td class="tall"></td><td class="tall"></td><td colspan="2" class="tall"></td><td colspan="4" class="tall">Approved By:</td></tr>
  <tr><td colspan="2">(Name , Sign. &amp; Designation)</td><td colspan="2">(Name , Sign. &amp; Designation)</td><td></td><td></td><td></td><td></td></tr>
  <tr><td colspan="2">Purchased By</td><td colspan="2" class="c">Received</td><td colspan="4" class="c">Received</td></tr>
  <tr><td colspan="4" style="border:none"></td><td colspan="4" class="c">Concerned Department/ Name &amp; Signature</td></tr>
</table>
</body></html>`;
}

/** Original file that cannot be shown as page images (for example DOCX without a renderer). */
export function originalUnavailableHtml(o: { template: TemplateConfig; caption: string; fileName: string; sha256: string }) {
  return `${base(o.template)}
<div class="title">${esc(o.caption)}</div>
<div class="box">The original file <b>${esc(o.fileName)}</b> could not be shown as page images here. It is kept unchanged in the app (SHA-256 ${esc(o.sha256)}) and can be downloaded from the bill screen.</div>
</body></html>`;
}

export interface WorkbookRowView {
  date: Date | string;
  site?: string;
  district?: string;
  vendorName: string | null;
  billNo: string | null;
  poNumber: string;
  item: string;
  hsn: string | null;
  unit: string | null;
  qty: number | null;
  rate: number | null;
  gstRate: number | null;
  taxable: number;
  gstAmount: number;
  total: number;
  category: string | null;
  remarks: string | null;
  isAdjustment: boolean;
}

export interface GroupTotal {
  key: string;
  rows: number;
  taxable: number;
  gstAmount: number;
  total: number;
}

/** Workbook table: in the purchase file (one order) and as the workbook report (filtered, with totals). */
export function workbookHtml(o: {
  letterhead: Letterhead;
  template: TemplateConfig;
  title: string;
  meta: [string, string][];
  rows: WorkbookRowView[];
  showSite: boolean;
  groups?: { title: string; totals: GroupTotal[] }[];
  truncated?: number;
  landscape?: boolean;
  /** one order's rows: shop, bill and order number are in the heading, not in every row */
  compact?: boolean;
  /** Settings › PDF fields › Workbook */
  fields?: Record<string, boolean>;
}) {
  const F = (k: string) => o.fields?.[k] !== false;
  const sum = (k: 'taxable' | 'gstAmount' | 'total') => o.rows.reduce((a, r) => a + r[k], 0);
  const tail = [F('taxable') && 'taxable', F('gstAmount') && 'gstAmount', 'total'].filter(Boolean) as ('taxable' | 'gstAmount' | 'total')[];
  const cols = 3 + (o.showSite ? 1 : 0) + (o.compact ? 0 : 3) - (F('date') ? 0 : 1) + ['hsn', 'qty', 'rate', 'gstRate', 'taxable', 'gstAmount'].filter(F).length;
  return `${base(o.template, '', o.landscape)}
${head(o.letterhead)}
<div class="title">${esc(o.title)}</div>
<table class="meta">${o.meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<br>
<table class="grid"><thead><tr>${F('date') ? '<th>Date</th>' : ''}${o.showSite ? '<th>Site</th>' : ''}${o.compact ? '' : '<th>Store / vendor</th><th>Bill no.</th><th>PO / WO no.</th>'}<th>Item</th>${F('hsn') ? '<th>HSN</th>' : ''}${F('qty') ? '<th class="r">Qty</th>' : ''}${F('rate') ? '<th class="r">Rate</th>' : ''}${F('gstRate') ? '<th class="r">GST %</th>' : ''}${F('taxable') ? '<th class="r">Taxable</th>' : ''}${F('gstAmount') ? '<th class="r">GST</th>' : ''}<th class="r">Total</th></tr></thead><tbody>
${o.rows
  .map(
    (r) =>
      `<tr class="${r.isAdjustment ? 'adj' : ''}">${F('date') ? `<td>${esc(displayDate(r.date))}</td>` : ''}${o.showSite ? `<td>${esc(r.site ?? '')}</td>` : ''}${o.compact ? '' : `<td>${esc(r.vendorName ?? '')}</td><td>${esc(r.billNo ?? '')}</td><td>${esc(r.poNumber)}</td>`}<td>${esc(r.item)}${F('notes') && r.category ? `<div class="sub">${esc(r.category)}</div>` : ''}${r.isAdjustment ? `<div class="sub">Adjusting entry${F('notes') && r.remarks ? `: ${esc(r.remarks)}` : ''}</div>` : F('notes') && r.remarks ? `<div class="sub">${esc(r.remarks)}</div>` : ''}</td>${F('hsn') ? `<td>${esc(r.hsn ?? '')}</td>` : ''}${F('qty') ? `<td class="r">${qty(r.qty)} ${esc(r.unit ?? '')}</td>` : ''}${F('rate') ? `<td class="r">${r.rate != null ? money(r.rate) : ''}</td>` : ''}${F('gstRate') ? `<td class="r">${r.gstRate ?? ''}</td>` : ''}${F('taxable') ? `<td class="r">${money(r.taxable)}</td>` : ''}${F('gstAmount') ? `<td class="r">${money(r.gstAmount)}</td>` : ''}<td class="r">${money(r.total)}</td></tr>`,
  )
  .join('')}
<tr class="tot"><td colspan="${cols - tail.length}" class="r">Total (${o.rows.length} rows)</td>${tail.map((k) => `<td class="r">${money(sum(k))}</td>`).join('')}</tr>
</tbody></table>
${o.truncated ? `<div class="note">Showing the first ${o.rows.length} rows of ${o.truncated}. Totals below cover all rows. Use the Excel export for the full list.</div>` : ''}
${(o.groups ?? [])
  .filter((g) => g.totals.length)
  .map(
    (g) => `<h2>${esc(g.title)}</h2><table class="grid"><thead><tr><th>${esc(g.title.replace(/^Totals by /, '').replace(/^./, (c) => c.toUpperCase()))}</th><th class="r">Rows</th><th class="r">Taxable</th><th class="r">GST</th><th class="r">Total</th></tr></thead><tbody>${g.totals
      .map((t) => `<tr><td>${esc(t.key)}</td><td class="r">${t.rows}</td><td class="r">${money(t.taxable)}</td><td class="r">${money(t.gstAmount)}</td><td class="r">${money(t.total)}</td></tr>`)
      .join('')}</tbody></table>`,
  )
  .join('')}
${o.rows.some((r) => r.isAdjustment) ? '<div class="note">Rows in amber are adjusting entries made when an order was amended or cancelled; the original rows are kept.</div>' : ''}
</body></html>`;
}
