import { computeTotals, lineAmount } from './calc';
import { checkGstin, supplyTypeFor } from './gst';
import { approxEqual, round2, sum } from './money';
import { ExtractedBill } from './types';

export interface GateResult {
  ok: boolean;
  missing: string[];
  problems: string[];
  /** line indexes whose printed amount does not match qty x rate */
  lineMismatches: number[];
  recomputedTotal: number;
  printedTotal: number | null;
  difference: number | null;
}

export interface GateOptions {
  /** rupees; default 1.00 */
  tolerance?: number;
  supplyStateCode?: string | null;
}

/**
 * Validation gate (section 6.3). A result passes only when the required fields are present
 * AND the recomputed totals match the printed total within tolerance.
 */
export function validateExtraction(bill: ExtractedBill, opts: GateOptions = {}): GateResult {
  const tolerance = opts.tolerance ?? 1.0;
  const h = bill.header ?? {};
  const missing: string[] = [];
  const problems: string[] = [];
  if (!h.vendorName?.trim()) missing.push('header.vendorName');
  if (!h.billNo?.trim()) missing.push('header.billNo');
  if (!h.billDate) missing.push('header.billDate');
  if (!bill.lines?.length) missing.push('lines');
  if (h.vendorGstin) {
    const g = checkGstin(h.vendorGstin);
    if (!g.valid) problems.push(`Vendor GSTIN ${h.vendorGstin} is not valid`);
  }

  const lineMismatches: number[] = [];
  (bill.lines ?? []).forEach((l, i) => {
    if (l.qty != null && l.rate != null && l.amount != null) {
      if (!approxEqual(lineAmount(l), l.amount, Math.max(tolerance, 0.01))) lineMismatches.push(i);
    }
  });
  if (lineMismatches.length) problems.push(`${lineMismatches.length} line(s) where qty x rate differs from the printed amount`);

  // Recompute using printed line amounts where qty/rate disagree, so a single misread digit is caught once.
  const supplyType = inferSupplyType(bill, opts.supplyStateCode);
  const totals = computeTotals({
    lines: bill.lines ?? [],
    charges: bill.charges ?? [],
    supplyType,
  });
  const printedTotal = bill.printed?.grandTotal ?? null;
  let difference: number | null = null;
  if (printedTotal == null) {
    missing.push('printed.grandTotal');
  } else {
    difference = round2(printedTotal - totals.grandTotal);
    if (!approxEqual(printedTotal, totals.grandTotal, tolerance)) {
      problems.push(`Printed total differs from recomputed total by Rs ${Math.abs(difference).toFixed(2)}`);
    }
  }
  // Tax check by rate when printed tax rows exist.
  for (const pr of bill.printed?.taxRows ?? []) {
    const cr = totals.taxRows.find((t) => t.rate === pr.rate);
    if (!cr) {
      problems.push(`Printed tax at ${pr.rate}% has no matching lines`);
      continue;
    }
    const printedTax = sum([pr.cgst, pr.sgst, pr.igst]);
    const compTax = sum([cr.cgst, cr.sgst, cr.igst]);
    if (!approxEqual(printedTax, compTax, tolerance)) problems.push(`Tax at ${pr.rate}% differs by Rs ${Math.abs(round2(printedTax - compTax)).toFixed(2)}`);
  }

  return {
    ok: missing.length === 0 && problems.length === 0,
    missing,
    problems,
    lineMismatches,
    recomputedTotal: totals.grandTotal,
    printedTotal,
    difference,
  };
}

/** If the bill prints IGST and no CGST/SGST it is inter-state; else use GSTIN states. */
export function inferSupplyType(bill: ExtractedBill, supplyStateCode?: string | null): 'INTRA' | 'INTER' {
  const p = bill.printed ?? {};
  const igst = (p.igst ?? 0) + sum((p.taxRows ?? []).map((t) => t.igst));
  const cs = (p.cgst ?? 0) + (p.sgst ?? 0) + sum((p.taxRows ?? []).map((t) => t.cgst + t.sgst));
  if (igst > 0 && cs === 0) return 'INTER';
  if (cs > 0 && igst === 0) return 'INTRA';
  return supplyTypeFor({
    vendorGstin: bill.header?.vendorGstin,
    supplyStateCode: supplyStateCode ?? (bill.header?.partyGstin ? bill.header.partyGstin.slice(0, 2) : null),
  });
}
