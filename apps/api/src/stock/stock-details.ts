import { financialYear, toLocalIso } from '@pow/core';
import { PrismaService } from '../common/prisma.service';

/**
 * "Stock details" Excel of one site, in the client's own sheet layout (NEW STOCK DETAILS):
 * one tab per financial year (2026-2027, 2025-2026 …, newest first), a title row "2026-2027 - MVKM",
 * then the nine columns
 *   BILL DATE | VENDOR NAME | RECEIVED DATE | DESCRIPTION | UOM | QTY |
 *   WITH OUT GST RATE / PER QTY | GST RATE / PER QTY | WITH GST RATE / PER QTY
 * with the GST and with-GST rates as formulas (rate × GST% / 100, rate + GST), and bill date / vendor merged
 * down over the rows of one bill. Rows are the material items of approved orders in the workbook:
 * charges, transport, labour, machine hire and lump sums are left out, and so are rows of a revision that was
 * later amended or cancelled. Received date = the day the order was approved (stock received in the app).
 */

const NOT_STOCK = new Set(['charges', 'charge', 'transport', 'labour', 'machine hire', 'operator batta', 'lump sum']);

export interface StockDetailRow {
  site: string;
  billDate: string;
  vendor: string;
  received: string | null;
  description: string;
  unit: string;
  qty: number | null;
  rate: number;
  gstRate: number;
}

