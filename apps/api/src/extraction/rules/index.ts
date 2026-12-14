import { approxEqual, DocLine, ExtractedBill, round2, sum, TaxRow } from '@pow/core';
import { parseHeader, findBillNo, findGstins } from './header';
import { AnalyzeResult, buildLines, Line, Page, Word } from './layout';
import { detectHeader, parseTable } from './table';
import { parseTotals } from './totals';

export * from './layout';

/** Part of a page that belongs to a bill: the whole page, or one sheet of a two-up scan (x0..x1 as fractions of the width). */
export interface Sheet {
  page: number;
  clip?: [number, number];
}

export interface RuleBill extends ExtractedBill {
  docKind: 'BILL' | 'QUOTATION' | 'WORK_ORDER' | 'PURCHASE_ORDER';
  source: 'text' | 'ocr' | 'docx';
  /** The sheets this bill was read from; a clip means the page held two sheets side by side. */
  sheets?: Sheet[];
}

interface PageInfo {
  page: number;
  clip?: [number, number];
  lines: Line[];
  billNo: string | null;
  vendorKey: string | null;
  hasTotals: boolean;
  source: Line['source'];
}

const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * A landscape scan of two A4 sheets side by side (two invoices, or two pages of one) is read as two
 * sheets: left, then right. It is split only at a clear vertical gap with plenty of text on both sides.
 */
export function sheetsOf(p: Page): { page: Page; clip?: [number, number] }[] {
  const ws = p.words;
  if (!p.width || p.width < p.height * 1.15 || ws.length < 80) return [{ page: p }];
  let best = { x: 0, crossing: Infinity };
  for (let f = 0.38; f <= 0.62; f += 0.005) {
    const x = p.width * f;
    const crossing = ws.filter((w) => w.x0 < x && w.x1 > x).length;
    if (crossing < best.crossing || (crossing === best.crossing && Math.abs(f - 0.5) < Math.abs(best.x / p.width - 0.5))) best = { x, crossing };
  }
  const left = ws.filter((w) => (w.x0 + w.x1) / 2 < best.x);
  const right = ws.filter((w) => (w.x0 + w.x1) / 2 >= best.x);
  const enough = (xs: Word[]) => xs.length >= Math.max(40, ws.length * 0.2);
  // each half must be a document of its own: its own bill number or its own store GSTIN near the top.
  // A single wide invoice has these once, so a clean gap between two of its table columns never splits it.
  const ownHeader = (xs: Word[]) => {
    const lines = buildLines({ ...p, words: xs });
    return !!findBillNo(lines.slice(0, 40)) || findGstins(lines.slice(0, 30)).some((g) => !g.party);
  };
  if (best.crossing > Math.max(2, ws.length * 0.01) || !enough(left) || !enough(right) || !ownHeader(left) || !ownHeader(right)) return [{ page: p }];
  const f = Math.round((best.x / p.width) * 1000) / 1000;
  return [
    { page: { ...p, words: left }, clip: [0, f] },
    { page: { ...p, words: right }, clip: [f, 1] },
  ];
}

/**
 * Group pages into bills.
 * - a page with a new bill number starts a new bill;
 * - a page with the same bill number and vendor as the open bill is merged (multi-page bill);
 * - a page without a bill number continues the open bill (unless the open bill already ended with totals
 *   and the page looks like a fresh document).
 */
