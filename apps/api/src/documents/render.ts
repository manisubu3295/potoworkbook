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
  /** Settings › PDF fields for this kind of document (columns and parts to print) */
  fields?: Record<string, boolean>;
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
  includeGst?: boolean;
  draftLayout?: number;
  draftColor?: string;
  lines: (DocLine & { amountOverride?: Override })[];
  charges: { label: string; amount: number; taxable: boolean }[];
  totals: ComputedTotals;
  amountInWords: string;
  terms: string[];
  notes?: string | null;
  period?: string | null;
  signatory: { label: string; name?: string | null; designation?: string | null; forName: string };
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
  const on = (k: string) => (d.fields && k in d.fields ? d.fields[k] : (t.columns as any)[k] ?? true);
  const estimateColumns = ['serial', 'description', 'hsn', 'unit', 'qty', 'rate', 'amount'];
  const cols = COLS.filter((c) => d.kind === 'ESTIMATE'
    ? estimateColumns.includes(c.key) || (d.includeGst === true && c.key === 'gstRate')
    : c.key === 'description' || c.key === 'amount' || on(c.key));
  const amountCol = cols.findIndex((c) => c.key === 'amount');
  const spanBeforeAmount = amountCol >= 0 ? amountCol : cols.length - 1;
  const intra = d.totals.supplyType === 'INTRA';
  const isDraft = d.kind !== 'QUOTATION' && d.kind !== 'ESTIMATE' && (d.status === 'DRAFT' || d.status === 'PENDING_APPROVAL');
  const numberText = d.number ? `${d.number}${d.revision ? `-R${d.revision}` : ''}` : d.draftRef;

  const sumRow = (label: string, value: string, strong = false) =>
    `<tr class="${strong ? 'grand' : 'sum'}"><td colspan="${spanBeforeAmount}" class="r">${label}</td><td class="r">${value}</td>${amountCol < cols.length - 1 ? `<td colspan="${cols.length - 1 - amountCol}"></td>` : ''}</tr>`;

  const taxRows = d.kind === 'ESTIMATE' && !d.includeGst ? '' : d.totals.taxRows
    .filter((r) => r.taxable !== 0 || r.cgst || r.sgst || r.igst)
    .map((r) =>
      intra
        ? sumRow(`CGST @ ${r.rate / 2}% on ${money(r.taxable)}`, money(r.cgst)) + sumRow(`SGST @ ${r.rate / 2}% on ${money(r.taxable)}`, money(r.sgst))
        : sumRow(`IGST @ ${r.rate}% on ${money(r.taxable)}`, money(r.igst)),
    )
    .join('');

  const lh = d.letterhead;
  const draftLayouts = [
    // 0: Teal · Georgia serif · classic centered double-rule header
    `body{font-family:Georgia,'Times New Roman','Noto Sans','Noto Sans Tamil',serif}
.hd{text-align:center;border-bottom:3px double #0f5257;padding-bottom:10px}
.org h1,.title,.words b{color:#0f5257}
.title{letter-spacing:2px;margin:12px 0 9px}
.box{border-color:#a9cbcd;border-radius:6px}
.box .lbl{color:#0f5257}
.items th{background:#0f5257}
tr.grand td{border-top-color:#0f5257;border-bottom-color:#0f5257;background:#edf6f6}`,

    // 1: Forest Green · Trebuchet MS sans · left-aligned top-bar header, swapped party/ref boxes, left signatory
    `body{font-family:'Trebuchet MS','Noto Sans','Noto Sans Tamil',sans-serif;font-size:9.8pt}
.hd{border-top:5px solid #1b5e3a;border-bottom:1px solid #b8d6c4;padding:10px 0 8px}
.org h1,.title,.words b{color:#1b5e3a}
.title{text-align:left;font-size:13.5pt;letter-spacing:1px}
.grid{grid-template-columns:1fr 1.25fr}
.grid>.box:first-child{order:2}
.box{border-radius:0;border-color:#b8d6c4}
.box .lbl{color:#1b5e3a}
.items th{background:#1b5e3a}
tr.grand td{border-top-color:#1b5e3a;border-bottom-color:#1b5e3a}
.sign{justify-content:flex-start}`,

    // 2: Burgundy · Book Antiqua / Palatino serif · tinted header banner, full-grid table, centered signatory
    `body{font-family:'Book Antiqua',Palatino,Georgia,'Noto Sans','Noto Sans Tamil',serif}
.hd{background:#faf0f2;border-bottom:2px solid #7a263a;padding:10px 12px}
.org h1,.title,.words b{color:#7a263a}
.title{border-top:1.5px solid #7a263a;border-bottom:1.5px solid #7a263a;padding:5px 0}
.box{border-color:#d9bec5;border-radius:2px}
.box .lbl{color:#7a263a}
table.items td,table.items th{border:1px solid #d9bec5}
.items th{background:#7a263a}
tr.sum td,tr.grand td{border-left:1px solid #d9bec5;border-right:1px solid #d9bec5}
tr.grand td{border-top:2px solid #7a263a;border-bottom:2px solid #7a263a;background:#faf0f2}
.sign{justify-content:center}`,

    // 3: Charcoal Slate · Tahoma sans · right-aligned header & title, minimal borderless boxes, light table header, striped rows
    `body{font-family:Tahoma,'Noto Sans','Noto Sans Tamil',sans-serif;font-size:9.6pt}
.hd{text-align:right;border-bottom:2px solid #2f3640;padding-bottom:8px}
.org h1,.title,.words b{color:#2f3640}
.title{text-align:right;font-size:12.5pt}
.box{border:0;border-bottom:1.5px solid #b4bcc4;border-radius:0;padding:6px 4px}
.box .lbl{color:#2f3640}
.items th{background:#edf0f3;color:#1e242b;border-top:2px solid #2f3640;border-bottom:2px solid #2f3640}
table.items tbody tr:nth-child(even):not(.sum):not(.grand){background:#f7f8fa}
tr.grand td{border-top-color:#2f3640;border-bottom-color:#2f3640}`,

    // 4: Burnt Copper · Cambria serif · left vertical accent bar, shaded title band, left-accent boxes
    `body{font-family:Cambria,Georgia,'Noto Sans','Noto Sans Tamil',serif}
.hd{border-bottom:0;border-left:6px solid #8c4318;padding:4px 0 4px 12px}
.org h1,.words b{color:#8c4318}
.title{text-align:left;background:#fbf3ee;color:#8c4318;padding:6px 10px;border-left:4px solid #8c4318}
.box{border:0;border-left:3px solid #c99c80;background:#fdfaf8;border-radius:0}
.box .lbl{color:#8c4318}
.items th{background:#8c4318}
tr.grand td{border-top-color:#8c4318;border-bottom-color:#8c4318;background:#fbf3ee}`,

    // 5: Royal Indigo · Verdana sans · equal columns, dashed header rule, outlined title, full-grid table, left signatory
    `body{font-family:Verdana,'Noto Sans','Noto Sans Tamil',sans-serif;font-size:9.3pt}
.hd{text-align:center;border-bottom:2px dashed #2b3a8a;padding-bottom:9px}
.org h1,.title,.words b{color:#2b3a8a}
.title{border:1.5px solid #2b3a8a;border-radius:4px;padding:4px 10px;background:#f0f2fa}
.grid{grid-template-columns:1fr 1fr}
.box{border-color:#b8c0e6;border-radius:8px}
.box .lbl{color:#2b3a8a}
table.items td,table.items th{border:1px solid #d1d7f0}
.items th{background:#2b3a8a}
tr.grand td{border-top:2px solid #2b3a8a;border-bottom:2px solid #2b3a8a;background:#f0f2fa}
.sign{justify-content:flex-start}`,

    // 6: Olive Bronze · Times New Roman serif · framed top/bottom header, underlined title, swapped boxes, centered signatory
    `body{font-family:'Times New Roman',Georgia,'Noto Sans','Noto Sans Tamil',serif;font-size:10.2pt}
.hd{border-top:2px solid #555b26;border-bottom:2px solid #555b26;padding:8px 0}
.org h1,.title,.words b{color:#555b26}
.title{text-decoration:underline;text-underline-offset:4px}
.grid>.box:first-child{order:2}
.box{border-color:#c6c9a5;background:#fafbf6;border-radius:0}
.box .lbl{color:#555b26}
.items th{background:#555b26}
tr.grand td{border-top-color:#555b26;border-bottom-color:#555b26}
.sign{justify-content:center}`,

    // 7: Steel Blue · Calibri / Segoe UI sans · heavy bottom border, right title, tinted box headers, striped rows
    `body{font-family:Calibri,'Segoe UI','Noto Sans','Noto Sans Tamil',sans-serif}
.hd{border-bottom:3.5px solid #28527a;padding-bottom:8px}
.org h1,.title,.words b{color:#28527a}
.title{text-align:right;border-bottom:1px solid #b9cee0;padding-bottom:4px}
.box{border-color:#b9cee0;border-radius:5px}
.box .lbl{color:#28527a;border-bottom:1px solid #dce7f2;padding-bottom:2px;margin-bottom:4px}
.items th{background:#28527a}
table.items tbody tr:nth-child(even):not(.sum):not(.grand){background:#f3f7fb}
tr.grand td{border-top-color:#28527a;border-bottom-color:#28527a;background:#eff5fa}`,

    // 8: Deep Plum · Noto Sans · boxed header, full-width solid title bar, swapped columns, full-grid table
    `body{font-family:'Noto Sans','Noto Sans Tamil',sans-serif}
.hd{text-align:center;border:1.5px solid #5c2d66;border-radius:4px;padding:10px 12px;background:#faf6fb}
.org h1,.words b{color:#5c2d66}
.title{background:#5c2d66;color:#fff;padding:5px 10px;letter-spacing:2px;margin:10px 0}
.grid>.box:first-child{order:2}
.box{border-color:#cfb8d4;border-radius:4px}
.box .lbl{color:#5c2d66}
table.items td,table.items th{border:1px solid #dfd0e3}
.items th{background:#5c2d66}
tr.grand td{border-top:2px solid #5c2d66;border-bottom:2px solid #5c2d66;background:#f7f0f8}`,

    // 9: Espresso Brown · Arial sans · double-ruled header, left-bordered title, light-tinted table header
    `body{font-family:Arial,'Noto Sans','Noto Sans Tamil',sans-serif;font-size:9.7pt}
.hd{border-top:3px solid #4e3629;border-bottom:1px solid #4e3629;padding:9px 0 7px}
.org h1,.title,.words b{color:#4e3629}
.title{text-align:left;border-left:5px solid #4e3629;padding-left:8px}
.box{border-color:#c9b8ae;border-radius:0}
.box .lbl{color:#4e3629}
.items th{background:#f7f3f0;color:#4e3629;border-top:2px solid #4e3629;border-bottom:2px solid #4e3629}
tr.grand td{border-top:2px solid #4e3629;border-bottom:2px solid #4e3629;background:#f7f3f0}`,
  ];
  // The first four compositions adapt the distinct structures in fixtures/q1.png through
  // fixtures/q4.png: boxed classic, orange modern, dense ledger, and minimalist. The fifth
  // composition remains an additional layout. Each combines with ten visual families below.
  const compositionVariants = [
    `.hd{align-items:flex-start;gap:22px;padding:12px 0 10px;border-bottom:3px double #7b7b7b}
.hd img{order:2;height:48px}
.org{order:1}
.title{text-align:left;margin:16px 0 10px;font-size:16pt;letter-spacing:2px}
.grid{grid-template-columns:1fr 1.2fr;gap:0;margin:12px 0;border:1px solid #9aa4b2}
.grid>.box{border:0;border-radius:0;padding:10px 12px}
.grid>.box+ .box{border-left:1px solid #9aa4b2}
.refs td{padding:3px 4px}
table.items{margin-top:12px}
table.items th{border-bottom:3px solid #fff;padding:8px 6px}
table.items td{padding:7px 6px}
tr.grand td{text-align:right}
.sign{justify-content:flex-start}`,
    `.hd{display:block;text-align:center;border:0;padding:0 0 12px}
.hd img{display:block;height:52px;margin:0 auto 8px}
.org{width:100%;text-align:center}
.org h1{font-size:22pt;letter-spacing:1px}
.title{display:block;text-align:center;margin:14px -12mm 16px;padding:11px 24px;background:#f58200;color:#fff!important;border:0;font-size:15pt;letter-spacing:4px}
.badges{text-align:center;margin:0 0 14px}
.grid{grid-template-columns:1fr 1fr;gap:10px;margin:0 0 14px;border:0}
.grid>.box{border:0;border-radius:4px;padding:9px;background:#fff3e6}
.grid>.box+ .box{border:0}
.refs{display:grid;grid-template-columns:1fr 1fr}
.refs tr{display:flex;justify-content:space-between;padding:2px 8px;border-bottom:1px dotted #bbc2cc}
table.items{border-collapse:separate;border-spacing:0 3px}
table.items th{padding:8px}
table.items td{border:0;padding:8px 6px}
table.items tbody tr:not(.sum):not(.grand) td:first-child{border-left:4px solid #9aa4b2}
tr.sum td{padding-top:4px}
.sign{justify-content:center}`,
    `.hd{flex-direction:row-reverse;align-items:flex-start;border:0;border-top:7px solid #9aa4b2;padding:10px 0 0}
.hd img{height:64px}
.org{text-align:right}
.org h1{font-size:14pt;text-transform:uppercase;letter-spacing:2px}
.title{text-align:right;margin:14px 0 5px;font-size:24pt;letter-spacing:0}
.badges{text-align:right;margin:0 0 10px}
.grid{grid-template-columns:1.5fr .8fr;gap:20px;margin:10px 0}
.grid>.box{border:0;border-top:2px solid #9aa4b2;border-radius:0;padding:8px 0}
.grid>.box:first-child{order:2;text-align:right}
.grid>.box:last-child{order:1}
.refs td{padding:3px 0;border-bottom:1px solid #e1e4e9}
table.items{border-collapse:collapse;border:1px solid #9aa4b2;border-top:3px solid #9aa4b2}
table.items th{text-align:center;padding:6px 4px;border:1px solid #9aa4b2}
table.items td{border:1px solid #c9cdd3;padding:5px 4px}
tr.sum td{border:0}
tr.grand td{text-align:right;border-top:4px double #9aa4b2}
.sign{justify-content:flex-end;margin-top:38px}`,
    `.hd{border:0;border-left:7px solid #9aa4b2;padding:4px 0 4px 12px}
.hd img{height:46px}
.title{text-align:left;background:#eef0f3;padding:9px 12px;margin:12px 0;font-size:14pt;letter-spacing:.5px}
.grid{grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}
.grid>.box{border:0;border-bottom:2px solid #9aa4b2;border-radius:0;background:#f7f8fa;padding:10px}
.grid>.box:first-child{grid-column:1/-1}
.refs tr{display:inline-block;width:49%;padding:3px 0}
.refs td{display:block;width:auto!important}
table.items{border:1px solid #9aa4b2;border-collapse:separate;border-spacing:0}
table.items th{padding:8px 6px}
table.items td{border-right:1px solid #d6d9df;padding:6px}
table.items td:last-child{border-right:0}
tr.sum td{border-top:1px solid #d6d9df}
tr.grand td{border:0;text-align:right;background:#eef0f3}
.words{padding:7px 10px;border-left:3px solid #9aa4b2}
.sign{justify-content:flex-start}`,
    `.hd{display:block;text-align:center;border-bottom:1px solid #9aa4b2;padding:8px 10px}
.hd img{display:block;height:42px;margin:0 auto 6px}
.org{width:100%}
.title{float:right;margin:10px 0;padding:5px 0 5px 12px;border-left:3px solid #9aa4b2;font-size:11pt}
.badges{clear:both;text-align:left;margin:12px 0}
.grid{clear:both;display:block;margin:10px 0}
.grid>.box{display:inline-block;vertical-align:top;width:49%;border:1px solid #9aa4b2;border-radius:0;padding:8px;margin:0 .5% 6px 0}
.grid>.box:first-child{background:#f7f8fa}
.refs td{padding:2px 3px}
table.items{margin-top:12px;border-collapse:collapse}
table.items th{border:1px solid #9aa4b2;padding:6px}
table.items td{border:1px solid #d6d9df;padding:5px}
table.items tbody tr:nth-child(odd):not(.sum):not(.grand){background:#f7f8fa}
tr.sum td{border-left:0;border-right:0}
tr.grand td{text-align:right;border-top:3px double #9aa4b2}
.terms{padding-top:8px;border-top:1px solid #9aa4b2}
.sign{justify-content:center}`,
  ];
  const layoutPalettes = [
    { accent: '#666666', tint: '#f1f1f1', line: '#b8b8b8' },
    { accent: '#f58200', tint: '#fff3e6', line: '#f5c58e' },
    { accent: '#243f73', tint: '#eff3fa', line: '#b8c7df' },
    { accent: '#222222', tint: '#ffffff', line: '#c8c8c8' },
    { accent: '#37623b', tint: '#f0f6ef', line: '#bfd0bc' },
  ];
  const quotationLayouts = draftLayouts.flatMap((structure, structureIndex) => compositionVariants.map((composition, compositionIndex) => {
    const palette = compositionIndex === 1
      ? layoutPalettes[1]
      : compositionIndex === 3
        ? layoutPalettes[3]
        : layoutPalettes[(structureIndex + compositionIndex) % layoutPalettes.length];
    return `${structure}
${composition}
.hd{border-color:${palette.accent}!important;background-color:${palette.tint}!important}
.org h1,.title,.words b,.box .lbl{color:${palette.accent}!important}
.title{border-color:${palette.accent}!important;background-color:${compositionIndex === 1 ? '#f58200' : palette.tint}!important;color:${compositionIndex === 1 ? '#fff' : palette.accent}!important}
.box{border-color:${palette.line}!important}
.items th{border-color:${palette.accent}!important;background-color:${palette.accent}!important;color:#fff!important}
.items td,.items th{border-color:${palette.line}!important}
tr.grand td{border-color:${palette.accent}!important;background-color:${palette.tint}!important}`;
  }));
  // A saved style stays consistent across preview, PDF and purchase-file renders.
  // Legacy estimates without a saved choice use a stable number-based fallback.
  const fallbackLayout = [...numberText].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 0) % quotationLayouts.length;
  const layout = d.kind === 'ESTIMATE'
    ? Number.isInteger(d.draftLayout) && d.draftLayout! >= 0 && d.draftLayout! < quotationLayouts.length ? d.draftLayout! : fallbackLayout
    : 0;
  const draftAccent = /^#[0-9a-f]{6}$/i.test(d.draftColor ?? '') ? d.draftColor! : null;
  const draftTint = draftAccent ? `#${[1, 3, 5].map((at) => Math.round(parseInt(draftAccent.slice(at, at + 2), 16) * 0.12 + 255 * 0.88).toString(16).padStart(2, '0')).join('')}` : null;
  const quotationColor = d.kind === 'ESTIMATE' && draftAccent && draftTint ? `
.hd{border-color:${draftAccent}!important}
.org h1,.words b,.box .lbl{color:${draftAccent}!important}
.title{border-color:${draftAccent}!important;background-color:${layout % 5 === 1 ? draftAccent : draftTint}!important;color:${layout % 5 === 1 ? '#fff' : draftAccent}!important}
.items th{border-color:${draftAccent}!important;background-color:${draftAccent}!important}
tr.grand td{border-color:${draftAccent}!important;background-color:${draftTint}!important}` : '';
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
${d.kind === 'ESTIMATE' ? quotationLayouts[layout] : ''}
${quotationColor}
</style></head><body${d.kind === 'ESTIMATE' ? ` data-draft-layout="${layout}"` : ''}>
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
      <tr><td>${d.kind === 'QUOTATION' || d.kind === 'ESTIMATE' ? 'Quotation no.' : d.kind + ' no.'}</td><td><b>${esc(numberText)}</b></td></tr>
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
    ${d.charges.map((c) => sumRow(esc(c.label) + (c.taxable || (d.kind === 'ESTIMATE' && !d.includeGst) ? '' : ' (no GST)'), money(c.amount))).join('')}
    ${taxRows}
    ${d.totals.roundOff ? sumRow('Round off', money(d.totals.roundOff)) : ''}
    ${sumRow(`Grand total${d.totals.overridden.includes('grandTotal') ? ' &#128274;' : ''}`, '&#8377; ' + money(d.totals.grandTotal), true)}
  </tbody>