/** Rows of the sites matching `where` (one site, or every site the user may see), bill date within from..to. */
export async function stockDetailRows(prisma: PrismaService, where: Record<string, unknown>, from?: string, to?: string): Promise<StockDetailRow[]> {
  const date: Record<string, Date> = {};
  if (from) date.gte = new Date(`${from}T00:00:00Z`);
  if (to) date.lte = new Date(`${to}T00:00:00Z`);
  const sites = new Map((await prisma.site.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  const rows = await prisma.workbookEntry.findMany({
    where: { ...where, ...(from || to ? { date } : {}) },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    include: { order: { select: { approvedAt: true, status: true } } },
  });
  // a revision with any adjusting row was reversed (amended or cancelled): none of its rows stand
  const reversed = new Set(rows.filter((r) => r.isAdjustment).map((r) => `${r.orderId}|${r.revision}`));
  return rows
    .filter((r) => !r.isAdjustment && !reversed.has(`${r.orderId}|${r.revision}`) && r.order.status !== 'CANCELLED')
    .filter((r) => r.rate != null && !NOT_STOCK.has((r.category ?? '').trim().toLowerCase()))
    .map((r) => {
      const rate = Number(r.rate);
      const gstRate = r.gstRate == null ? 0 : Number(r.gstRate);
      return {
        site: (sites.get(r.siteId) ?? '').toUpperCase(),
        billDate: toLocalIso(r.date),
        vendor: r.vendorName ?? '',
        received: r.order.approvedAt ? toLocalIso(r.order.approvedAt) : null,
        description: r.item,
        unit: r.unit ?? '',
        qty: r.qty == null ? null : Number(r.qty),
        rate,
        gstRate,
      };
    });
}

const COLS = [
  { head: 'BILL DATE', width: 15.4 },
  { head: 'VENDOR NAME', width: 30 },
  { head: 'RECEIVED DATE', width: 17.3 },
  { head: 'DESCRIPTION', width: 45 },
  { head: 'UOM', width: 8 },
  { head: 'QTY', width: 10 },
  { head: 'WITH OUT GST RATE / PER QTY', width: 18 },
  { head: 'GST RATE / PER QTY', width: 14 },
  { head: 'WITH GST RATE / PER QTY', width: 16 },
];

const asDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

export async function stockDetailsXlsx(o: { rows: StockDetailRow[]; fy?: string | null; emptySite?: string }): Promise<Buffer> {
  const ExcelJS = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Purchase Register';
  // one tab per site and financial year: sites A-Z, newest year first
  const groups = new Map<string, { site: string; start: number; rows: StockDetailRow[] }>();
  for (const r of o.rows) {
    const fy = financialYear(asDate(r.billDate));
    if (o.fy && fy.label !== o.fy) continue;
    const k = `${r.site}|${fy.start}`;
    if (!groups.has(k)) groups.set(k, { site: r.site, start: fy.start, rows: [] });
    groups.get(k)!.rows.push(r);
  }
  const tabs = [...groups.values()].sort((a, b) => a.site.localeCompare(b.site) || b.start - a.start);
  if (!tabs.length) tabs.push({ site: o.emptySite ?? 'ALL SITES', start: o.fy ? 2000 + Number(o.fy.slice(0, 2)) : financialYear(new Date()).start, rows: [] });
  const oneSite = new Set(tabs.map((t) => t.site)).size === 1;
  const used = new Set<string>();
  const tabName = (site: string, start: number) => {
    const year = oneSite ? `${start}-${start + 1}` : `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
    let base = (oneSite ? year : `${site.replace(/[\\/?*[\]:]/g, ' ').slice(0, 24).trim()} ${year}`).slice(0, 31);
    let name = base, n = 2;
    while (used.has(name.toLowerCase())) name = `${base.slice(0, 28)} ${n++}`;
    used.add(name.toLowerCase());
    return name;
  };

  const thin = { style: 'thin' as const, color: { argb: 'FF000000' } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };

  for (const tab of tabs) {
    const start = tab.start;
    const name = `${start}-${start + 1}`;
    const ws = wb.addWorksheet(tabName(tab.site, start), {
      views: [{ state: 'frozen', ySplit: 2 }],
      pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:2' },
    });
    ws.columns = COLS.map((c) => ({ width: c.width }));

    ws.mergeCells('A1:I1');
    const t = ws.getCell('A1');
    t.value = `${name} - ${tab.site}`;
    t.font = { bold: true, size: 14 };
    t.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 24;

    const head = ws.getRow(2);
    COLS.forEach((c, i) => {
      const cell = head.getCell(i + 1);
      cell.value = c.head;
      cell.font = { bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = border;
    });
    head.height = 32;

    const rows = tab.rows.slice().sort((a, b) => (a.billDate < b.billDate ? -1 : a.billDate > b.billDate ? 1 : 0));
    let n = 3;
    let groupStart = 3;
    const closeGroup = (end: number) => {
      if (end > groupStart) {
        ws.mergeCells(groupStart, 1, end, 1);
        ws.mergeCells(groupStart, 2, end, 2);
      }
    };
    rows.forEach((r, i) => {
      const prev = rows[i - 1];
      if (i > 0 && !(prev.billDate === r.billDate && prev.vendor === r.vendor)) {
        closeGroup(n - 1);
        groupStart = n;
      }
      const row = ws.getRow(n);
      row.getCell(1).value = asDate(r.billDate);
      row.getCell(1).numFmt = 'dd-mm-yyyy';
      row.getCell(2).value = r.vendor;
      if (r.received) {
        row.getCell(3).value = asDate(r.received);
        row.getCell(3).numFmt = 'dd-mm-yyyy';
      }
      row.getCell(4).value = r.description;
      row.getCell(5).value = r.unit;
      row.getCell(6).value = r.qty;
      row.getCell(7).value = r.rate;
      const gst = Math.round(r.rate * r.gstRate) / 100;
      row.getCell(8).value = { formula: `G${n}*${r.gstRate}/100`, result: gst };
      row.getCell(9).value = { formula: `G${n}+H${n}`, result: Math.round((r.rate + gst) * 100) / 100 };
      for (let c = 1; c <= 9; c++) {
        const cell = row.getCell(c);
        cell.border = border;
        cell.alignment = { vertical: 'middle', horizontal: c <= 2 ? 'center' : c >= 5 ? (c === 5 ? 'center' : 'right') : 'left', wrapText: c === 2 || c === 4 };
      }
      for (const c of [7, 8, 9]) row.getCell(c).numFmt = '0.00';
      n++;
    });
    if (rows.length) closeGroup(n - 1);
    else {
      ws.mergeCells(3, 1, 3, 9);
      ws.getCell('A3').value = 'No approved purchases for these dates.';
      ws.getCell('A3').alignment = { horizontal: 'center' };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
