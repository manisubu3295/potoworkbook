import { DocCharge, FieldBox, parseAmount, PrintedTotals, round2, TaxRow } from '@pow/core';
import { Line, lineBox } from './layout';

const AMT = '(-?\\(?[\\d,]+\\.\\d{1,2}\\)?|-?[\\d,]{1,12})';
const re = (label: string) => new RegExp(`${label}[^\\d\\-(]{0,40}?${AMT}(?!\\s*%)`, 'i');

const SUBTOTAL_RE = re('\\b(?:sub\\s*-?\\s*total|total\\s+before\\s+tax)');
const ROUND_RE = re('\\bround(?:ed|ing)?\\s*-?\\s*off');
const GRAND_RES = [
  re('\\b(?:grand\\s+total|net\\s+amount|net\\s+payable|total\\s+amount|bill\\s+amount|invoice\\s+total|invoice\\s+value|amount\\s+payable|net\\s+total)'),
  /^\s*total\s*[:\-]?\s*(?:rs\.?|₹)?\s*([\d,]+\.\d{2})\s*$/i,
];
const GRAND_LABEL = /\b(grand\s+total|net\s+amount|total\s+amount|net\s+payable|amount\s+payable)\b/i;
// amount may be followed by a separate paise column ("26,939  70")
const TAX_RE = (name: string) => new RegExp(`(?<![A-Z])${name}\\b\\s*(?:@|at)?\\s*(?:([\\d.]+)\\s*%)?[^\\d\\-]{0,12}${AMT}(?:\\s{1,4}(\\d{2})(?![\\d.,]))?(?![\\d.,]|\\s*%)`, 'gi');
// a tax line whose label OCR lost: "9%  26,939  70" right after "SGST 9%  26,939  70"
const ORPHAN_TAX = /^\s*(\d{1,2}(?:\.\d+)?)\s*%\s+([\d,]+(?:\.\d{1,2})?)(?:\s{1,4}(\d{2}))?\s*-?\s*$/;
const SUMMARY_ROW = /^\s*(\d{1,2}(?:\.\d+)?)\s*%\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})(?:\s+([\d,]+\.\d{2}))?(?:\s+([\d,]+\.\d{2}))?/;
const WORDS_RE = /((?:rupees|rs\.?|inr)\s+[a-z ,\-]+?only)/i;
const CHARGE_RE = /\b(transport(?:ation)?|freight|lorry\s+(?:hire|charges?|rent)|cartage|delivery|labour|labor|loading|unloading|hamali|packing|forwarding|sawing|cutting|planing|handling|insurance)\b[^\d\-]*?(?:charges?)?\s*[:\-]?\s*(?:rs\.?)?\s*([\d,]+\.\d{2}|[\d,]{2,10})\b/i;

const PCT = /^(\d{1,2}(?:\.\d+)?)%$/;
const DEC = /^-?[\d,]+\.\d{2}$/;

/**
 * Tax summary rows that print a percentage before each amount:
 *   "18%  3283.05  9%  295.47  9%  295.47  18%"  (rate, taxable, CGST %, CGST, SGST %, SGST, IGST %)
 * Returns null unless the row reads as rate + taxable + at least one tax amount.
 */