export function splitPages(result: AnalyzeResult): PageInfo[][] {
  const infos: PageInfo[] = result.pages.flatMap((pg) => sheetsOf(pg)).map(({ page: p, clip }) => {
    const lines = buildLines(p);
    const bn = findBillNo(lines.slice(0, 40));
    const g = findGstins(lines.slice(0, 30)).find((x) => !x.party);
    return {
      page: p.page,
      clip,
      lines,
      billNo: bn ? norm(bn.value) : null,
      vendorKey: g ? g.value : null,
      // a bill's last page: a grand-total line, the amount in words, or the signatory block
      hasTotals: lines.some((l) =>
        /\b(grand\s+total|net\s+amount|total\s+amount|bill\s+amount|invoice\s+amount|amount\s+in\s+words|authori[sz]ed\s+signator(y|ies))\b|\brupees\b.*\bonly\b/i.test(l.text),
      ),
      source: p.source,
    };
  });
  const groups: PageInfo[][] = [];
  for (const info of infos) {
    const open = groups[groups.length - 1];
    const openHead = open?.[0];
    const openEnded = open?.[open.length - 1]?.hasTotals ?? false;
    if (!open) {
      groups.push([info]);
      continue;
    }
    if (info.billNo) {
      const sameBill = info.billNo === openHead.billNo && (!info.vendorKey || !openHead.vendorKey || info.vendorKey === openHead.vendorKey);
      if (sameBill && !openEnded) open.push(info);
      else if (sameBill && openEnded) open.push(info); // duplicate copy page: keep together
      else groups.push([info]);
    } else if (!openEnded) {
      open.push(info);
    } else {
      // no bill number after a finished bill: a new document whose number we could not read
      const looksLikeNewDoc = info.lines.slice(0, 15).some((l) => /\b(invoice|bill|quotation|estimate)\b/i.test(l.text));
      if (looksLikeNewDoc) groups.push([info]);
      else open.push(info);
    }
  }
  return groups;
}

/**
 * Assign GST rates to lines when the bill has several rates but no GST% column:
 * find the assignment whose per-rate sums match the printed taxable values.
 */
export function assignRates(lines: DocLine[], rows: TaxRow[], chargeTotalsByRate: Map<number, number> = new Map()): boolean {
  const rates = rows.map((r) => r.rate);
  if (!rates.length) return false;
  if (rates.length === 1) {
    lines.forEach((l) => (l.gstRate ??= rates[0]));
    return true;
  }
  const amounts = lines.map((l) => l.amount ?? 0);
  const n = lines.length;
  const target = rows.map((r) => round2(r.taxable - (chargeTotalsByRate.get(r.rate) ?? 0)));
  if (Math.pow(rates.length, n) > 2_000_000) return false;
  const assign = new Array(n).fill(0);
  const acc = new Array(rates.length).fill(0);
  let found: number[] | null = null;
  const remaining = amounts.map((_, i) => sum(amounts.slice(i)));
  const dfs = (i: number) => {
    if (found) return;
    if (i === n) {
      if (acc.every((v, k) => approxEqual(v, target[k], 0.05))) found = [...assign];
      return;
    }
    for (let k = 0; k < rates.length; k++) {
      if (acc[k] + amounts[i] > target[k] + 0.05) continue;
      acc[k] = round2(acc[k] + amounts[i]);
      assign[i] = k;
      const left = remaining[i + 1] ?? 0;
      const need = target.reduce((s, t, j) => s + Math.max(0, t - acc[j]), 0);
      if (need <= left + 0.05 * rates.length) dfs(i + 1);
      acc[k] = round2(acc[k] - amounts[i]);
    }
  };
  dfs(0);
  if (!found) return false;
  lines.forEach((l, i) => (l.gstRate = rates[found![i]]));
  return true;
}

/**
 * Many bills print the GST summary table (Rate | Taxable | CGST | SGST) beside the totals column
 * (CGST @ 9% ..., Grand Total). Their rows have different spacing, so plain line clustering mixes them.
 * Find the summary table's x-extent from its header row and cluster its words separately.
 */
export function separateSummaryBlock(lines: Line[]): Line[] {
  if (!lines.length) return lines;
  const hdr = lines.find((l) => /taxable/i.test(l.text) && /\b(cgst|igst)\b/i.test(l.text));
  if (!hdr) return lines;
  // Width of the summary table from its data rows: "18%  5,493.00  494.37  494.37"
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const l of lines) {
    const w = l.words;
    const i = w.findIndex((x) => /^\d{1,2}(\.\d+)?%$/.test(x.text));
    if (i < 0 || i > 1) continue;
    let j = i + 1;
    while (j < w.length && j <= i + 4 && /^-?[\d,]+\.\d{2}$/.test(w[j].text)) j++;
    if (j - i < 3) continue; // rate + at least taxable and one tax amount
    x0 = Math.min(x0, w[i].x0);
    x1 = Math.max(x1, w[j - 1].x1);
  }
  if (!isFinite(x0)) return lines;
  const pad = 6;
  x0 -= pad;
  x1 += pad;
  const page = hdr.page;
  const samePage = lines.filter((l) => l.page === page);
  const other = lines.filter((l) => l.page !== page);
  const yTop = hdr.y - hdr.height;
  const inBlock: Word[] = [];
  const rest: Word[] = [];
  for (const l of samePage) {
    for (const w of l.words) {
      const cx = (w.x0 + w.x1) / 2;
      if (l.y >= yTop && cx >= x0 && cx <= x1 && l.y <= hdr.y + hdr.height * 14) inBlock.push(w);
      else rest.push(w);
    }
  }
  const mk = (words: Word[]) =>
    buildLines({ page, width: hdr.pageWidth, height: hdr.pageHeight, source: hdr.source, words });
  return [...other, ...mk(rest), ...mk(inBlock)].sort((a, b) => a.page - b.page || a.y - b.y);
}

