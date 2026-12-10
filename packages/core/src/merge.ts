import type { DocCharge, DocLine, ExtractedBill, PrintedTotals, TaxRow } from './types';

/** One original bill inside a combined purchase. */
export interface BillPart {
  billNo: string | null;
  billDate: string | null;
  pages: number[];
  grandTotal: number | null;
  lines: number;
}

export type CombinedBill = ExtractedBill & { parts?: BillPart[] };

const normName = (s?: string | null) => (s ?? '').toLowerCase().replace(/\b(m\/s|the|and|&)\b/g, '').replace(/[^a-z0-9஀-௿]+/g, '');
const normGstin = (s?: string | null) => (s ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '') || null;

/**
 * Group the bills read from one file by store: same GSTIN, or the same store name when a GSTIN is missing.
 * A bill with neither (nothing read) joins the first group. Order inside each group follows the file.
 */
export function groupByStore<T>(items: T[], billOf: (t: T) => ExtractedBill): T[][] {
  const groups: { gstins: Set<string>; names: Set<string>; items: T[] }[] = [];
  const orphans: T[] = [];
  for (const it of items) {
    const h = billOf(it).header ?? ({} as any);
    const g = normGstin(h.vendorGstin);
    const n = normName(h.vendorName);
    if (!g && !n) {
      orphans.push(it);
      continue;
    }
    const hit = groups.find((x) => (g && x.gstins.has(g)) || (n && x.names.has(n)));
    if (hit) {
      hit.items.push(it);
      if (g) hit.gstins.add(g);
      if (n) hit.names.add(n);
    } else groups.push({ gstins: new Set(g ? [g] : []), names: new Set(n ? [n] : []), items: [it] });
  }
  if (!groups.length) return orphans.length ? [orphans] : [];
  groups[0].items.push(...orphans);
  return groups.map((g) => g.items);
}

const sumOrNull = (xs: (number | null | undefined)[]) => (xs.every((x) => x != null) ? Math.round(xs.reduce((a: number, x) => a + (x as number), 0) * 100) / 100 : null);
const sumIfAny = (xs: (number | null | undefined)[]) => (xs.some((x) => x != null) ? Math.round(xs.reduce((a: number, x) => a + (x ?? 0), 0) * 100) / 100 : null);
const PATH_ORDER = ['RULES', 'OCR', 'AI', 'MANUAL'];

/**
 * Combine several bills from the same store into one purchase. Every line is kept, in order, tagged with
 * the bill number it came from (billRef); charges keep their bill number in the label. Printed totals are
 * summed, tax summaries merged by rate. The parts list records each original bill.
 */
export function combineBills(bills: ExtractedBill[]): CombinedBill {
  if (bills.length === 1) return bills[0];
  const first = bills[0];
  const nos = bills.map((b) => b.header?.billNo ?? null);
  const uniqueNos = [...new Set(nos.filter(Boolean))] as string[];
  const dates = bills.map((b) => b.header?.billDate ?? null).filter(Boolean) as string[];
  const lines: DocLine[] = [];
  const charges: DocCharge[] = [];
  const confidence: Record<string, number> = {};
  const boxes: Record<string, any> = {};
  for (const [k, v] of Object.entries(first.confidence ?? {})) if (k.startsWith('header.')) confidence[k] = v;
  for (const [k, v] of Object.entries(first.boxes ?? {})) if (k.startsWith('header.')) boxes[k] = v;
  bills.forEach((b, bi) => {
    const ref = nos[bi] ?? `bill ${bi + 1}`;
    const lineOff = lines.length;
    const chOff = charges.length;
    (b.lines ?? []).forEach((l) => lines.push({ ...l, billRef: ref }));
    (b.charges ?? []).forEach((c) => charges.push({ ...c, label: `${c.label} (bill ${ref})` }));
    const move = (src: Record<string, any> | undefined, dst: Record<string, any>) => {
      for (const [k, v] of Object.entries(src ?? {})) {
        const m = /^(lines|charges)\.(\d+)\.(.+)$/.exec(k);
        if (m) dst[`${m[1]}.${Number(m[2]) + (m[1] === 'lines' ? lineOff : chOff)}.${m[3]}`] = v;
      }
    };
    move(b.confidence, confidence);
    move(b.boxes, boxes);
  });
  const p = bills.map((b) => b.printed ?? ({} as PrintedTotals));
  const rates = new Map<number, TaxRow>();
  for (const x of p)
    for (const t of x.taxRows ?? []) {
      const r = rates.get(t.rate) ?? { rate: t.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      r.taxable += t.taxable ?? 0;
      r.cgst += t.cgst ?? 0;
      r.sgst += t.sgst ?? 0;
      r.igst += t.igst ?? 0;
      rates.set(t.rate, r);
    }
  const header = { ...first.header };
  // fill store details another page printed when the first did not
  for (const b of bills.slice(1)) for (const [k, v] of Object.entries(b.header ?? {})) if ((header as any)[k] == null && v != null && k !== 'billNo' && k !== 'billDate') (header as any)[k] = v;
  header.billNo = uniqueNos.join(', ') || null;
  header.billDate = dates.length ? [...dates].sort()[0] : null;
  const path = bills.map((b) => b.path ?? 'RULES').sort((a, b) => PATH_ORDER.indexOf(b) - PATH_ORDER.indexOf(a))[0] as ExtractedBill['path'];
  return {
    header,
    lines,
    charges,
    printed: {
      subtotal: sumOrNull(p.map((x) => x.subtotal)),
      cgst: sumIfAny(p.map((x) => x.cgst)),
      sgst: sumIfAny(p.map((x) => x.sgst)),
      igst: sumIfAny(p.map((x) => x.igst)),
      roundOff: sumIfAny(p.map((x) => x.roundOff)),
      grandTotal: sumOrNull(p.map((x) => x.grandTotal)),
      amountInWords: null,
      taxRows: rates.size ? [...rates.values()].sort((a, b) => a.rate - b.rate) : undefined,
    },
    confidence,
    boxes: Object.keys(boxes).length ? boxes : undefined,
    pages: [...new Set(bills.flatMap((b) => b.pages ?? []))].sort((a, b) => a - b),
    path,
    warnings: [...bills.flatMap((b) => b.warnings ?? []), `${bills.length} bills from this store were combined into one purchase: ${uniqueNos.join(', ')}.`],
    parts: bills.map((b, i) => ({ billNo: nos[i], billDate: b.header?.billDate ?? null, pages: b.pages ?? [], grandTotal: b.printed?.grandTotal ?? null, lines: b.lines?.length ?? 0 })),
  };
}