export function parseInterleavedSummary(text: string): TaxRow | null {
  const toks = text.replace(/[|\[\]]/g, ' ').trim().split(/\s+/).map((t) => t.replace(/[,.]$/, ''));
  const first = toks[0]?.match(PCT);
  if (!first) return null;
  const rate = Number(first[1]);
  if (rate > 40) return null;
  let taxable: number | null = null;
  const taxes: { pct: number | null; amt: number }[] = [];
  let pendingPct: number | null = null;
  for (const t of toks.slice(1)) {
    const pm = t.match(PCT);
    if (pm) {
      pendingPct = Number(pm[1]);
      continue;
    }
    // "655" for 6.55: OCR dropped the decimal point; accept it only when it matches taxable x %
    if (/^\d{3,7}$/.test(t) && taxable != null && pendingPct != null && Math.abs(Number(t) / 100 - (taxable * pendingPct) / 100) <= 0.02) {
      taxes.push({ pct: pendingPct, amt: Number(t) / 100 });
      pendingPct = null;
      continue;
    }
    if (DEC.test(t)) {
      const v = parseAmount(t)!;
      if (taxable == null) taxable = v;
      else taxes.push({ pct: pendingPct, amt: v });
      pendingPct = null;
      continue;
    }
    break; // a label from the side-by-side totals column ("SGST:") ends the row
  }
  if (taxable == null || !taxes.length) return null;
  const row: TaxRow = { rate, taxable, cgst: 0, sgst: 0, igst: 0 };
  const halves = taxes.filter((x) => x.pct == null || Math.abs(x.pct * 2 - rate) < 0.01);
  if (taxes.length === 1 && (taxes[0].pct == null || Math.abs(taxes[0].pct - rate) < 0.01) && rate > 0 && Math.abs(taxes[0].amt - (taxable * rate) / 100) <= Math.max(1, taxable * rate * 0.0002)) {
    row.igst = taxes[0].amt;
  } else if (halves.length >= 2) {
    row.cgst = halves[0].amt;
    row.sgst = halves[1].amt;
  } else {
    row.cgst = taxes[0].amt;
    row.sgst = taxes[1]?.amt ?? 0;
  }
  return row;
}

export interface TotalsResult {
  printed: PrintedTotals;
  charges: DocCharge[];
  confidence: Record<string, number>;
  boxes: Record<string, FieldBox>;
  /** single tax rate implied by "CGST @ 9%" style lines when there is only one */
  impliedRates: number[];
}

