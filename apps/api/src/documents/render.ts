import * as fs from 'fs';
import * as path from 'path';
import { ComputedTotals, displayDate, DocLine, Override } from '@pow/core';
import { TemplateConfig } from '../templates/default-template';

/**
 * HTML for PDFs (A4, printed by Chromium). One layout serves PO, WO and entity quotations:
 * letterhead (logo, name, trust line, address), a two-column reference block, a framed party block,
 * the item table, GST rows, totals, amount in words, terms and the signatory. Fonts are embedded,
 * so Tamil renders the same on every server.
 */

export const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
export const nl = (v: unknown) => esc(v).replace(/\n/g, '<br>');
export const money = (n: number | null | undefined) =>
  n == null || isNaN(n) ? '' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qty = (n: number | null | undefined) => (n == null ? '' : n.toLocaleString('en-IN', { maximumFractionDigits: 3 }));

let fontCss: string | null = null;
export function fonts(): string {
  if (fontCss) return fontCss;
  const base = path.dirname(require.resolve('@fontsource/noto-sans/package.json'));
  const ta = path.dirname(require.resolve('@fontsource/noto-sans-tamil/package.json'));
  const face = (family: string, file: string, weight: number) =>
    `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}) format('woff2');}`;
  fontCss = [
    face('Noto Sans', path.join(base, 'files/noto-sans-latin-400-normal.woff2'), 400),
    face('Noto Sans', path.join(base, 'files/noto-sans-latin-700-normal.woff2'), 700),
    face('Noto Sans', path.join(base, 'files/noto-sans-latin-ext-400-normal.woff2'), 400),
    face('Noto Sans Tamil', path.join(ta, 'files/noto-sans-tamil-tamil-400-normal.woff2'), 400),
    face('Noto Sans Tamil', path.join(ta, 'files/noto-sans-tamil-tamil-700-normal.woff2'), 700),
  ].join('\n');
  return fontCss;
}

export interface Letterhead {
  orgName: string;
  trustLine?: string | null;
  address?: string | null;
  phones?: string | null;
  email?: string | null;
  gstin?: string | null;
  logoDataUrl?: string | null;
}

export interface RenderDoc {
  kind: 'PO' | 'WO' | 'QUOTATION' | 'ESTIMATE';
  title: string;
  status: string;
  number: string | null;
  draftRef: string;
  revision?: number;
  docDate: Date;
  letterhead: Letterhead;
  /** label + value pairs for the right-hand reference block */
  refs: [string, string][];
  party: { label: string; name: string; address?: string | null; gstin?: string | null; phone?: string | null };
  billTo?: { name?: string | null; address?: string | null; gstin?: string | null; sendBillsTo?: string | null } | null;
  deliverTo?: string | null;
  referenceText?: string | null;
  referenceDate?: string | null;
  subject?: string | null;
  lines: (DocLine & { amountOverride?: Override })[];
  charges: { label: string; amount: number; taxable: boolean }[];
  totals: ComputedTotals;
  amountInWords: string;
  terms: string[];
  notes?: string | null;
  period?: string | null;
  signatory: { label: string; name?: string | null; designation?: string | null; forName: string };
  ratified?: { billDate: string } | null;
  cancelled?: { reason: string } | null;
  footer?: string | null;
  internalNote?: string | null;
  template: TemplateConfig;
}

