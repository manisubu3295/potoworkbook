import { displayDate } from '@pow/core';
import { esc, fonts, Letterhead, money } from '../documents/render';
import { TemplateConfig } from '../templates/default-template';

/** A report is one or more tables; the same structure is sent as JSON, Excel or PDF. */
export type ColType = 'text' | 'money' | 'number' | 'date' | 'percent';
export interface ReportColumn {
  key: string;
  label: string;
  type?: ColType;
}
export interface ReportTable {
  title?: string;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  /** values for the total row (money / number columns), label in the first column */
  total?: Record<string, unknown>;
  note?: string;
}
export interface Report {
  kind: string;
  title: string;
  filters: [string, string][];
  tables: ReportTable[];
  generatedAt: Date;
}

const fmt = (v: unknown, t: ColType = 'text') => {
  if (v == null || v === '') return '';
  switch (t) {
    case 'money':
      return money(Number(v));
    case 'number':
      return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    case 'percent':
      return `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
    case 'date':
      return displayDate(v as string);
    default:
      return String(v);
  }
};
const right = (t?: ColType) => t === 'money' || t === 'number' || t === 'percent';

export function reportHtml(r: Report, lh: Letterhead, t: TemplateConfig) {
  const th = t.theme;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts()}
@page { size: A4 landscape; margin: 14mm 10mm 16mm 10mm; }
body { font-family: 'Noto Sans','Noto Sans Tamil',sans-serif; font-size: 9pt; color: #1c2533; margin: 0; }
.hd { display: flex; gap: 12px; align-items: center; border-bottom: 2.5px solid ${th.primary}; padding-bottom: 6px; margin-bottom: 8px; }
.hd img { max-height: 46px; } h1 { font-size: 14pt; color: ${th.primary}; margin: 0; } .sub { color: ${th.muted}; font-size: 8.4pt; }
.title { text-align: center; font-weight: 700; font-size: 12.5pt; color: ${th.primary}; letter-spacing: 1px; margin: 4px 0 8px; }
h2 { font-size: 10.5pt; color: ${th.primary}; margin: 14px 0 5px; }
table { width: 100%; border-collapse: collapse; }
table.grid th { background: ${th.primary}; color: #fff; text-align: left; padding: 4px 5px; font-size: 8.2pt; }
table.grid td { border-bottom: 1px solid #dfe5ee; padding: 3.5px 5px; vertical-align: top; font-size: 8.4pt; }
table.grid tr.tot td { font-weight: 700; border-top: 1.5px solid ${th.primary}; }
table.grid tr { page-break-inside: avoid; }
.r { text-align: right; white-space: nowrap; }
table.meta td { padding: 1px 4px; } table.meta td:first-child { color: ${th.muted}; width: 22%; }
.note { margin-top: 6px; font-size: 8pt; color: ${th.muted}; }
</style></head><body>
<div class="hd">${lh.logoDataUrl ? `<img src="${lh.logoDataUrl}" alt="">` : ''}<div><h1>${esc(lh.orgName)}</h1>${lh.trustLine ? `<div class="sub">${esc(lh.trustLine)}</div>` : ''}</div></div>
<div class="title">${esc(r.title.toUpperCase())}</div>
<table class="meta">${[...r.filters, ['Prepared on', displayDate(r.generatedAt)] as [string, string]].map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
${r.tables
  .map(
    (tb) => `${tb.title ? `<h2>${esc(tb.title)}</h2>` : '<br>'}
<table class="grid"><thead><tr>${tb.columns.map((c) => `<th class="${right(c.type) ? 'r' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
${tb.rows.length ? tb.rows.map((row) => `<tr>${tb.columns.map((c) => `<td class="${right(c.type) ? 'r' : ''}">${esc(fmt(row[c.key], c.type))}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${tb.columns.length}">Nothing to show.</td></tr>`}
${tb.total ? `<tr class="tot">${tb.columns.map((c, i) => `<td class="${right(c.type) ? 'r' : ''}">${i === 0 ? esc(String(tb.total![c.key] ?? 'Total')) : esc(fmt(tb.total![c.key], c.type))}</td>`).join('')}</tr>` : ''}
</tbody></table>${tb.note ? `<div class="note">${esc(tb.note)}</div>` : ''}`,
  )
  .join('')}
</body></html>`;
}

export async function reportXlsx(r: Report): Promise<Buffer> {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PO Workbook';
  const used = new Set<string>();
  r.tables.forEach((tb, ti) => {
    let name = (tb.title || r.title).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28) || `Sheet ${ti + 1}`;
    while (used.has(name)) name = `${name.slice(0, 25)} ${ti + 1}`;
    used.add(name);
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = tb.columns.map((c) => ({ header: c.label, key: c.key, width: c.type === 'text' || !c.type ? 24 : 14 }));
    for (const row of tb.rows) {
      const out: Record<string, unknown> = {};
      for (const c of tb.columns) {
        const v = row[c.key];
        out[c.key] = v == null || v === '' ? null : c.type === 'date' ? new Date(`${String(v).slice(0, 10)}T00:00:00Z`) : c.type && c.type !== 'text' ? Number(v) : v;
      }
      ws.addRow(out);
    }
    if (tb.total) {
      const row = ws.addRow(Object.fromEntries(tb.columns.map((c, i) => [c.key, i === 0 ? tb.total![c.key] ?? 'Total' : tb.total![c.key] == null ? null : Number(tb.total![c.key])])));
      row.font = { bold: true };
    }
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A6E' } };
    tb.columns.forEach((c) => {
      const col = ws.getColumn(c.key);
      if (c.type === 'money') col.numFmt = '#,##,##0.00';
      if (c.type === 'date') col.numFmt = 'dd-mm-yyyy';
      if (c.type === 'percent') col.numFmt = '0.0"%"';
    });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