</table>
${(d.fields && 'amountInWords' in d.fields ? d.fields.amountInWords : t.showAmountInWords) ? `<div class="words">Amount in words: <b>${esc(d.amountInWords)}</b></div>` : ''}
${d.notes ? `<div class="terms"><b>Notes</b><div>${nl(d.notes)}</div></div>` : ''}
${d.terms.length && d.fields?.terms !== false ? `<div class="terms"><b>Terms and conditions</b><ol>${d.terms.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></div>` : ''}
${d.fields?.signature === false ? '' : `<div class="sign"><div><div class="for">For ${esc(d.signatory.forName)}</div><div>${esc(d.signatory.name ?? '')}</div><div>${esc(d.signatory.designation ?? '')}</div><div><b>${esc(d.signatory.label)}</b></div></div></div>`}
${d.footer ? `<div class="foot">${nl(d.footer)}</div>` : ''}
</body></html>`;
}

export interface ComparisonRow {
  source: string;
  party: string;
  gstin?: string | null;
  number?: string | null;
  date?: string | null;
  amount: number | null;
  flags: string[];
  statusLabel?: string;
  /** the quotation's own lines, to show its rate against each item */
  lines?: { description?: string | null; rate?: number | null }[];
}

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Each quotation's rate for each item: same description first (in order), else the same position. */
function itemRates(items: { description: string }[], row: ComparisonRow): (number | null)[] {
  const lines = (row.lines ?? []).filter((l) => String(l.description ?? '').trim());
  const used = new Set<number>();
  return items.map((it, i) => {
    let j = lines.findIndex((l, k) => !used.has(k) && norm(l.description) === norm(it.description));
    if (j < 0 && lines.length === items.length && !used.has(i)) j = i;
    if (j < 0) return null;
    used.add(j);
    const r = lines[j].rate;
    return r == null || !Number.isFinite(Number(r)) ? null : Number(r);
  });
}

/**
 * Rate comparison statement in the client's paper layout: items and quantities, one column per quotation
 * received with its total, the lowest recommended, and Prepared / Verified / Approved boxes.
 * Amounts are those printed on the quotations; nothing is generated.
 */
export function renderComparisonHtml(o: {
  letterhead: Letterhead;
  heading: string;
  indentNo?: string | null;
  indentDate?: string | null;
  department?: string | null;
  items: { description: string; qty?: number | null; unit?: string | null }[];
  rows: ComparisonRow[];
  order: { number: string; date: string; type: string } | null;
  preparedOn: Date;
  template: TemplateConfig;
}): string {
  const th = o.template.theme;
  const lowest = o.rows.filter((row) => row.amount != null).reduce<ComparisonRow | null>((min, row) => !min || row.amount! < min.amount! ? row : min, null);
  const qty = (i: { qty?: number | null; unit?: string | null }) => (i.qty == null ? '' : `${Number(i.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })}${i.unit ? ' ' + i.unit : ''}`);
  const groups: ComparisonRow[][] = [];
  for (let index = 0; index < o.rows.length; index += 4) groups.push(o.rows.slice(index, index + 4));
  const tables = groups.map((group) => {
    const n = group.length;
    const blanks = group.map(() => '<td></td>').join('');
    const rates = group.map((row) => itemRates(o.items, row));
    const rateCells = (i: number) => {
      const vals = rates.map((r) => r[i]);
      const known = vals.filter((v): v is number => v != null);
      const low = known.length > 1 ? Math.min(...known) : null;
      return vals.map((v) => `<td class="r${v != null && v === low ? ' low' : ''}">${v == null ? '' : money(v)}</td>`).join('');
    };
    const rowsHtml = o.items.length
      ? o.items.map((it, i) => `<tr><td class="c">${i + 1}</td><td>${esc(it.description)}</td><td class="c">${esc(qty(it))}</td>${rateCells(i)}</tr>`).join('')
      : `<tr><td class="c">1</td><td>As per list attached</td><td></td>${blanks}</tr>`;
    return `<table class="comparison"><thead>
