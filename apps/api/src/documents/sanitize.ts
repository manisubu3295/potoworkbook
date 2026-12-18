import { DocCharge, EntityQuotationContent, FILE_SECTION_KEYS, FileSection, LineKind, OrderContent, Override } from '@pow/core';
import { fail } from '../common/errors';

const KINDS: LineKind[] = ['ITEM', 'MACHINE_HIRE', 'OPERATOR_BATTA', 'TRANSPORT', 'LABOUR', 'LUMP_SUM', 'CHARGE'];
const str = (v: unknown, max = 500) => (v == null || v === '' ? null : String(v).slice(0, max));
const num = (v: unknown) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
const isoDate = (v: unknown) => {
  const s = str(v, 10);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) ? s : null;
};

export function sanitizeOverride(o: any): Override | undefined {
  if (!o || num(o.value) == null) return undefined;
  const reason = String(o.reason ?? '').trim().slice(0, 300);
  if (reason.length < 3) throw fail.bad('An overridden amount needs a reason.', 'Type why the amount differs, for example "as printed on the bill".');
  return { value: num(o.value)!, reason, by: str(o.by, 120) ?? undefined, at: str(o.at, 40) ?? undefined };
}

export function sanitizeLines(lines: any): OrderContent['lines'] {
  if (!Array.isArray(lines)) return [];
  if (lines.length > 500) throw fail.bad('Too many lines (500 at most).');
  return lines.map((l: any, i: number) => ({
    id: str(l?.id, 40) ?? `l${i}`,
    serial: str(l?.serial, 20),
    itemCode: str(l?.itemCode, 60),
    description: String(l?.description ?? '').slice(0, 1000),
    hsn: str(l?.hsn, 12),
    unit: str(l?.unit, 20),
    qty: num(l?.qty),
    rate: num(l?.rate),
    discountPct: num(l?.discountPct),
    amount: num(l?.amount),
    gstRate: num(l?.gstRate),
    kind: KINDS.includes(l?.kind) ? l.kind : undefined,
    period: str(l?.period, 200),
    indentNo: str(l?.indentNo, 60),
    remarks: str(l?.remarks, 500),
    billRef: str(l?.billRef, 120),
    amountOverride: sanitizeOverride(l?.amountOverride),
  }));
}

export function sanitizeCharges(charges: any): DocCharge[] {
  if (!Array.isArray(charges)) return [];
  return charges.slice(0, 50).map((c: any) => ({ label: String(c?.label ?? 'Charge').slice(0, 200), amount: num(c?.amount) ?? 0, taxable: c?.taxable !== false, gstRate: num(c?.gstRate) }));
}

function sanitizeOverrides(o: any): Record<string, Override> {
  const out: Record<string, Override> = {};
  if (!o || typeof o !== 'object') return out;
  for (const [k, v] of Object.entries(o)) {
    if (!/^(tax\.\d+(\.\d+)?\.(taxable|cgst|sgst|igst)|roundOff|grandTotal)$/.test(k)) continue;
    const s = sanitizeOverride(v);
    if (s) out[k] = s;
  }
  return out;
}

const terms = (t: any) => (Array.isArray(t) ? t.map((x) => String(x ?? '').slice(0, 1000)).filter((x) => x.trim()).slice(0, 40) : []);
const party = (p: any) => ({ name: String(p?.name ?? '').slice(0, 300), address: str(p?.address, 1000), gstin: str(p?.gstin, 15)?.toUpperCase() ?? null, phone: str(p?.phone, 60), email: str(p?.email, 200) });
const signatory = (s: any, fallbackLabel: string) => ({ label: String(s?.label ?? fallbackLabel).slice(0, 120), name: str(s?.name, 120), designation: str(s?.designation, 120) });

