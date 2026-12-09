import { round2, sum } from './money';
import { amountInWords as toWords } from './words';
import { CalcInput, ComputedTotals, DocCharge, DocLine, TaxRow } from './types';

/**
 * Line amount = qty x rate x (1 - discount/100).
 * Lump-sum lines (qty or rate blank) use the entered amount.
 */
export function lineAmount(line: DocLine): number {
  const hasQty = line.qty != null && !isNaN(line.qty);
  const hasRate = line.rate != null && !isNaN(line.rate);
  if (hasQty && hasRate) {
    const d = line.discountPct ?? 0;
    return round2((line.qty as number) * (line.rate as number) * (1 - d / 100));
  }
  return round2(line.amount ?? 0);
}

export function isLumpSum(line: DocLine): boolean {
  return line.qty == null || line.rate == null;
}

/** The rate that carries the largest taxable value among lines (used for charges with no explicit rate). */
export function principalRate(lines: DocLine[], amounts: number[]): number {
  const byRate = new Map<number, number>();
  lines.forEach((l, i) => {
    if (l.gstRate == null) return;
    byRate.set(l.gstRate, (byRate.get(l.gstRate) ?? 0) + amounts[i]);
  });
  let best = 0;
  let bestAmt = -Infinity;
  for (const [rate, amt] of byRate) {
    if (amt > bestAmt) {
      best = rate;
      bestAmt = amt;
    }
  }
  return best;
}

export function chargeRate(c: DocCharge, fallback: number): number {
  return c.gstRate ?? fallback;
}

/**
 * Compute every total of a bill / PO / WO.
 * Overrides (keyed "lines.{i}.amount", "tax.{rate}.taxable|cgst|sgst|igst", "roundOff", "grandTotal")
 * replace the computed value and are reported in `overridden`.
 */
export function computeTotals(input: CalcInput): ComputedTotals {
  const overrides = input.overrides ?? {};
  const overridden: string[] = [];
  const ov = (key: string, computed: number): number => {
    const o = overrides[key];
    if (o && o.value != null && !isNaN(o.value)) {
      overridden.push(key);
      return round2(o.value);
    }
    return computed;
  };

  const lines = input.lines ?? [];
  const charges = input.charges ?? [];
  const supplyType = input.supplyType ?? 'INTRA';

  const lineAmounts = lines.map((l, i) => ov(`lines.${i}.amount`, lineAmount(l)));
  const itemsTotal = sum(lineAmounts);
  const mainRate = principalRate(lines, lineAmounts);

  const groups = new Map<number, number>();
  lines.forEach((l, i) => {
    const r = l.gstRate ?? 0;
    groups.set(r, sum([groups.get(r) ?? 0, lineAmounts[i]]));
  });
  let nonTaxable = 0;
  for (const c of charges) {
    if (c.taxable) {
      const r = chargeRate(c, mainRate);
      groups.set(r, sum([groups.get(r) ?? 0, c.amount]));
    } else {
      nonTaxable = sum([nonTaxable, c.amount]);
    }
  }
  const chargesTotal = sum(charges.map((c) => c.amount));

  const taxRows: TaxRow[] = [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, taxableAmt]) => {
      const taxable = ov(`tax.${rate}.taxable`, round2(taxableAmt));
      const half = round2((taxable * rate) / 200);
      const full = round2((taxable * rate) / 100);
      return {
        rate,
        taxable,
        cgst: ov(`tax.${rate}.cgst`, supplyType === 'INTRA' ? half : 0),
        sgst: ov(`tax.${rate}.sgst`, supplyType === 'INTRA' ? half : 0),
        igst: ov(`tax.${rate}.igst`, supplyType === 'INTER' ? full : 0),
      };
    });

  const taxable = sum(taxRows.map((t) => t.taxable));
  const cgst = sum(taxRows.map((t) => t.cgst));
  const sgst = sum(taxRows.map((t) => t.sgst));
  const igst = sum(taxRows.map((t) => t.igst));
  const totalTax = sum([cgst, sgst, igst]);
  const subtotal = sum([itemsTotal, chargesTotal]);
  const beforeRound = sum([taxable, nonTaxable, totalTax]);
  const roundToRupee = input.roundToRupee ?? true;
  const roundOff = ov('roundOff', roundToRupee ? round2(Math.round(beforeRound) - beforeRound) : 0);
  const grandTotal = ov('grandTotal', sum([beforeRound, roundOff]));
  const words = input.amountInWords && input.amountInWords.trim() ? input.amountInWords : toWords(grandTotal);

  return {
    lineAmounts,
    itemsTotal,
    chargesTotal,
    subtotal,
    taxable,
    nonTaxable,
    taxRows,
    cgst,
    sgst,
    igst,
    totalTax,
    beforeRound,
    roundOff,
    grandTotal,
    amountInWords: words,
    supplyType,
    overridden,
  };
}