<tr><td class="h1" colspan="${3 + n}" style="color:${th.primary}">${esc(o.heading.toUpperCase())}</td></tr>
<tr><td class="h2" colspan="${3 + n}">Rate Comparison Statement</td></tr>
<tr><td colspan="3">Indent No: ${esc(o.indentNo ?? '')}</td><td colspan="${n}" class="c">Date: ${esc(displayDate(o.preparedOn))}</td></tr>
<tr><td colspan="3">Indent Date: ${o.indentDate ? esc(displayDate(o.indentDate)) : ''}<br>Department: ${esc(o.department ?? '')}</td><td colspan="${n}" class="c">Quotations (rate per unit, &#8377;)</td></tr>
<tr><th style="width:7%">SL.NO</th><th>Item Description</th><th style="width:10%">Qty</th>${group.map((row) => `<th style="width:${Math.round(42 / n)}%" class="party">${esc(row.party)}${row.statusLabel ? `<br><span class="flag">${esc(row.statusLabel)}</span>` : ''}${row.number ? `<br><span class="flag">${esc(row.number)}</span>` : ''}${row.date ? `<br><span class="flag">${esc(displayDate(row.date))}</span>` : ''}</th>`).join('')}</tr>
</thead><tbody>
${rowsHtml}
<tr class="tot"><td></td><td>${o.items.length ? 'Total (as quoted)' : ''}</td><td></td>${group.map((row) => `<td class="r${row === lowest ? ' low' : ''}">${row.amount == null ? '&mdash;' : money(row.amount)}</td>`).join('')}</tr>
</tbody></table>`;
  }).join('');
  const flags = o.rows.flatMap((r) => r.flags.map((f) => `${r.party}: ${f}`));
  const kind = o.order?.type === 'WO' ? 'Work' : 'Purchase';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts()}
@page { size: A4; margin: 12mm 10mm 16mm 10mm; }
body { font-family: 'Noto Sans','Noto Sans Tamil',sans-serif; font-size: 9.6pt; color: #111; }
table { width: 100%; border-collapse: collapse; }
table.comparison { table-layout: fixed; margin-bottom: 12px; }
table.comparison thead { display: table-header-group; }
table.comparison tr { page-break-inside: avoid; }
table.comparison .r { white-space: normal; overflow-wrap: anywhere; }
td, th { border: 1px solid #333; padding: 3px 5px; vertical-align: middle; }
.h1 { text-align: center; font-weight: 700; font-size: 14pt; }
.h2 { text-align: center; font-size: 12.5pt; }
.c { text-align: center; } .r { text-align: right; white-space: nowrap; }
th { font-weight: 700; text-align: center; background: #fff; }
.party { font-weight: 700; font-size: 9pt; text-transform: uppercase; overflow-wrap: anywhere; }
.tot td { font-weight: 700; } .low { text-decoration: underline; }
.rec { border: 1px solid #333; border-top: none; padding: 6px 8px 10px; }
.rec p { margin: 4px 0; } .flag { color: #8a4b00; font-size: 8.4pt; margin-top: 6px; }
.sign { margin-top: 18px; } .sign td { height: 60px; vertical-align: top; text-align: center; width: 33.3%; }
</style></head><body>
${tables}
<div class="rec">
${o.rows.some((row) => row.statusLabel || row.amount == null) ? '<p>Review unchecked amounts before selecting a supplier.</p>' : lowest ? `<p>Recommended to place ${kind} Order on <b>${esc(lowest.party.toUpperCase())}</b> as they have quoted lowest rate.</p>` : ''}
${o.order ? `<p style="padding-left:60px">${kind.toUpperCase()} Order No: <b>${esc(o.order.number)}</b> Dt: ${esc(displayDate(o.order.date))}</p>` : ''}
${flags.length ? `<div class="flag">${flags.map((f) => `&#9888; ${esc(f)}`).join('<br>')}</div>` : ''}
</div>
<table class="sign"><tr><td>Prepared By:</td><td>Verified By :</td><td>Approved By:</td></tr></table>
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

