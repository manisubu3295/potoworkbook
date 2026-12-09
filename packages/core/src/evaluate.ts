import { normalizeGstin } from './gst';
import { approxEqual } from './money';
import { BillHeader, DocLine, ExtractedBill } from './types';

export const HEADER_FIELDS: (keyof BillHeader)[] = ['vendorName', 'vendorGstin', 'billNo', 'billDate', 'vehicleNo', 'partyGstin'];
export const LINE_FIELDS: (keyof DocLine)[] = ['description', 'hsn', 'unit', 'qty', 'rate', 'amount', 'gstRate'];
export const TOTAL_FIELDS = ['grandTotal', 'cgst', 'sgst', 'igst', 'roundOff'] as const;

export interface FieldScore {
  field: string;
  expected: unknown;
  actual: unknown;
  ok?: boolean;
}

export interface BillScore {
  header: { correct: number; total: number; misses: FieldScore[] };
  lines: { correct: number; total: number; misses: FieldScore[]; countExpected: number; countActual: number };
  totals: { correct: number; total: number; misses: FieldScore[] };
}

const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** Token-set similarity (0..1). */
export function textSimilarity(a: unknown, b: unknown): number {
  const ta = new Set(norm(a).split(' ').filter(Boolean));
  const tb = new Set(norm(b).split(' ').filter(Boolean));
  if (!ta.size && !tb.size) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return (2 * inter) / (ta.size + tb.size);
}

function valueOk(field: string, expected: unknown, actual: unknown): boolean {
  if (expected == null || expected === '') return actual == null || actual === '';
  if (expected === 0 && actual == null) return true; // e.g. IGST 0 on an intra-state bill = not printed
  if (typeof expected === 'number') return typeof actual === 'number' && approxEqual(expected, actual, 0.01);
  if (field === 'vendorGstin' || field === 'partyGstin') return normalizeGstin(String(expected)) === normalizeGstin(String(actual ?? ''));
  if (field === 'description' || field === 'vendorName') return textSimilarity(expected, actual) >= 0.8;
  return norm(expected) === norm(actual);
}

/** Field-level comparison of an extraction against the labelled expected result. */
export function scoreBill(expected: ExtractedBill, actual: ExtractedBill | null): BillScore {
  const score: BillScore = {
    header: { correct: 0, total: 0, misses: [] },
    lines: { correct: 0, total: 0, misses: [], countExpected: expected.lines.length, countActual: actual?.lines.length ?? 0 },
    totals: { correct: 0, total: 0, misses: [] },
  };
  for (const f of HEADER_FIELDS) {
    const e = expected.header[f];
    if (e == null || e === '') continue; // only score fields the bill actually has
    score.header.total++;
    const a = actual?.header?.[f];
    if (valueOk(f, e, a)) score.header.correct++;
    else score.header.misses.push({ field: `header.${f}`, expected: e, actual: a });
  }
  expected.lines.forEach((el, i) => {
    const al = actual?.lines?.[i];
    for (const f of LINE_FIELDS) {
      const e = el[f];
      if (e == null || e === '') continue;
      score.lines.total++;
      const a = al?.[f];
      if (valueOk(f, e, a)) score.lines.correct++;
      else score.lines.misses.push({ field: `lines.${i}.${f}`, expected: e, actual: a });
    }
  });
  for (const f of TOTAL_FIELDS) {
    const e = expected.printed[f];
    if (e == null) continue;
    score.totals.total++;
    const a = actual?.printed?.[f];
    if (valueOk(f, e, a)) score.totals.correct++;
    else score.totals.misses.push({ field: `printed.${f}`, expected: e, actual: a });
  }
  return score;
}