/** Every PO/WO field is editable; only known fields with sane types are stored. */
export function sanitizeOrderContent(c: any, prev?: OrderContent): OrderContent {
  if (!c || typeof c !== 'object') throw fail.bad('The order content is missing.');
  return {
    title: String(c.title ?? prev?.title ?? 'PURCHASE ORDER').slice(0, 120),
    header: {
      orgName: String(c.header?.orgName ?? prev?.header?.orgName ?? '').slice(0, 300),
      trustLine: str(c.header?.trustLine, 300),
      address: str(c.header?.address, 1000),
      phones: str(c.header?.phones, 200),
      email: str(c.header?.email, 200),
      gstin: str(c.header?.gstin, 15),
    },
    vendor: party(c.vendor),
    referenceText: str(c.referenceText, 500),
    referenceDate: isoDate(c.referenceDate),
    indentNo: str(c.indentNo, 120),
    indentDate: isoDate(c.indentDate),
    indentHeading: str(c.indentHeading, 200),
    indentInstitution: str(c.indentInstitution, 200),
    indentDepartment: str(c.indentDepartment, 200),
    siteName: str(c.siteName, 200),
    billTo: c.billTo && typeof c.billTo === 'object'
      ? { name: str(c.billTo.name, 300), address: str(c.billTo.address, 1000), gstin: str(c.billTo.gstin, 15), sendBillsTo: str(c.billTo.sendBillsTo, 1000) }
      : null,
    deliverTo: str(c.deliverTo, 1000),
    subject: str(c.subject, 500),
    lines: sanitizeLines(c.lines),
    charges: sanitizeCharges(c.charges),
    supplyType: c.supplyType === 'INTER' ? 'INTER' : c.supplyType === 'INTRA' ? 'INTRA' : undefined,
    overrides: sanitizeOverrides(c.overrides),
    amountInWords: str(c.amountInWords, 500),
    roundToRupee: c.roundToRupee !== false,
    terms: terms(c.terms),
    period: str(c.period, 300),
    print: printChoices(c.print),
    // the report arrangement is set from the purchase-file panel, never by the editor's auto-save
    fileSections: prev?.fileSections ?? null,
    notes: str(c.notes, 3000),
    signatory: signatory(c.signatory, 'Authorised Signatory'),
    // the bill block always comes from the system, never from the client
    bill: prev?.bill ?? null,
    // set by the server (P&F term), never by the client
    pfAuto: prev?.pfAuto ?? null,
  };
}

/** The typed estimate header; null when nothing is filled in. */
export function estimateHeader(h: any): EntityQuotationContent['header'] {
  if (!h || typeof h !== 'object') return null;
  const out = {
    orgName: str(h.orgName, 200) ?? '',
    trustLine: str(h.trustLine, 300),
    address: str(h.address, 600),
    phones: str(h.phones, 200),
    email: str(h.email, 200),
    gstin: str(h.gstin, 20),
  };
  return Object.values(out).some((v) => v) ? out : null;
}

export function sanitizeQuotationContent(c: any, prev: EntityQuotationContent): EntityQuotationContent {
  if (!c || typeof c !== 'object') throw fail.bad('The quotation content is missing.');
  return {
    title: String(c.title ?? prev.title ?? 'QUOTATION').slice(0, 120),
    header: estimateHeader(c.header),
    to: party(c.to),
    sourceShop: c.sourceShop ? { name: String(c.sourceShop.name ?? '').slice(0, 300), address: str(c.sourceShop.address, 1000), gstin: str(c.sourceShop.gstin, 15)?.toUpperCase() ?? null } : null,
    includeGst: c.includeGst === true,
    ...(Number.isInteger(c.draftLayout) && c.draftLayout >= 0 && c.draftLayout < 50
      ? { draftLayout: c.draftLayout }
      : Number.isInteger(prev.draftLayout) && prev.draftLayout! >= 0 && prev.draftLayout! < 50
        ? { draftLayout: prev.draftLayout }
        : {}),
    ...(/^#[0-9a-f]{6}$/i.test(c.draftColor ?? '')
      ? { draftColor: c.draftColor.toLowerCase() }
      : /^#[0-9a-f]{6}$/i.test(prev.draftColor ?? '')
        ? { draftColor: prev.draftColor!.toLowerCase() }
        : {}),
    subject: str(c.subject, 500),
    referenceText: str(c.referenceText, 500),
    referenceDate: isoDate(c.referenceDate),
    siteName: str(c.siteName, 200),
    lines: sanitizeLines(c.lines),
    charges: sanitizeCharges(c.charges),
    supplyType: c.supplyType === 'INTER' ? 'INTER' : c.supplyType === 'INTRA' ? 'INTRA' : undefined,
    overrides: sanitizeOverrides(c.overrides),
    amountInWords: str(c.amountInWords, 500),
    roundToRupee: c.roundToRupee !== false,
    terms: terms(c.terms),
    validity: str(c.validity, 200),
    notes: str(c.notes, 3000),
    signatory: signatory(c.signatory, 'Authorised Signatory'),
    // how prices were set is recorded when the quotation is made and kept
    pricing: prev.pricing,
  };
}

/** Per-order PDF choices: only true/false for the known keys survive. */
export function printChoices(v: any): { gst?: boolean; totals?: boolean } | null {
  if (!v || typeof v !== 'object') return null;
  const out: { gst?: boolean; totals?: boolean } = {};
  for (const k of ['gst', 'totals'] as const) if (typeof v[k] === 'boolean') out[k] = v[k];
  return Object.keys(out).length ? out : null;
}

/** Order and visibility of the purchase-file sections: only known keys, each once; missing ones are added (shown) at the end. */
export function fileSections(v: unknown): FileSection[] | null {
  if (!Array.isArray(v)) return null;
  const seen = new Set<string>();
  const out: FileSection[] = [];
  for (const x of v) {
    const key = (x as any)?.key;
    if (!(FILE_SECTION_KEYS as readonly string[]).includes(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, show: (x as any)?.show !== false });
  }
  for (const key of FILE_SECTION_KEYS) if (!seen.has(key)) out.push({ key, show: true });
  return out;
}
