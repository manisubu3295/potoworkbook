import { computeTotals, DocCharge, DocLine, ExtractedBill, FieldBox, Override } from '@pow/core';

export type Line = DocLine & { id: string; amountOverride?: Override };
export type BillData = Omit<ExtractedBill, 'lines'> & {
  lines: Line[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, Override>;
  amountInWords?: string | null;
  roundToRupee?: boolean;
  confirmed?: string[];
  totalChoice?: 'PRINTED' | 'COMPUTED' | null;
};

export const HEADER_FIELDS: { key: string; label: string; help?: string; wide?: boolean; more?: boolean }[] = [
  { key: 'vendorName', label: 'Vendor name', wide: true },
  { key: 'vendorGstin', label: 'Vendor GSTIN', help: '15 characters, e.g. 33ABCDE1234F1Z5' },
  { key: 'billNo', label: 'Bill number' },
  { key: 'billDate', label: 'Bill date' },
  { key: 'vendorAddress', label: 'Vendor address', wide: true, more: true },
  { key: 'vendorPhone', label: 'Vendor phone', more: true },
  { key: 'vehicleNo', label: 'Vehicle / lorry number', help: 'e.g. TN 69 BR 5116', more: true },
  { key: 'billingName', label: 'Billed to', more: true },
  { key: 'billingAddress', label: 'Billing address', wide: true, more: true },
  { key: 'partyGstin', label: 'Our GSTIN on the bill', more: true },
  { key: 'irn', label: 'e-Invoice IRN', wide: true, more: true },
  { key: 'ackNo', label: 'e-Invoice Ack No.', more: true },
];

export const LINE_FIELDS = ['description', 'hsn', 'unit', 'qty', 'rate', 'discountPct', 'gstRate', 'amount'] as const;
export type LineField = (typeof LINE_FIELDS)[number];

let seq = 0;
export const newId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Give every line a stable id. Lines from the original extraction get "l{index}" so their confidence and box can be found. */
export function withIds(d: BillData): BillData {
  return { ...d, lines: d.lines.map((l, i) => ({ ...l, id: l.id || `l${i}` })), confirmed: d.confirmed ?? [] };
}

/** Field key used for confidence, original value and confirmations. Lines are keyed by id, not position. */
export const lineKey = (id: string, f: string) => `line:${id}:${f}`;

export interface FieldMeta {
  confidence: number | null;
  original: unknown;
  box?: FieldBox;
}

/** Look up how a field was read: confidence, the value first extracted, and where on the page. */
export function metaFor(extraction: ExtractedBill | null, key: string): FieldMeta {
  if (!extraction) return { confidence: null, original: undefined };
  const m = key.match(/^line:l(\d+):(\w+)$/);
  if (m) {
    const i = Number(m[1]);
    const f = m[2];
    return {
      confidence: extraction.confidence?.[`lines.${i}.${f}`] ?? null,
      original: (extraction.lines[i] as any)?.[f],
      box: extraction.boxes?.[`lines.${i}.${f}`] ?? extraction.boxes?.[`lines.${i}.description`],
    };
  }
  if (key.startsWith('line:')) return { confidence: null, original: undefined };
  const [group, f] = key.split('.');
  const src = group === 'header' ? (extraction.header as any) : group === 'printed' ? (extraction.printed as any) : null;
  return { confidence: extraction.confidence?.[key] ?? null, original: src?.[f], box: extraction.boxes?.[key] };
}

export const same = (a: unknown, b: unknown) => {
  const n = (v: unknown) => (v == null || v === '' ? null : typeof v === 'number' ? Math.round(v * 1000) / 1000 : String(v).trim());
  return n(a) === n(b);
};

export function totals(d: BillData) {
  const overrides: Record<string, Override> = {};
  for (const [k, v] of Object.entries(d.overrides ?? {})) if (v && !k.startsWith('lines.')) overrides[k] = v;
  d.lines.forEach((l, i) => l.amountOverride && (overrides[`lines.${i}.amount`] = l.amountOverride));
  return computeTotals({ lines: d.lines, charges: d.charges as DocCharge[], supplyType: d.supplyType, overrides, amountInWords: d.amountInWords, roundToRupee: d.roundToRupee });
}

export const inr = (n: number | null | undefined) =>
  n == null || isNaN(n) ? '—' : `₹ ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
