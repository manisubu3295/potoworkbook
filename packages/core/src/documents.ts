import { round2 } from './money';
import { DocCharge, DocLine, Override } from './types';

/**
 * Editable content of a Purchase Order / Work Order (stored as JSON on Order.content).
 * Every field is editable except the document date (system) and the number (allocated at approval).
 */
export interface OrderContent {
  /** Title printed on the document, e.g. "PURCHASE ORDER" / "WORK ORDER" */
  title: string;
  /** Issuer letterhead overrides (organisation block); defaults come from the template + district override */
  header: {
    orgName: string;
    trustLine?: string | null;
    address?: string | null;
    phones?: string | null;
    email?: string | null;
    gstin?: string | null;
  };
  /** "To" block: the vendor or contractor */
  vendor: {
    name: string;
    address?: string | null;
    gstin?: string | null;
    phone?: string | null;
    email?: string | null;
  };
  /** Free text such as "With reference to your quotation" (never auto-filled with a date) */
  referenceText?: string | null;
  /** Date picked by the user for the reference (ISO). Never filled automatically. */
  referenceDate?: string | null;
  indentNo?: string | null;
  indentDate?: string | null;
  /** Purchase indent page: heading (e.g. MATA AMRITANANDAMAYI MATH), institution and department */
  indentHeading?: string | null;
  indentInstitution?: string | null;
  indentDepartment?: string | null;
  siteName?: string | null;
  /** Buyer block, copied from the site setup when the order is made (editable per order) */
  billTo?: { name?: string | null; address?: string | null; gstin?: string | null; sendBillsTo?: string | null } | null;
  /** Delivery address (site), copied from the site setup */
  deliverTo?: string | null;
  /** Subject / intro line */
  subject?: string | null;
  lines: (DocLine & { id: string; amountOverride?: Override })[];
  charges: DocCharge[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, Override>;
  amountInWords?: string | null;
  roundToRupee?: boolean;
  terms: string[];
  /** PACKING & FORWARDING term: 'auto' when the app set "Included" from a P&F charge, 'manual' once someone changed it */
  pfAuto?: 'auto' | 'manual' | null;
  /** WO: period of work, free text */
  period?: string | null;
  /** This order only: print or leave out GST lines and totals on its PDF (unset = as in Settings › PDF fields) */
  print?: { gst?: boolean; totals?: boolean } | null;
  /** This order only: the order of the purchase-file (report) sections and which are printed (unset = the usual order) */
  fileSections?: FileSection[] | null;
  notes?: string | null;
  signatory: { label: string; name?: string | null; designation?: string | null };
  /** Bill details as printed on the bill (for the "Bill date" field) */
  bill?: { no?: string | null; date?: string | null; vendorName?: string | null } | null;
}

/** Quotation issued by one of the client's own entities (letterhead and GSTIN from the Entity master). */
/** Header printed at the top of an internal estimate; every line is typed by the user (no logo). */
export interface EstimateHeader {
  orgName: string;
  trustLine?: string | null;
  address?: string | null;
  phones?: string | null;
  email?: string | null;
  gstin?: string | null;
}

export interface EntityQuotationContent {
  title: string;
  /** Estimate header; when missing, the saved default header (or the organisation's details) is used */
  header?: EstimateHeader | null;
  /** Recipient block (the entity that will issue the PO/WO); editable text */
  to: { name: string; address?: string | null; gstin?: string | null };
  sourceShop?: { name: string; address?: string | null; gstin?: string | null } | null;
  /** GST is omitted from quotation totals and printout unless explicitly included. */
  includeGst?: boolean;
  /** Saved selection from the fifty site-rotated quotation designs. */
  draftLayout?: number;
  /** Optional custom accent color saved with the quotation and its site's template. */
  draftColor?: string;
  subject?: string | null;
  /** Printed date of an internal estimate when moved later than the day it was made (never earlier) */
  estimateDate?: string | null;
  referenceText?: string | null;
  referenceDate?: string | null;
  siteName?: string | null;
  lines: (DocLine & { id: string; amountOverride?: Override })[];
  charges: DocCharge[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, Override>;
  amountInWords?: string | null;
  roundToRupee?: boolean;
  terms: string[];
  validity?: string | null;
  notes?: string | null;
  signatory: { label: string; name?: string | null; designation?: string | null };
  /** How rates were set, recorded for the purchase file: bill rate, or bill rate plus a margin */
  pricing: { basis: 'BILL_RATE' | 'MARGIN' | 'OWN'; marginPct?: number | null };
}

let n = 0;
const lid = () => `o${Date.now().toString(36)}${(n++).toString(36)}`;

/** Copy bill lines into document lines with fresh ids (lump-sum lines keep their amount). */
export function copyLines(lines: DocLine[]): (DocLine & { id: string })[] {
  return lines.map((l) => ({
    id: lid(),
    serial: l.serial ?? null,
    itemCode: l.itemCode ?? null,
    description: l.description ?? '',
    hsn: l.hsn ?? null,
    unit: l.unit ?? null,
    qty: l.qty ?? null,
    rate: l.rate ?? null,
    discountPct: l.discountPct ?? null,
    amount: l.amount ?? null,
    gstRate: l.gstRate ?? null,
    kind: l.kind,
    period: l.period ?? null,
    indentNo: l.indentNo ?? null,
    remarks: l.remarks ?? null,
    billRef: l.billRef ?? null,
  }));
}

/** Rates with a margin added; lump-sum lines get the margin on their amount. */
export function applyMargin(lines: (DocLine & { id: string })[], marginPct: number) {
  const k = 1 + marginPct / 100;
  return lines.map((l) =>
    l.qty != null && l.rate != null ? { ...l, rate: round2(l.rate * k), amount: null } : { ...l, amount: l.amount != null ? round2(l.amount * k) : l.amount },
  );
}

const norm = (s: string | null | undefined) =>
  (s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Integrity check for quotations: do all matched line rates equal the reference (bill) rates times one constant?
 * Returns the factor (e.g. 1.07) when every comparable line has the same ratio within 0.25% and the factor is not 1.
 * Used to flag vendor quotations that look like percentage copies of the bill.
 */
export function uniformMarkup(lines: DocLine[], ref: DocLine[]): { factor: number; matched: number } | null {
  const refBy = new Map<string, DocLine>();
  ref.forEach((r) => refBy.set(norm(r.description), r));
  const ratios: number[] = [];
  lines.forEach((l, i) => {
    const r = refBy.get(norm(l.description)) ?? ref[i];
    if (!r) return;
    const a = l.rate ?? (l.qty == null ? l.amount : null);
    const b = r.rate ?? (r.qty == null ? r.amount : null);
    if (a == null || b == null || b === 0 || a === 0) return;
    ratios.push(a / b);
  });
  if (ratios.length < 2) return null;
  const f = ratios[0];
  if (Math.abs(f - 1) < 0.001) return null;
  if (!ratios.every((r) => Math.abs(r / f - 1) < 0.0025)) return null;
  return { factor: Math.round(f * 10000) / 10000, matched: ratios.length };
}

/** Lines whose printed amount does not equal qty × rate (less discount) by more than a rupee. */
export function amountMismatches(lines: DocLine[]): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    if (l.qty == null || l.rate == null || l.amount == null) return;
    const calc = l.qty * l.rate * (1 - (l.discountPct ?? 0) / 100);
    if (Math.abs(calc - l.amount) > 1) out.push(i);
  });
  return out;
}

