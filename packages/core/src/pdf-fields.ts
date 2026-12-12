/**
 * Which columns and parts each PDF prints. Set in Settings › PDF fields; applies to every PDF made after saving.
 * Columns that carry the meaning of a row (item description, amount, total) are always printed.
 */
export type PdfDoc = 'quotation' | 'indent' | 'order' | 'bill' | 'workbook' | 'stock';

export interface PdfField {
  key: string;
  label: string;
  /** column of the item table, or a part of the page */
  kind: 'column' | 'part';
  /** on unless switched off */
  def: boolean;
  help?: string;
}

export interface PdfDocDef {
  key: PdfDoc;
  title: string;
  about: string;
  /** always printed, shown greyed in the list */
  fixed: string[];
  fields: PdfField[];
}

const col = (key: string, label: string, def = true, help?: string): PdfField => ({ key, label, kind: 'column', def, help });
const part = (key: string, label: string, def = true, help?: string): PdfField => ({ key, label, kind: 'part', def, help });

export const PDF_DOCS: PdfDocDef[] = [
  {
    key: 'quotation',
    title: 'Quotation',
    about: 'Quotations made in the app, and the quotation from your own organisation.',
    fixed: ['Description', 'Amount'],
    fields: [
      col('serial', 'S.No'),
      col('itemCode', 'Item code', false),
      col('indentNo', 'Indent no.', false),
      col('hsn', 'HSN code'),
      col('unit', 'Unit'),
      col('qty', 'Quantity'),
      col('rate', 'Rate'),
      col('discount', 'Discount %', false),
      col('gstRate', 'GST %'),
      part('amountInWords', 'Amount in words'),
      part('terms', 'Terms and conditions', false, 'Usually only on the PO and WO'),
      part('signature', 'Signature'),
    ],
  },
  {
    key: 'indent',
    title: 'Purchase indent',
    about: 'The general purchase indent printed just before the PO or WO in the purchase file.',
    fixed: ['Item description', 'Qty to purchase'],
    fields: [part('show', 'Print the indent page', true, 'Leave off to skip the indent page in the report')],
  },
  {
    key: 'order',
    title: 'Purchase and work order',
    about: 'The PO and WO, in the fixed format of your sample PO.',
    fixed: ['Item description', 'Amount'],
    fields: [
      col('serial', 'S.No'),
      col('itemCode', 'Item identifier'),
      col('unit', 'Unit (UOM)'),
      col('qty', 'Quantity'),
      col('rate', 'Unit price'),
      part('gst', 'GST lines', true, 'The GST % lines under the items'),
      part('totals', 'Sub total and final total', true, 'Sub total, round off and the final total line'),
      part('billTo', 'Bill to box'),
      part('deliverTo', 'Deliver to box'),
      part('amountInWords', 'Amount in words', true, 'On the final total line'),
      part('indent', 'Indent reference line'),
      part('terms', 'Terms and conditions'),
      part('signatures', 'Signature boxes', true, 'Prepared by, Order placed by, Approved by'),
    ],
  },
  {
    key: 'bill',
    title: 'Bill',
    about: 'The shop bill as checked, in the purchase file and reports.',
    fixed: ['Description', 'Amount'],
    fields: [
      col('serial', 'S.No'),
      col('hsn', 'HSN code'),
      col('unit', 'Unit'),
      col('qty', 'Quantity'),
      col('rate', 'Rate'),
      col('discount', 'Discount %'),
      col('gstRate', 'GST %'),
      part('gstin', 'Shop GST number'),
      part('billedTo', 'Billed to'),
      part('printedTotal', 'Total as printed on the bill'),
      part('amountInWords', 'Amount in words'),
    ],
  },
  {
    key: 'workbook',
    title: 'Workbook',
    about: 'Workbook entries, in the purchase file and the workbook PDF.',
    fixed: ['Item', 'Total'],
    fields: [
      col('date', 'Date'),
      col('hsn', 'HSN code'),
      col('qty', 'Quantity'),
      col('rate', 'Rate'),
      col('gstRate', 'GST %'),
      col('taxable', 'Before GST'),
      col('gstAmount', 'GST amount'),
      part('notes', 'Category and remarks', true, 'Small text under each item'),
    ],
  },
  {
    key: 'stock',
    title: 'Stock register',
    about: 'The stock register PDF of a site.',
    fixed: ['Item', 'Balance'],
    fields: [
      col('unit', 'Unit'),
      col('opening', 'Opening'),
      col('received', 'Received'),
      col('issued', 'Issued'),
      col('lastRate', 'Last rate'),
      col('value', 'Value'),
      part('movements', 'Movements in the period', true, 'The second table, line by line'),
    ],
  },
];

export type PdfFields = Record<PdfDoc, Record<string, boolean>>;

/** Saved choices filled up with the defaults; unknown keys are dropped. */
export function pdfFields(saved?: unknown): PdfFields {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, Record<string, unknown> | undefined>;
  const out = {} as PdfFields;
  for (const d of PDF_DOCS) {
    out[d.key] = {};
    for (const f of d.fields) {
      const v = s[d.key]?.[f.key];
      out[d.key][f.key] = typeof v === 'boolean' ? v : f.def;
    }
  }
  return out;
}
