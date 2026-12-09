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
}) {
  const h = o.data?.header ?? {};
  const lines: any[] = o.data?.lines ?? [];
  const charges: any[] = o.data?.charges ?? [];
  const p = o.data?.printed ?? {};
  const meta: [string, string][] = [
    ['From', [h.vendorName, h.vendorAddress].filter(Boolean).join('\n')],
    ['GSTIN', h.vendorGstin ?? ''],
    ['No.', h.billNo ?? ''],
    ['Date', h.billDate ? displayDate(h.billDate) : ''],
    ...(h.vehicleNo ? ([['Vehicle no.', h.vehicleNo]] as [string, string][]) : []),
    ...(h.billingName || h.billingAddress ? ([['Billed to', [h.billingName, h.billingAddress].filter(Boolean).join('\n')]] as [string, string][]) : []),
    ...(h.partyGstin ? ([['Party GSTIN', h.partyGstin]] as [string, string][]) : []),
    ...(h.irn ? ([['IRN', h.irn]] as [string, string][]) : []),
    ['Status', `${o.status.replace(/_/g, ' ').toLowerCase()}${o.reviewedAt ? ` · checked ${displayDate(o.reviewedAt)}` : ''}${o.path ? ` · read by ${o.path.toLowerCase()}` : ''}`],
  ];
  return `${base(o.template)}
${head(o.letterhead)}
<div class="title">${esc(o.title)}</div>
<table class="meta">${meta.filter(([, v]) => v).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${nl(v)}</td></tr>`).join('')}</table>
<h2>Items</h2>
<table class="grid"><thead><tr><th>#</th><th>Description</th><th>HSN</th><th>Unit</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Disc %</th><th class="r">GST %</th><th class="r">Amount (₹)</th></tr></thead><tbody>
${lines.map((l, i) => `<tr><td>${esc(l.serial ?? i + 1)}</td><td>${nl(l.description)}</td><td>${esc(l.hsn ?? '')}</td><td>${esc(l.unit ?? '')}</td><td class="r">${qty(l.qty)}</td><td class="r">${l.rate != null ? money(Number(l.rate)) : ''}</td><td class="r">${l.discountPct ? qty(l.discountPct) : ''}</td><td class="r">${l.gstRate ?? ''}</td><td class="r">${money(o.lineAmounts[i])}</td></tr>`).join('')}
<tr class="tot"><td colspan="8" class="r">Total of items</td><td class="r">${money(o.totals.itemsTotal)}</td></tr>
${charges.map((c) => `<tr><td colspan="8" class="r">${esc(c.label)}${c.taxable ? '' : ' (no GST)'}</td><td class="r">${money(Number(c.amount))}</td></tr>`).join('')}
${o.totals.taxRows
  .filter((r) => r.taxable || r.cgst || r.sgst || r.igst)
  .map((r) => `<tr><td colspan="8" class="r">GST ${r.rate}% on ${money(r.taxable)}${r.igst ? ' (IGST)' : ' (CGST + SGST)'}</td><td class="r">${money(r.cgst + r.sgst + r.igst)}</td></tr>`)
  .join('')}
${o.totals.roundOff ? `<tr><td colspan="8" class="r">Round off</td><td class="r">${money(o.totals.roundOff)}</td></tr>` : ''}
<tr class="tot"><td colspan="8" class="r">Grand total (checked)</td><td class="r">₹ ${money(o.totals.grandTotal)}</td></tr>
${p.grandTotal != null ? `<tr><td colspan="8" class="r">Grand total as printed</td><td class="r">₹ ${money(Number(p.grandTotal))}</td></tr>` : ''}
</tbody></table>
<div class="note">Amount in words: ${esc(o.totals.amountInWords)}</div>
</body></html>`;
}

/** Shown in place of quotations when none was obtained. */
export function noQuotationHtml(o: { letterhead: Letterhead; template: TemplateConfig; reason: string | null; requests: { vendorName: string; channel: string; createdAt: Date }[] }) {
  return `${base(o.template)}
${head(o.letterhead)}
<div class="title">QUOTATIONS</div>
<div class="box"><b>No quotation obtained.</b><br>Reason recorded: ${o.reason ? nl(o.reason) : '<i>none recorded</i>'}</div>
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
}) {
  const sum = (k: 'taxable' | 'gstAmount' | 'total') => o.rows.reduce((a, r) => a + r[k], 0);
  const cols = 11 + (o.showSite ? 1 : 0);
  return `${base(o.template, '', o.landscape)}
${head(o.letterhead)}
<div class="title">${esc(o.title)}</div>
<table class="meta">${o.meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<br>
<table class="grid"><thead><tr><th>Date</th>${o.showSite ? '<th>Site</th>' : ''}<th>Store / vendor</th><th>Bill no.</th><th>PO / WO no.</th><th>Item</th><th>HSN</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">GST %</th><th class="r">Taxable</th><th class="r">GST</th><th class="r">Total</th></tr></thead><tbody>
${o.rows
  .map(
    (r) =>
      `<tr class="${r.isAdjustment ? 'adj' : ''}"><td>${esc(displayDate(r.date))}</td>${o.showSite ? `<td>${esc(r.site ?? '')}</td>` : ''}<td>${esc(r.vendorName ?? '')}</td><td>${esc(r.billNo ?? '')}</td><td>${esc(r.poNumber)}</td><td>${esc(r.item)}${r.category ? `<div class="sub">${esc(r.category)}</div>` : ''}${r.isAdjustment ? `<div class="sub">Adjusting entry${r.remarks ? `: ${esc(r.remarks)}` : ''}</div>` : r.remarks ? `<div class="sub">${esc(r.remarks)}</div>` : ''}</td><td>${esc(r.hsn ?? '')}</td><td class="r">${qty(r.qty)} ${esc(r.unit ?? '')}</td><td class="r">${r.rate != null ? money(r.rate) : ''}</td><td class="r">${r.gstRate ?? ''}</td><td class="r">${money(r.taxable)}</td><td class="r">${money(r.gstAmount)}</td><td class="r">${money(r.total)}</td></tr>`,
  )
  .join('')}
<tr class="tot"><td colspan="${cols - 1}" class="r">Total (${o.rows.length} rows)</td><td class="r">${money(sum('taxable'))}</td><td class="r">${money(sum('gstAmount'))}</td><td class="r">${money(sum('total'))}</td></tr>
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