export interface QuotationGateInput {
  vendorQuotations: number;
  entityQuotations: number;
  /** internal estimates made for the purchase (on the client's own letterhead) */
  internalEstimates?: number;
  noQuotationReason?: string | null;
}

/**
 * A PO/WO may be created from a bill only after the estimate step: an internal estimate, a real quotation,
 * or a recorded reason.
 */
export function quotationGateOk(g: QuotationGateInput): boolean {
  return g.vendorQuotations + g.entityQuotations + (g.internalEstimates ?? 0) > 0 || !!(g.noQuotationReason && g.noQuotationReason.trim().length >= 5);
}

/** The sections of a purchase file (the reports of one purchase), in their usual order. */
export const FILE_SECTION_KEYS = ['estimate', 'orgQuotation', 'storeQuotations', 'requests', 'comparison', 'noQuotation', 'indent', 'order', 'bill', 'workbook'] as const;
export type FileSectionKey = (typeof FILE_SECTION_KEYS)[number];
export interface FileSection {
  key: FileSectionKey;
  show: boolean;
}
export const FILE_SECTION_LABELS: Record<FileSectionKey, string> = {
  estimate: 'Quotation (estimate)',
  orgQuotation: 'Quotation from own organisation',
  storeQuotations: 'Store quotations',
  requests: 'Quotation requests sent',
  comparison: 'Comparison statement',
  noQuotation: 'No store quotation note',
  indent: 'Purchase indent',
  order: 'Purchase / Work Order',
  bill: 'Bill',
  workbook: 'Workbook entries',
};