const COLS: { key: keyof TemplateConfig['columns']; head: string; cls?: string; cell: (l: DocLine, i: number, amt: number) => string }[] = [
  { key: 'serial', head: 'S.No', cls: 'c', cell: (_l, i) => String(i + 1) },
  { key: 'itemCode', head: 'Item code', cell: (l) => esc(l.itemCode) },
  { key: 'description', head: 'Description', cls: 'desc', cell: (l) => `${nl(l.description)}${l.period ? `<div class="sub">${esc(l.period)}</div>` : ''}${l.remarks ? `<div class="sub">${esc(l.remarks)}</div>` : ''}` },
  { key: 'indentNo', head: 'Indent no.', cell: (l) => esc(l.indentNo) },
  { key: 'hsn', head: 'HSN/SAC', cls: 'c', cell: (l) => esc(l.hsn) },
  { key: 'unit', head: 'Unit', cls: 'c', cell: (l) => esc(l.unit) },
  { key: 'qty', head: 'Qty', cls: 'r', cell: (l) => qty(l.qty) },
  { key: 'rate', head: 'Rate', cls: 'r', cell: (l) => money(l.rate) },
  { key: 'discount', head: 'Disc %', cls: 'r', cell: (l) => (l.discountPct ? qty(l.discountPct) : '') },
  { key: 'gstRate', head: 'GST %', cls: 'r', cell: (l) => (l.gstRate == null ? '' : `${qty(l.gstRate)}`) },
  { key: 'amount', head: 'Amount', cls: 'r', cell: (l, _i, amt) => `${(l as any).amountOverride ? '<span class="lock" title="overridden">&#128274;</span> ' : ''}${money(amt)}` },
];

export function renderDocumentHtml(d: RenderDoc): string {
  const t = d.template;
  const th = t.theme;
  const cols = COLS.filter((c) => t.columns[c.key]);
  const amountCol = cols.findIndex((c) => c.key === 'amount');
  const spanBeforeAmount = amountCol >= 0 ? amountCol : cols.length - 1;
  const intra = d.totals.supplyType === 'INTRA';
  const isDraft = d.status === 'DRAFT' || d.status === 'PENDING_APPROVAL';
  const numberText = d.number ? `${d.number}${d.revision ? `-R${d.revision}` : ''}` : d.draftRef;

  const sumRow = (label: string, value: string, strong = false) =>
    `<tr class="${strong ? 'grand' : 'sum'}"><td colspan="${spanBeforeAmount}" class="r">${label}</td><td class="r">${value}</td>${amountCol < cols.length - 1 ? `<td colspan="${cols.length - 1 - amountCol}"></td>` : ''}</tr>`;

  const taxRows = d.totals.taxRows
    .filter((r) => r.taxable !== 0 || r.cgst || r.sgst || r.igst)
    .map((r) =>
      intra
        ? sumRow(`CGST @ ${r.rate / 2}% on ${money(r.taxable)}`, money(r.cgst)) + sumRow(`SGST @ ${r.rate / 2}% on ${money(r.taxable)}`, money(r.sgst))
        : sumRow(`IGST @ ${r.rate}% on ${money(r.taxable)}`, money(r.igst)),
    )
    .join('');

  const lh = d.letterhead;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.title)} ${esc(numberText)}</title><style>
