/** Shared document types used by extraction, review, PO/WO and workbook. */

export type LineKind =
  | 'ITEM'
  | 'MACHINE_HIRE'
  | 'OPERATOR_BATTA'
  | 'TRANSPORT'
  | 'LABOUR'
  | 'LUMP_SUM'
  | 'CHARGE';

export interface Override {
  value: number;
  reason: string;
  by?: string;
  at?: string;
}

export interface DocLine {
  id?: string;
  serial?: string | null;
  itemCode?: string | null;
  description: string;
  hsn?: string | null;
  unit?: string | null;
  qty?: number | null;
  rate?: number | null;
  discountPct?: number | null;
  /** Printed or user-entered amount. Used for lump-sum lines (blank qty/rate) or as the printed value to compare. */
  amount?: number | null;
  gstRate?: number | null;
  kind?: LineKind;
  /** Free text, e.g. WO period "01-04-2026 to 15-06-2026" */
  period?: string | null;
  indentNo?: string | null;
  remarks?: string | null;
  /** Bill number this line came from, when several bills of one store were combined into one purchase */
  billRef?: string | null;
}

export interface DocCharge {
  id?: string;
  label: string;
  amount: number;
  /** GST rate applied to the charge. Null + taxable means "use the main rate of the bill". */
  gstRate?: number | null;
  taxable: boolean;
}

export interface TaxRow {
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface PrintedTotals {
  subtotal?: number | null;
  taxRows?: TaxRow[];
  cgst?: number | null;
  sgst?: number | null;
  igst?: number | null;
  roundOff?: number | null;
  grandTotal?: number | null;
  amountInWords?: string | null;
}

export interface BillHeader {
  vendorName?: string | null;
  vendorAddress?: string | null;
  vendorGstin?: string | null;
  vendorPhone?: string | null;
  billNo?: string | null;
  /** ISO date yyyy-mm-dd */
  billDate?: string | null;
  vehicleNo?: string | null;
  billingName?: string | null;
  billingAddress?: string | null;
  partyGstin?: string | null;
  irn?: string | null;
  ackNo?: string | null;
  docTitle?: string | null;
}

export interface FieldBox {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type ExtractionPath = 'RULES' | 'OCR' | 'AI' | 'MANUAL';

export interface ExtractedBill {
  header: BillHeader;
  lines: DocLine[];
  charges: DocCharge[];
  printed: PrintedTotals;
  /** field path (e.g. "header.billNo", "lines.2.rate") -> 0..1 */
  confidence: Record<string, number>;
  boxes?: Record<string, FieldBox>;
  /** 1-based page numbers in the source file */
  pages: number[];
  path?: ExtractionPath;
  warnings?: string[];
}

/** Totals computed from a document, after overrides are applied. */
export interface ComputedTotals {
  lineAmounts: number[];
  itemsTotal: number;
  chargesTotal: number;
  subtotal: number;
  taxable: number;
  nonTaxable: number;
  taxRows: TaxRow[];
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
  beforeRound: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
  supplyType: 'INTRA' | 'INTER';
  /** keys of values that came from an override */
  overridden: string[];
}

export interface CalcInput {
  lines: DocLine[];
  charges?: DocCharge[];
  supplyType?: 'INTRA' | 'INTER';
  overrides?: Record<string, Override>;
  /** when false, round-off is 0 */
  roundToRupee?: boolean;
  /** user-edited amount in words; if absent it is generated */
  amountInWords?: string | null;
}
