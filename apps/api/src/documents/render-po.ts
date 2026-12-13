import { displayDate } from '@pow/core';
import { esc, fonts, money, nl, qty, RenderDoc } from './render';

/**
 * Purchase / work order in the client's own format (from their sample PO):
 * framed page; logo and organisation on the left, title box with PO no. and date on the right;
 * three rounded boxes (To, Bill to, Deliver to); the reference sentence; a fully ruled item table
 * (Sl.No, Item identifier, Item description / indent number, UOM, Qty, Unit price, Amount);
 * sub total, GST by rate, final total with the amount in words; indent reference; a terms box;
 * Prepared by / Order placed by / Approved by.
 * The Cancelled and Draft marks are kept.
 */
export function renderPoClassicHtml(d: RenderDoc & { indentNo?: string | null; indentDate?: string | null; location?: string | null }): string {
  const lh = d.letterhead;
  const th = d.template.theme;
  const isDraft = d.status === 'DRAFT' || d.status === 'PENDING_APPROVAL';
  const numberText = d.number ? `${d.number}${d.revision ? `-R${d.revision}` : ''}` : d.draftRef;
  const label = d.kind === 'WO' ? 'WO NO' : 'PO NO';
  const intra = d.totals.supplyType === 'INTRA';
  const box = (title: string, lines: (string | null | undefined)[]) =>
    `<div class="pbox"><div class="pl">${esc(title)}</div>${lines.filter(Boolean).join('<br>')}</div>`;
  const up = (s?: string | null) => (s ? nl(s.toUpperCase()) : null);

  const to = box('TO:-', [
    up(d.party.name),
    up(d.party.address),
    d.party.gstin ? `GSTIN: ${esc(d.party.gstin)}` : null,
    d.party.phone ? `PH: ${esc(d.party.phone)}` : null,
    `<span class="pd">${d.kind === 'WO' ? 'WO' : 'PO'} DATE : <b>${esc(displayDate(d.docDate))}</b></span>`,
  ]);
  // "AMRITA VIDYALAYAM - <SITE NAME>"; the indent number and date are not printed here.
  const siteName = (d.location ?? '').trim().replace(/^amrita\s+vidyalayam\s*[-–]?\s*/i, '');
  const indentRef = siteName ? `Indent No Reference : ${esc(`AMRITA VIDYALAYAM - ${siteName}`.toUpperCase())}` : '';
  const F = (k: string) => d.fields?.[k] !== false;
  const billTo = !F('billTo') ? '' : box('BILL TO:', [up(d.billTo?.name), up(d.billTo?.address), d.billTo?.gstin ? `GSTIN: ${esc(d.billTo.gstin)}` : null]);
  const deliver = F('deliverTo') ? box('DELIVER TO:', [up(d.deliverTo)]) : '';
  const nParties = 1 + (billTo ? 1 : 0) + (deliver ? 1 : 0);
  // item table: S.No, identifier, unit, qty and price can be switched off; description and amount always print
  const cols = [
    F('serial') && { th: '<th style="width:6%">SL.NO</th>', td: (_l: any, i: number) => `<td class="c">${i + 1}</td>` },
    F('itemCode') && { th: '<th style="width:10%">ITEM IDENTIFIER</th>', td: (l: any) => `<td>${esc(l.itemCode ?? '')}</td>` },
    { th: '<th>ITEM DESCRIPTION / INDENT NUMBER</th>', td: null },
    F('unit') && { th: '<th style="width:7%">UOM</th>', td: (l: any) => `<td class="c">${esc((l.unit ?? '').toUpperCase())}</td>` },
    F('qty') && { th: '<th style="width:9%">QTY / SQFT</th>', td: (l: any) => `<td class="r">${qty(l.qty)}</td>` },
    F('rate') && { th: '<th style="width:11%">UNIT PRICE (Rs.)</th>', td: (l: any) => `<td class="r">${money(l.rate)}</td>` },
  ].filter(Boolean) as { th: string; td: ((l: any, i: number) => string) | null }[];
  const nCols = cols.length + 1;

  // "With reference to your quotation dt : 03-04-2026, we are pleased to place our order as below."
  // The text and the date are only what the user entered; a date is never filled in automatically.
  const refText = (d.referenceText ?? '').trim();
  const refDate = d.referenceDate ? displayDate(d.referenceDate) : '';
  const sentence =
    refText || refDate
      ? `${esc(refText || 'With reference to your quotation')}${refDate ? ` dt : ${esc(refDate)}` : ''}, we are pleased to place our ${d.kind === 'WO' ? 'work order' : 'order'} as below.`
      : `We are pleased to place our ${d.kind === 'WO' ? 'work order' : 'order'} as below.`;

  const rows = d.lines
    .map((l, i) => {
      const sub = [l.indentNo ? `Indent: ${esc(l.indentNo)}` : '', l.period ? esc(l.period) : '', l.billRef ? `Bill ${esc(l.billRef)}` : '', l.remarks ? esc(l.remarks) : ''].filter(Boolean).join(' · ');
      const desc = `<td>${nl(l.description.toUpperCase())}${sub ? `<div class="sub">${sub}</div>` : ''}</td>`;
      return `<tr>${cols.map((c) => (c.td ? c.td(l, i) : desc)).join('')}<td class="r">${(l as any).amountOverride ? '&#128274; ' : ''}${money(d.totals.lineAmounts[i])}</td></tr>`;
    })
    .join('');

  const sumRow = (k: string, v: string) => `<tr class="sum">${nCols > 2 ? `<td colspan="${nCols - 2}" class="blank"></td>` : ''}<td class="r k">${k}</td><td class="r v">${v}</td></tr>`;
  const charges = d.charges.map((c) => sumRow(esc(c.label.toUpperCase()) + (c.taxable ? '' : ' (NO GST)'), money(c.amount))).join('');
  const gst = d.totals.taxRows
    .filter((r) => r.cgst || r.sgst || r.igst)
    .map((r) => sumRow(intra ? `GST ${qty(r.rate)}%` : `IGST ${qty(r.rate)}%`, money(intra ? r.cgst + r.sgst : r.igst)))
    .join('');

  const terms = d.terms.length
    ? `<div class="terms"><div class="tl">Terms and Conditions :</div><div class="tg">${d.terms
        .map((t) => {
          const m = /^([^:]{2,40}):(.*)$/.exec(t);
          return m ? `<div><span class="tk">${esc(m[1].trim().toUpperCase())}</span> : ${esc(m[2].trim())}</div>` : `<div class="tw">${esc(t)}</div>`;
        })
        .join('')}</div></div>`
    : '';

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.title)} ${esc(numberText)}</title><style>
${fonts()}
@page { size: ${d.template.paper}; margin: 10mm 9mm 14mm 9mm; }
* { box-sizing: border-box; }
body { font-family: 'Noto Sans', 'Noto Sans Tamil', sans-serif; color: #111; font-size: 9.4pt; margin: 0; }
.frame { border: 1px solid #555; padding: 10px 12px 14px; min-height: 270mm; }
.hd { display: flex; gap: 12px; align-items: flex-start; }
.hd img { width: 84px; height: auto; }
.org { flex: 1; line-height: 1.35; }
.org .n { font-weight: 700; font-size: 12.5pt; }
.org .t { font-size: 9.2pt; }
.tbox { width: 205px; border: 1.2px solid #222; border-radius: 6px; text-align: center; padding: 4px 6px 6px; }
.tbox .tt { font-weight: 700; font-size: 14pt; letter-spacing: .5px; }
.tbox .nb { border: 1px solid #222; border-radius: 5px; padding: 5px 7px; text-align: left; margin-top: 4px; font-size: 9.6pt; line-height: 1.6; }
.marks { text-align: center; margin: 6px 0 0; }
.mark { display: inline-block; border: 1.5px solid #a05a00; color: #a05a00; padding: 1px 9px; border-radius: 3px; font-weight: 700; font-size: 8.6pt; margin: 0 3px; }
.mark.x { border-color: #b42318; color: #b42318; }
.parties { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-top: 10px; }
.pbox { border: 1.2px solid #222; border-radius: 10px; padding: 6px 9px; font-size: 9pt; line-height: 1.4; min-height: 82px; }
.pbox .pl { font-weight: 600; }
.ref { margin: 8px 0 6px; font-size: 10pt; }
table.it { width: 100%; border-collapse: collapse; }
table.it th, table.it td { border: 1px solid #333; padding: 2px 4px; vertical-align: top; font-size: 8.8pt; }
table.it th { font-weight: 600; text-align: center; font-size: 8.4pt; }
table.it .c { text-align: center; } table.it .r { text-align: right; white-space: nowrap; }
table.it .sub { font-size: 7.6pt; color: #555; }
table.it tr.sum td.blank { border: none; border-left: 1px solid #333; }
table.it tr.sum td.k { font-weight: 600; }
table.it tr.fin td { font-weight: 700; font-size: 9.4pt; }
thead { display: table-header-group; } tr { page-break-inside: avoid; }
.indent { margin: 14px 0 8px; font-size: 9.6pt; }
.pd { display: inline-block; margin-top: 4px; }
.terms { border: 1.2px solid #222; border-radius: 10px; padding: 6px 12px 8px; font-size: 8.6pt; page-break-inside: avoid; }
.terms .tl { margin-bottom: 4px; }
.terms .tg { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 5px 14px; }
.terms .tw { grid-column: 1 / -1; }
.signs { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; margin-top: 16px; page-break-inside: avoid; }
.signs div { border: 1.2px dashed #444; border-radius: 10px; height: 72px; padding: 6px 10px; font-size: 9.4pt; }
.foot { margin-top: 10px; font-size: 8pt; color: #555; text-align: center; }
.wm { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 80pt; color: rgba(20,48,90,.06); transform: rotate(-28deg); font-weight: 700; z-index: -1; }
</style></head><body>
${isDraft ? `<div class="wm">DRAFT</div>` : ''}${d.cancelled ? `<div class="wm" style="color:rgba(180,35,24,.08)">CANCELLED</div>` : ''}
<div class="frame">
<div class="hd">
  ${lh.logoDataUrl ? `<img src="${lh.logoDataUrl}" alt="">` : ''}
  <div class="org">
    <div class="n">${esc(lh.orgName.toUpperCase())}</div>
    ${lh.trustLine ? `<div class="t">${esc(lh.trustLine.toUpperCase())}</div>` : ''}
    ${lh.address ? `<div class="t">${nl(lh.address.toUpperCase())}</div>` : ''}
    ${lh.phones ? `<div class="t">MOB:${esc(lh.phones)}</div>` : ''}
    ${lh.email ? `<div class="t">EMAIL:${esc(lh.email)}</div>` : ''}
    ${lh.gstin ? `<div class="t">GSTIN: ${esc(lh.gstin)}</div>` : ''}
  </div>
  <div class="tbox">
    <div class="tt">${esc(d.title.toUpperCase())}</div>
    <div class="nb">${label}: <b>${esc(numberText)}</b><br>DATE : <b>${esc(displayDate(d.docDate))}</b>${d.indentDate ? `<br>INDENT DATE : <b>${esc(displayDate(d.indentDate))}</b>` : ''}${d.location ? `<br>LOCATION : <b>${esc(d.location.toUpperCase())}</b>` : ''}</div>
  </div>
</div>
${
  d.cancelled
    ? `<div class="marks">${d.cancelled ? `<span class="mark x">CANCELLED · ${esc(d.cancelled.reason)}</span>` : ''}</div>`
    : ''
}
<div class="parties" style="grid-template-columns:repeat(${nParties},1fr)">${to}${billTo}${deliver}</div>
${d.subject ? `<div class="ref"><b>Sub:</b> ${esc(d.subject)}</div>` : ''}
<div class="ref">${sentence}</div>
${d.period ? `<div class="ref"><b>Period:</b> ${esc(d.period)}</div>` : ''}
<table class="it">
  <thead><tr>${cols.map((c) => c.th).join('')}<th style="width:13%">AMOUNT (Rs.)</th></tr></thead>
  <tbody>
    ${rows}
    ${F('totals') ? sumRow('SUB TOTAL', money(d.totals.itemsTotal)) : ''}
    ${charges}
    ${F('gst') ? gst : ''}
    ${F('totals') && d.totals.roundOff ? sumRow('ROUND OFF', money(d.totals.roundOff)) : ''}
    ${F('totals') ? `<tr class="fin"><td colspan="${nCols - 1}">FINAL TOTAL Rs.${F('amountInWords') ? ` ${esc((d.amountInWords || '').toUpperCase())}` : ''}</td><td class="r">${money(d.totals.grandTotal)}${d.totals.overridden.includes('grandTotal') ? ' &#128274;' : ''}</td></tr>` : ''}
  </tbody>
</table>
${F('indent') ? `<div class="indent">${indentRef}</div>` : ''}
${d.notes ? `<div class="ref"><b>Notes:</b> ${nl(d.notes)}</div>` : ''}
${F('terms') ? terms : ''}
${F('signatures') ? '<div class="signs"><div>Prepared by</div><div>Order Placed by</div><div>Approved by</div></div>' : ''}
${d.footer ? `<div class="foot">${nl(d.footer)}</div>` : ''}
</div>
</body></html>`;
}