/** Parse one group of pages into a bill. */
export function parseBillPages(group: PageInfo[]): RuleBill {
  const first = group[0];
  const tableHeaderIdx = first.lines.findIndex((l) => detectHeader(l));
  const topLines = tableHeaderIdx > 0 ? first.lines.slice(0, tableHeaderIdx) : first.lines.slice(0, 20);
  const h = parseHeader(topLines, first.lines);
  const table = parseTable(group.map((g) => g.lines));
  const last = group[group.length - 1];
  let afterTable: Line[] = [];
  if (table.endLine && table.endLine.page === last.page) {
    // endLine may be a merged copy: locate it by position
    const ey = table.endLine.y;
    const i = last.lines.findIndex((l) => l.y >= ey - 0.5);
    afterTable = last.lines.slice(Math.max(0, i));
  } else {
    afterTable = last.lines.slice(Math.floor(last.lines.length / 2));
  }
  const t = parseTotals(separateSummaryBlock(afterTable));
  const printed = t.printed;

  // GST rate per line
  const lines = table.lines;
  const confidence = { ...h.confidence, ...table.confidence, ...t.confidence };
  const missingRate = lines.some((l) => l.gstRate == null);
  if (missingRate && printed.taxRows?.length) {
    const mainRate = [...printed.taxRows].sort((a, b) => b.taxable - a.taxable)[0].rate;
    const chargeByRate = new Map<number, number>();
    for (const c of t.charges.filter((c) => c.taxable)) chargeByRate.set(mainRate, sum([chargeByRate.get(mainRate) ?? 0, c.amount]));
    const ok = assignRates(lines, printed.taxRows, chargeByRate);
    lines.forEach((l, i) => {
      confidence[`lines.${i}.gstRate`] = ok ? (printed.taxRows!.length > 1 ? 0.85 : 0.95) : 0.4;
      if (!ok) l.gstRate ??= mainRate;
    });
  } else if (missingRate && !printed.cgst && !printed.sgst && !printed.igst) {
    // no tax printed at all: bill of supply / unregistered vendor
    lines.forEach((l, i) => {
      l.gstRate ??= 0;
      confidence[`lines.${i}.gstRate`] = 0.8;
    });
  } else {
    lines.forEach((l, i) => (confidence[`lines.${i}.gstRate`] ??= 0.95));
  }
  // OCR/HSN cleanup: HSN must be 4-8 digits
  lines.forEach((l) => {
    if (l.hsn && !/^\d{4,8}$/.test(l.hsn)) l.hsn = null;
  });

  const source = group.some((g) => g.source === 'ocr') ? 'ocr' : group[0].source;
  return {
    header: h.header,
    lines,
    charges: t.charges,
    printed,
    confidence,
    boxes: { ...h.boxes, ...table.boxes, ...t.boxes },
    pages: [...new Set(group.map((g) => g.page))],
    ...(group.some((g) => g.clip) ? { sheets: group.map((g) => ({ page: g.page, ...(g.clip ? { clip: g.clip } : {}) })) } : {}),
    docKind: h.docKind,
    source,
    path: source === 'ocr' ? 'OCR' : 'RULES',
  };
}

/** Full rules pass over an analysed file: split into bills and parse each. */
export function parseDocument(result: AnalyzeResult): RuleBill[] {
  return splitPages(result).map(parseBillPages);
}