/** Parse totals from the lines after the item table (on the bill's last page). */
export function parseTotals(lines: Line[]): TotalsResult {
  const printed: PrintedTotals = {};
  const charges: DocCharge[] = [];
  const confidence: Record<string, number> = {};
  const boxes: Record<string, FieldBox> = {};
  const summary: TaxRow[] = [];
  const taxByRate = new Map<number, { cgst: number; sgst: number; igst: number }>();
  let seenTax = false;
  let grandPending = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  const mark = (key: string, line: Line, c = 0.95) => {
    confidence[key] = c;
    boxes[key] = lineBox(line);
  };

  for (const line of lines) {
    const text = line.text.replace(/ {2,}/g, '  ');
    // tax summary table rows: "18%  6,625.00  596.25  596.25"
    const inter = parseInterleavedSummary(text);
    if (inter) summary.push(inter);
    const sm = inter ? null : text.match(SUMMARY_ROW);
    if (sm) {
      const rate = Number(sm[1]);
      const taxable = parseAmount(sm[2])!;
      const a = parseAmount(sm[3]) ?? 0;
      const b = sm[4] ? parseAmount(sm[4]) ?? 0 : null;
      // with two tax columns it is CGST + SGST; with one it is IGST
      summary.push(b != null ? { rate, taxable, cgst: a, sgst: b, igst: 0 } : { rate, taxable, cgst: 0, sgst: 0, igst: a });
    }
    const orphan = !inter && seenTax ? text.match(ORPHAN_TAX) : null;
    if (orphan && (cgst === 0) !== (sgst === 0)) {
      const amt = round2((parseAmount(orphan[2]) ?? 0) + (orphan[3] ? Number(orphan[3]) / 100 : 0));
      if (Math.abs(amt - (cgst || sgst)) < 0.01) {
        const key = cgst === 0 ? 'cgst' : 'sgst';
        if (key === 'cgst') cgst = amt;
        else sgst = amt;
        const t = taxByRate.get(Number(orphan[1]) * 2) ?? { cgst: 0, sgst: 0, igst: 0 };
        t[key] = amt;
        taxByRate.set(Number(orphan[1]) * 2, t);
        mark(`printed.${key}`, line, 0.7);
        continue;
      }
    }
    for (const [name, key] of [['CGST', 'cgst'], ['[S$5]GST', 'sgst'], ['UTGST', 'sgst'], ['IGST', 'igst']] as const) {
      for (const m of text.matchAll(TAX_RE(name))) {
        const amt0 = parseAmount(m[2]);
        const amt = amt0 == null ? null : m[3] && !/\./.test(m[2]) ? round2(amt0 + Number(m[3]) / 100) : amt0;
        if (amt == null || amt === 0 && !m[1]) continue;
        if (m[1] && Number(m[1]) > 50) continue; // not a rate
        seenTax = true;
        const half = m[1] ? Number(m[1]) : null;
        const fullRate = half == null ? null : key === 'igst' ? half : half * 2;
        if (fullRate != null) {
          const t = taxByRate.get(fullRate) ?? { cgst: 0, sgst: 0, igst: 0 };
          t[key] = round2(t[key] + amt);
          taxByRate.set(fullRate, t);
        }
        if (key === 'cgst') cgst = round2(cgst + amt);
        if (key === 'sgst') sgst = round2(sgst + amt);
        if (key === 'igst') igst = round2(igst + amt);
        mark(`printed.${key}`, line);
      }
    }
    const sub = text.match(SUBTOTAL_RE);
    if (sub && printed.subtotal == null) {
      printed.subtotal = parseAmount(sub[1]);
      mark('printed.subtotal', line);
    }
    const ro = text.match(ROUND_RE);
    if (ro) {
      printed.roundOff = parseAmount(ro[1]);
      mark('printed.roundOff', line);
    }
    let gotGrand = false;
    for (const g of GRAND_RES) {
      const m = text.match(g);
      if (m) {
        printed.grandTotal = parseAmount(m[1]);
        mark('printed.grandTotal', line, 0.97);
        gotGrand = true;
        break;
      }
    }
    if (!gotGrand && grandPending > 0) {
      // label on one line, value printed just below it ("Total Amount" / ": | 6,307.00")
      const last = line.words[line.words.length - 1]?.text.replace(/[|:]/g, '');
      const v = last && /^[\d,]+\.\d{2}$/.test(last) ? parseAmount(last) : null;
      if (v != null) {
        printed.grandTotal = v;
        mark('printed.grandTotal', line, 0.85);
        grandPending = 0;
      } else grandPending--;
    }
    if (!gotGrand && GRAND_LABEL.test(text) && !/\d[\d,]*\.\d{2}\s*$/.test(text)) grandPending = 2;
    const w = text.match(WORDS_RE);
    if (w) {
      printed.amountInWords = w[1].replace(/\s+/g, ' ').trim();
      mark('printed.amountInWords', line, 0.9);
    }
    if (!sub && !/total|cgst|sgst|igst|round/i.test(text)) {
      const ch = text.match(CHARGE_RE);
      if (ch) {
        const amount = parseAmount(ch[2]);
        if (amount != null && amount > 0) {
          const firstDigit = text.search(/\d/);
          const label = (firstDigit > 0 ? text.slice(0, firstDigit) : ch[1]).replace(/(rs\.?|₹)\s*$/i, '').replace(/[:\-\s]+$/, '').trim() || ch[1];
          charges.push({ label: label.replace(/\s+/g, ' '), amount, taxable: !seenTax, gstRate: null });
          const i = charges.length - 1;
          confidence[`charges.${i}.amount`] = 0.85;
          boxes[`charges.${i}.amount`] = lineBox(line);
        }
      }
    }
  }

  // a subtotal printed on the SGST/CGST line ("SGST 9%  3,02,323.70" beside "CGST 9%  27,209.08"):
  // the half that is ~11x the other is the taxable value, not tax
  if (cgst && sgst && Math.abs(cgst - sgst) > 1) {
    for (const [rate, t] of taxByRate) {
      const half = rate / 2;
      const big = Math.max(t.cgst, t.sgst);
      const small = Math.min(t.cgst, t.sgst);
      if (small > 0 && Math.abs((big * half) / 100 - small) <= 1) {
        printed.subtotal ??= big;
        t.cgst = small;
        t.sgst = small;
        cgst = small;
        sgst = small;
      }
    }
  }
  if (cgst) printed.cgst = cgst;
  if (sgst) printed.sgst = sgst;
  if (igst) printed.igst = igst;
  if (summary.length) printed.taxRows = summary;
  else if (taxByRate.size) {
    printed.taxRows = [...taxByRate.entries()].map(([rate, t]) => ({
      rate,
      taxable: rate ? round2(((t.cgst + t.sgst + t.igst) * 100) / rate) : 0,
      ...t,
    }));
  }
  return { printed, charges, confidence, boxes, impliedRates: [...taxByRate.keys()].sort((a, b) => a - b) };
}