${fonts()}
@page { size: ${t.paper}; margin: 14mm 12mm 18mm 12mm; }
* { box-sizing: border-box; }
body { font-family: 'Noto Sans', 'Noto Sans Tamil', sans-serif; color: #1c2533; font-size: 10pt; margin: 0; }
.hd { display: flex; gap: 14px; align-items: center; border-bottom: 2.5px solid ${th.primary}; padding-bottom: 8px; }
.hd img { height: 58px; width: auto; }
.org { flex: 1; }
.org h1 { margin: 0; font-size: 17pt; color: ${th.primary}; letter-spacing: .2px; }
.org .trust { color: ${th.muted}; font-size: 9pt; margin-top: 1px; }
.org .addr { font-size: 8.6pt; color: #334; margin-top: 3px; }
.title { text-align: center; margin: 10px 0 8px; font-size: 13pt; font-weight: 700; letter-spacing: 1.5px; color: ${th.primary}; }
.badges { text-align: center; margin: -4px 0 8px; }
.badge { display: inline-block; border: 1.5px solid #a05a00; color: #a05a00; padding: 2px 10px; border-radius: 3px; font-weight: 700; font-size: 9pt; letter-spacing: .5px; margin: 0 4px; }
.badge.cancel { border-color: #b42318; color: #b42318; }
.badge.internal { border-color: ${th.muted}; color: ${th.muted}; }
.grid { display: grid; grid-template-columns: 1.25fr 1fr; gap: 10px; margin-bottom: 8px; }
.box { border: 1px solid #c9d2e0; border-radius: 4px; padding: 7px 9px; }
.box .lbl { font-size: 8pt; text-transform: uppercase; letter-spacing: .6px; color: ${th.muted}; margin-bottom: 2px; }
.box .sendto { margin-top: 4px; color: ${th.muted}; font-size: 8.5pt; }
.box .name { font-weight: 700; font-size: 10.5pt; }
.refs { width: 100%; border-collapse: collapse; }
.refs td { padding: 2px 0; vertical-align: top; font-size: 9.4pt; }
.refs td:first-child { color: ${th.muted}; width: 42%; }
.refline { margin: 6px 0; font-size: 9.6pt; }
table.items { width: 100%; border-collapse: collapse; margin-top: 6px; }
table.items th { background: ${th.primary}; color: #fff; font-weight: 700; font-size: 8.6pt; padding: 5px 5px; text-align: left; }
table.items td { border-bottom: 1px solid #dfe5ee; padding: 4px 5px; vertical-align: top; font-size: 9.2pt; }
table.items .c { text-align: center; } table.items .r { text-align: right; white-space: nowrap; }
table.items .desc { width: 40%; }
table.items .sub { color: ${th.muted}; font-size: 8.4pt; }
tr.sum td { border-bottom: none; padding: 2px 5px; }
tr.grand td { border-top: 1.5px solid ${th.primary}; border-bottom: 1.5px solid ${th.primary}; font-weight: 700; font-size: 10.5pt; padding: 5px; }
thead { display: table-header-group; } tr { page-break-inside: avoid; }
.words { margin-top: 8px; font-size: 9.6pt; } .words b { color: ${th.primary}; }
.terms { margin-top: 10px; font-size: 9pt; } .terms ol { margin: 3px 0 0 16px; padding: 0; }
.sign { margin-top: 26px; display: flex; justify-content: flex-end; page-break-inside: avoid; }
.sign div { text-align: center; min-width: 220px; } .sign .for { font-weight: 700; margin-bottom: 38px; }
.lock { font-size: 7pt; }
.foot { margin-top: 14px; font-size: 8pt; color: ${th.muted}; text-align: center; }
.wm { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 80pt; color: rgba(20,48,90,.06); transform: rotate(-28deg); font-weight: 700; z-index: -1; }
</style></head><body>
${isDraft ? `<div class="wm">DRAFT</div>` : ''}${d.cancelled ? `<div class="wm" style="color:rgba(180,35,24,.08)">CANCELLED</div>` : ''}
<div class="hd">
  ${lh.logoDataUrl ? `<img src="${lh.logoDataUrl}" alt="">` : ''}
  <div class="org">
    <h1>${esc(lh.orgName)}</h1>
    ${lh.trustLine ? `<div class="trust">${esc(lh.trustLine)}</div>` : ''}
    <div class="addr">${[lh.address && nl(lh.address), lh.phones && `Phone: ${esc(lh.phones)}`, lh.email && `Email: ${esc(lh.email)}`, lh.gstin && `GSTIN: ${esc(lh.gstin)}`].filter(Boolean).join(' &nbsp;·&nbsp; ')}</div>
  </div>
</div>
<div class="title">${esc(d.title)}</div>
<div class="badges">
  ${d.ratified ? `<span class="badge">RATIFIED AFTER PURCHASE · Bill dated ${esc(displayDate(d.ratified.billDate))}</span>` : ''}
  ${d.cancelled ? `<span class="badge cancel">CANCELLED · ${esc(d.cancelled.reason)}</span>` : ''}
  ${d.internalNote ? `<span class="badge internal">${esc(d.internalNote)}</span>` : ''}
</div>
<div class="grid">
  <div class="box">
    <div class="lbl">${esc(d.party.label)}</div>
    <div class="name">${esc(d.party.name)}</div>
    ${d.party.address ? `<div>${nl(d.party.address)}</div>` : ''}
    ${d.party.gstin ? `<div>GSTIN: ${esc(d.party.gstin)}</div>` : ''}
    ${d.party.phone ? `<div>Phone: ${esc(d.party.phone)}</div>` : ''}
  </div>
  <div class="box">
    <table class="refs">
      <tr><td>${d.kind === 'QUOTATION' ? 'Quotation no.' : d.kind === 'ESTIMATE' ? 'Estimate no.' : d.kind + ' no.'}</td><td><b>${esc(numberText)}</b></td></tr>
      <tr><td>Date</td><td>${esc(displayDate(d.docDate))}</td></tr>
      ${d.refs.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${nl(v)}</td></tr>`).join('')}
    </table>
  </div>
</div>
${
  d.billTo || d.deliverTo
    ? `<div class="grid">${d.billTo ? `<div class="box"><div class="lbl">Bill to</div>${d.billTo.name ? `<div class="name">${esc(d.billTo.name)}</div>` : ''}${d.billTo.address ? `<div>${nl(d.billTo.address)}</div>` : ''}${d.billTo.gstin ? `<div>GSTIN: ${esc(d.billTo.gstin)}</div>` : ''}${d.billTo.sendBillsTo ? `<div class="sendto">Send bills to: ${nl(d.billTo.sendBillsTo)}</div>` : ''}</div>` : '<div></div>'}${d.deliverTo ? `<div class="box"><div class="lbl">Deliver to (site)</div><div>${nl(d.deliverTo)}</div></div>` : '<div></div>'}</div>`
    : ''
}
${d.subject ? `<div class="refline"><b>Sub:</b> ${esc(d.subject)}</div>` : ''}
${d.referenceText || d.referenceDate ? `<div class="refline"><b>Ref:</b> ${esc(d.referenceText ?? '')}${d.referenceDate ? ` dated ${esc(displayDate(d.referenceDate))}` : ''}</div>` : ''}
${d.period ? `<div class="refline"><b>Period:</b> ${esc(d.period)}</div>` : ''}
<table class="items">
  <thead><tr>${cols.map((c) => `<th class="${c.cls ?? ''}">${c.head}</th>`).join('')}</tr></thead>
  <tbody>
    ${d.lines.map((l, i) => `<tr>${cols.map((c) => `<td class="${c.cls ?? ''}">${c.cell(l, i, d.totals.lineAmounts[i])}</td>`).join('')}</tr>`).join('')}
    ${sumRow('Total of items', money(d.totals.itemsTotal))}
    ${d.charges.map((c) => sumRow(esc(c.label) + (c.taxable ? '' : ' (no GST)'), money(c.amount))).join('')}
    ${taxRows}
    ${d.totals.roundOff ? sumRow('Round off', money(d.totals.roundOff)) : ''}
    ${sumRow(`Grand total${d.totals.overridden.includes('grandTotal') ? ' &#128274;' : ''}`, '&#8377; ' + money(d.totals.grandTotal), true)}
  </tbody>
</table>
${t.showAmountInWords ? `<div class="words">Amount in words: <b>${esc(d.amountInWords)}</b></div>` : ''}
${d.notes ? `<div class="terms"><b>Notes</b><div>${nl(d.notes)}</div></div>` : ''}
${d.terms.length ? `<div class="terms"><b>Terms and conditions</b><ol>${d.terms.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
<div class="sign"><div><div class="for">For ${esc(d.signatory.forName)}</div><div>${esc(d.signatory.name ?? '')}</div><div>${esc(d.signatory.designation ?? '')}</div><div><b>${esc(d.signatory.label)}</b></div></div></div>
${d.footer ? `<div class="foot">${nl(d.footer)}</div>` : ''}
</body></html>`;
}

export interface ComparisonRow {
  source: string;
  party: string;
  gstin?: string | null;
  number?: string | null;
  date?: string | null;
  amount: number;
  flags: string[];
}

/** Comparison statement of quotations actually received (never generated amounts). */
export function renderComparisonHtml(o: {
  letterhead: Letterhead;
  title: string;
  purchase: [string, string][];
  rows: ComparisonRow[];
  createdAt: Date;
  template: TemplateConfig;
}): string {
  const th = o.template.theme;
  const lowest = Math.min(...o.rows.map((r) => r.amount));
  const lh = o.letterhead;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts()}
@page { size: A4; margin: 14mm 12mm 18mm 12mm; }
body { font-family: 'Noto Sans','Noto Sans Tamil',sans-serif; font-size: 10pt; color: #1c2533; }
h1 { font-size: 16pt; color: ${th.primary}; margin: 0; } .trust { color: ${th.muted}; font-size: 9pt; }
.hd { border-bottom: 2.5px solid ${th.primary}; padding-bottom: 6px; margin-bottom: 10px; }
.title { text-align: center; font-weight: 700; font-size: 13pt; color: ${th.primary}; letter-spacing: 1px; margin: 8px 0; }
table { width: 100%; border-collapse: collapse; } th { background: ${th.primary}; color: #fff; text-align: left; padding: 5px; font-size: 9pt; }
td { border-bottom: 1px solid #dfe5ee; padding: 5px; vertical-align: top; } .r { text-align: right; white-space: nowrap; }
.low td { font-weight: 700; } .flag { color: #a05a00; font-size: 8.6pt; } .meta td { border: none; padding: 1px 4px; } .meta td:first-child { color: ${th.muted}; width: 30%; }
.note { margin-top: 10px; font-size: 8.6pt; color: ${th.muted}; }
</style></head><body>
<div class="hd"><h1>${esc(lh.orgName)}</h1>${lh.trustLine ? `<div class="trust">${esc(lh.trustLine)}</div>` : ''}</div>
<div class="title">${esc(o.title)}</div>
<table class="meta">${o.purchase.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}<tr><td>Prepared on</td><td>${esc(displayDate(o.createdAt))}</td></tr></table>
<br>
<table><thead><tr><th>#</th><th>Quotation from</th><th>Type</th><th>No. / date as printed</th><th class="r">Amount (₹)</th><th class="r">Above lowest (₹)</th></tr></thead><tbody>
${o.rows
  .map(
    (r, i) => `<tr class="${r.amount === lowest ? 'low' : ''}"><td>${i + 1}</td><td>${esc(r.party)}${r.gstin ? `<div class="flag" style="color:${th.muted}">GSTIN ${esc(r.gstin)}</div>` : ''}${r.flags.map((f) => `<div class="flag">⚠ ${esc(f)}</div>`).join('')}</td><td>${esc(r.source)}</td><td>${esc(r.number ?? '')}${r.date ? `<br>${esc(displayDate(r.date))}` : ''}</td><td class="r">${money(r.amount)}</td><td class="r">${r.amount === lowest ? 'Lowest' : money(r.amount - lowest)}</td></tr>`,
  )
  .join('')}
</tbody></table>
<div class="note">Amounts are taken from the quotations received and attached to this purchase file. Dates are as printed on each quotation.</div>
</body></html>`;
}

/**
 * Request for Quotation: issued by the client entity on its own letterhead to a store, with the items and
 * quantities read from the uploaded items list, and EMPTY rate and amount columns for the store to fill in.
 * It carries the real date it is made and never any price.
 */
export function renderRfqHtml(o: {
  letterhead: Letterhead;
  ref: string;
  createdAt: Date;
  to: { name: string; phone?: string | null; email?: string | null };
  siteName: string;
  deliverTo?: string | null;
  lines: { description: string; hsn?: string | null; unit?: string | null; qty?: number | null }[];
  template: TemplateConfig;
}): string {
  const th = o.template.theme;
  const lh = o.letterhead;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts()}
@page { size: A4; margin: 14mm 12mm 18mm 12mm; }
body { font-family: 'Noto Sans','Noto Sans Tamil',sans-serif; font-size: 10pt; color: #1c2533; }
.hd { display: flex; gap: 12px; align-items: center; border-bottom: 2.5px solid ${th.primary}; padding-bottom: 6px; margin-bottom: 10px; }
.hd img { max-height: 56px; } h1 { font-size: 16pt; color: ${th.primary}; margin: 0; } .sub { color: ${th.muted}; font-size: 9pt; }
.title { text-align: center; font-weight: 700; font-size: 13pt; color: ${th.primary}; letter-spacing: 1px; margin: 8px 0 10px; }
.two { display: flex; gap: 12px; } .two > div { flex: 1; border: 1px solid #dfe5ee; border-radius: 4px; padding: 6px 8px; }
.lbl { color: ${th.muted}; font-size: 8.6pt; }
table.items { width: 100%; border-collapse: collapse; margin-top: 10px; } .items th { background: ${th.primary}; color: #fff; text-align: left; padding: 5px; font-size: 9pt; }
.items td { border: 1px solid #dfe5ee; padding: 6px 5px; vertical-align: top; } .r { text-align: right; white-space: nowrap; } .blank { width: 16%; }
.note { margin-top: 12px; font-size: 9pt; } .sign { margin-top: 36px; text-align: right; }
</style></head><body>
<div class="hd">${lh.logoDataUrl ? `<img src="${lh.logoDataUrl}" alt="">` : ''}<div><h1>${esc(lh.orgName)}</h1>${lh.trustLine ? `<div class="sub">${esc(lh.trustLine)}</div>` : ''}${lh.address ? `<div class="sub">${nl(lh.address)}</div>` : ''}${lh.phones || lh.email ? `<div class="sub">${esc([lh.phones, lh.email].filter(Boolean).join(' · '))}</div>` : ''}${lh.gstin ? `<div class="sub">GSTIN ${esc(lh.gstin)}</div>` : ''}</div></div>
<div class="title">REQUEST FOR QUOTATION</div>
<div class="two">
<div><div class="lbl">To</div><b>${esc(o.to.name)}</b>${o.to.phone ? `<div>${esc(o.to.phone)}</div>` : ''}${o.to.email ? `<div>${esc(o.to.email)}</div>` : ''}</div>
<div><div class="lbl">Ref.</div>${esc(o.ref)}<div class="lbl" style="margin-top:4px">Date</div>${esc(displayDate(o.createdAt))}<div class="lbl" style="margin-top:4px">Site</div>${esc(o.siteName)}</div>
</div>
<p>Please send your quotation for the items below, on your own letterhead, with your rates, GST and the date you issue it.</p>
<table class="items"><thead><tr><th>#</th><th>Description</th><th>HSN</th><th>Unit</th><th class="r">Qty</th><th class="r blank">Rate (₹)</th><th class="r blank">Amount (₹)</th></tr></thead><tbody>
${o.lines.map((l, i) => `<tr><td>${i + 1}</td><td>${nl(l.description)}</td><td>${esc(l.hsn ?? '')}</td><td>${esc(l.unit ?? '')}</td><td class="r">${qty(l.qty)}</td><td></td><td></td></tr>`).join('')}
<tr><td colspan="5" class="r"><b>GST</b></td><td></td><td></td></tr><tr><td colspan="5" class="r"><b>Total</b></td><td></td><td></td></tr>
</tbody></table>
${o.deliverTo ? `<div class="note"><span class="lbl">Delivery to:</span> ${nl(o.deliverTo)}</div>` : ''}
<div class="sign">For ${esc(lh.orgName)}<br><br><br>Authorised signatory</div>
</body></html>`;
}
