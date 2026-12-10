/** Header template configuration (section 10). Stored as JSON in immutable TemplateVersion rows. */
export interface TemplateConfig {
  logoKey?: string | null;
  orgName: string;
  trustLine?: string;
  locality?: string;
  taluk?: string;
  district?: string;
  state?: string;
  pin?: string;
  phones?: string;
  email?: string;
  gstin?: string;
  /** e.g. "With reference to your quotation dated ..." default prompt (user fills the text per document) */
  referenceLabel: string;
  columns: {
    serial: boolean;
    itemCode: boolean;
    description: boolean;
    indentNo: boolean;
    hsn: boolean;
    unit: boolean;
    qty: boolean;
    rate: boolean;
    discount: boolean;
    gstRate: boolean;
    amount: boolean;
  };
  showAmountInWords: boolean;
  showIndentReference: boolean;
  signatoryLabel: string;
  signatoryName?: string;
  terms: string[];
  footer?: string;
  pageNumbers: boolean;
  theme: { primary: string; accent: string; muted: string };
  font: 'Noto Sans' | 'Noto Serif';
  paper: 'A4' | 'Letter' | 'Legal';
  language: 'en' | 'ta' | 'bilingual';
}

export const DEFAULT_TEMPLATE_CONFIG: TemplateConfig = {
  orgName: 'Amrita Vidyalayam',
  trustLine: 'Managed by Mata Amritanandamayi Math',
  state: 'Tamil Nadu',
  referenceLabel: 'With reference to your quotation',
  columns: {
    serial: true,
    itemCode: false,
    description: true,
    indentNo: false,
    hsn: true,
    unit: true,
    qty: true,
    rate: true,
    discount: false,
    gstRate: true,
    amount: true,
  },
  showAmountInWords: true,
  showIndentReference: true,
  signatoryLabel: 'Authorised Signatory',
  terms: [
    'PRICE BASIS : FOR Site',
    'PAYMENT TERMS : AFTER DELIVERY',
    'WARRANTY : Standard',
    'TAX, LEVIES & DUTIES : INCLUDED',
    'ADVANCE PAID, IF ANY : Nil',
    'PACKING & FORWARDING : Excluded',
    'DELIVERY : ',
  ],
  footer: '',
  pageNumbers: true,
  theme: { primary: '#14305a', accent: '#2a5aa0', muted: '#6b7a90' },
  font: 'Noto Sans',
  paper: 'A4',
  language: 'en',
};
