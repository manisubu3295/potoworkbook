import { BillHeader, checkGstin, FieldBox, normalizeGstin, parseIndianDate } from '@pow/core';
import { Line, lineBox, wordsConfidence, wordsForValue } from './layout';

export interface HeaderResult {
  header: BillHeader;
  confidence: Record<string, number>;
  boxes: Record<string, FieldBox>;
  docKind: 'BILL' | 'QUOTATION' | 'WORK_ORDER' | 'PURCHASE_ORDER';
}

const TITLE_RE = /\b(tax\s+invoice|invoice|bill\s+of\s+supply|cash\s+bill|credit\s+bill|bill|quotation|estimate|proforma|purchase\s+order|work\s+order|delivery\s+challan)\b/i;
const STOP_WORDS = '(?:Date|Dt|Dated|Vehicle|Veh|Lorry|GSTIN|Phone|Ph|Mob|State|Place|E-?Way|Ack|IRN)';
const VALUE = `([A-Z0-9][A-Z0-9/\\-.#]*(?: (?!${STOP_WORDS}\\b)[A-Z0-9/\\-.#]+)*)`;
const BILLNO_RES = [
  new RegExp(`\\b(?:Invoice|Inv|Bill|Quotation|Quote|Estimate|Proforma|W\\.?O|P\\.?O|Work\\s*Order|Purchase\\s*Order|Cash\\s*Bill|Credit\\s*Bill)\\s*(?:No|Number|Num|#)\\.?\\s*[:\\-.=]{0,3}\\s*${VALUE}`, 'i'),
  // bare "No. 1011" / "Ref: 22" (not phone, account, vehicle, GST or ack numbers)
  new RegExp(`(?<!(?:cell|phone|mobile|ph|a\\/c|ac|account|gst|gstin|vehicle|lorry|ack|irn|pin|door|plot)\\.?\\s{0,2})\\b(?:No|Ref)\\.?\\s*[:\\-.]?\\s*${VALUE}`, 'i'),
];
const DATE_RES = [
  /\b(?:Invoice\s*Date|Bill\s*Date|Date|Dt|Dated)\s*\.?\s*[:\-]?\s*(\d{1,2}\s*[/.\-]\s*\d{1,2}\s*[/.\-]\s*\d{2,4}|\d{1,2}[\s\-./]*[A-Za-z]{3,9}[\s\-./,]*\d{2,4}|\d{4}-\d{2}-\d{2})/i,
];
const ANY_DATE = /(\d{1,2}\s*[/.\-]\s*\d{1,2}\s*[/.\-]\s*\d{2,4}|\d{1,2}[\s\-./]*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Za-z]*[\s\-./,]*\d{2,4})/i;
const GSTIN_TOKEN = /\b([0-9OIlSZ]{2}[A-Z0-9]{5}[0-9OIlSZBG]{4}[A-Z0-9][A-Z0-9][Z2][A-Z0-9])\b/g;
const VEHICLE_RE = /\b(?:Vehicle|Veh|Lorry|Truck)\s*(?:No|Number)?\.?\s*[:\-]?\s*([A-Z]{2}\s?\d{1,2}\s?[A-Z]{0,3}\s?\d{3,4})/i;
const VEHICLE_ANY = /\b(TN|KL|KA|AP|PY)\s?(\d{2})\s?([A-Z]{1,3})\s?(\d{3,4})\b/;
const IRN_RE = /\bIRN\s*[:\-]?\s*([a-f0-9]{64})\b/i;
const ACK_RE = /\bAck(?:nowledgement)?\.?\s*No\.?\s*[:\-]?\s*(\d{10,20})\b/i;
const PARTY_HINT = /\b(party|buyer|billed\s*to|bill\s*to|ship\s*to|consignee|customer|recipient|to\s*:)/i;
const KEYWORD_LINE = /\b(gstin|phone|ph\.?|mob|mobile|email|e-mail|cell|address|road|street|nagar|dist|pin|tax\s+invoice|invoice|quotation|estimate|original|duplicate|triplicate|state\s*code|website|www\.|bank|a\/c)\b/i;

const isLatin = (s: string) => {
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (!letters.length) return false;
  return letters.replace(/[^A-Za-z]/g, '').length / letters.length > 0.6;
};

export function detectDocKind(lines: Line[]): HeaderResult['docKind'] {
  const top = lines.slice(0, 25).map((l) => l.text).join('\n');
  if (/\bwork\s+order\b/i.test(top)) return 'WORK_ORDER';
  if (/\bpurchase\s+order\b/i.test(top)) return 'PURCHASE_ORDER';
  if (/\b(quotation|estimate|proforma)\b/i.test(top)) return 'QUOTATION';
  return 'BILL';
}

export function findBillNo(lines: Line[]): { value: string; line: Line } | null {
  for (const re of BILLNO_RES) {
    for (const line of lines) {
      const m = line.text.replace(/ {2,}/g, '  ').match(re);
      if (m) {
        // stop at a wide gap (next field on the same printed line)
        const value = m[1].split('  ')[0].trim().replace(/[.,:;]+$/, '');
        if (value.length >= 2 && /\d/.test(value)) return { value, line };
      }
    }
  }
  return null;
}

export function findGstins(lines: Line[]): { value: string; line: Line; party: boolean; valid: boolean }[] {
  const out: { value: string; line: Line; party: boolean; valid: boolean }[] = [];
  for (const [i, line] of lines.entries()) {
    const compact = line.text.replace(/(GSTIN|GST\s*No)\s*[:.\-]?\s*/gi, '$1 ').toUpperCase();
    for (const m of compact.matchAll(GSTIN_TOKEN)) {
      const value = normalizeGstin(m[1]) ?? m[1];
      const prev = lines[i - 1]?.text ?? '';
      const party = PARTY_HINT.test(line.text) || (/^\s*gstin/i.test(line.text) && PARTY_HINT.test(prev) && !/^\s*(gstin|phone)/i.test(prev));
      out.push({ value, line, party, valid: checkGstin(value).valid });
    }
  }
  return out;
}

/**
 * Header fields from the top of the bill's first page.
 * `topLines` should be the lines above the item table header.
 */
export function parseHeader(topLines: Line[], allFirstPage: Line[]): HeaderResult {
  const header: BillHeader = {};
  const confidence: Record<string, number> = {};
  const boxes: Record<string, FieldBox> = {};
  const docKind = detectDocKind(allFirstPage);
  const set = (key: keyof BillHeader, value: string | null | undefined, line: Line | null, conf: number, words = line?.words) => {
    if (value == null || value === '') return;
    (header as any)[key] = value;
    confidence[`header.${key}`] = Math.round(conf * 100) / 100;
    if (line && words?.length) boxes[`header.${key}`] = lineBox(line, words);
  };

  // Title
  const titleLine = topLines.find((l) => TITLE_RE.test(l.text) && l.text.length < 40);
  if (titleLine) header.docTitle = titleLine.text.trim();

  // Bill number
  const bn = findBillNo(allFirstPage);
  if (bn) set('billNo', bn.value, bn.line, wordsConfidence(bn.line.words) * 0.97, wordsForValue(bn.line, bn.value));

  // Bill date: labelled first, then any date near the bill number, then first date in header
  let dateFound = false;
  for (const line of allFirstPage.slice(0, 40)) {
    for (const re of DATE_RES) {
      const m = line.text.match(re);
      if (m) {
        const iso = parseIndianDate(m[1]);
        if (iso) {
          set('billDate', iso, line, wordsConfidence(line.words) * 0.97, wordsForValue(line, m[1]));
          dateFound = true;
          break;
        }
      }
    }
    if (dateFound) break;
  }
  if (!dateFound) {
    for (const line of topLines) {
      const m = line.text.match(ANY_DATE);
      const iso = m && parseIndianDate(m[1]);
      if (iso) {
        set('billDate', iso, line, 0.6, wordsForValue(line, m![1]));
        break;
      }
    }
  }

  // GSTINs: vendor = first non-party; party = labelled party/buyer
  const gstins = findGstins(allFirstPage);
  const vendorG = gstins.find((g) => !g.party) ?? null;
  const partyG = gstins.find((g) => g.party && g.value !== vendorG?.value) ?? null;
  if (vendorG) set('vendorGstin', vendorG.value, vendorG.line, vendorG.valid ? 0.97 : 0.4, wordsForValue(vendorG.line, vendorG.value.slice(0, 6)));
  if (partyG) set('partyGstin', partyG.value, partyG.line, partyG.valid ? 0.95 : 0.4);

  // Vehicle
  for (const line of allFirstPage.slice(0, 40)) {
    const m = line.text.match(VEHICLE_RE) ?? line.text.match(VEHICLE_ANY);
    if (m) {
      const v = (m.length > 2 && m[0].match(VEHICLE_ANY) && !VEHICLE_RE.test(line.text) ? m[0] : m[1]).replace(/\s+/g, ' ').trim();
      set('vehicleNo', v, line, VEHICLE_RE.test(line.text) ? 0.95 : 0.7);
      break;
    }
  }

  // e-invoice
  for (const line of allFirstPage) {
    const irn = line.text.replace(/\s/g, '').match(/IRN[:\-]?([a-f0-9]{64})/i) ?? line.text.match(IRN_RE);
    if (irn) set('irn', irn[1], line, 0.95);
    const ack = line.text.match(ACK_RE);
    if (ack) set('ackNo', ack[1], line, 0.95);
  }

  // Vendor name
  const vendor = findVendorName(topLines, allFirstPage, docKind);
  if (vendor) set('vendorName', vendor.value, vendor.line, vendor.conf);

  // Vendor address: lines right under the vendor name until GSTIN/phone/title
  if (vendor && docKind !== 'WORK_ORDER' && docKind !== 'PURCHASE_ORDER') {
    const idx = topLines.indexOf(vendor.line);
    const addr: string[] = [];
    for (const l of topLines.slice(idx + 1, idx + 5)) {
      if (/gstin|tax\s+invoice|invoice|quotation|bill/i.test(l.text)) break;
      if (/phone|mob|cell|email/i.test(l.text)) {
        const ph = l.text.match(/(?:phone|ph|mob(?:ile)?|cell)\.?\s*[:\-]?\s*([+\d][\d\s\-/,]{7,})/i);
        if (ph) set('vendorPhone', ph[1].trim(), l, 0.9);
        continue;
      }
      if (isLatin(l.text) || /\d{6}/.test(l.text)) addr.push(l.text.replace(/ {2,}.*/, '').trim());
    }
    if (addr.length) set('vendorAddress', addr.join(', '), null, 0.85);
  }

  // Billing name / address (Billed to)
  const btIdx = allFirstPage.findIndex((l) => /\b(billed\s*to|bill\s*to|buyer|m\/s\.?)\b/i.test(l.text));
  if (btIdx >= 0) {
    const after = allFirstPage[btIdx].text.replace(/.*?(billed\s*to|bill\s*to|buyer|m\/s\.?)\s*[:\-]?\s*/i, '').split('  ')[0].trim();
    const nameLine = after ? allFirstPage[btIdx] : allFirstPage[btIdx + 1];
    const name = after || nameLine?.text.split('  ')[0].trim();
    if (name) set('billingName', name, nameLine, 0.85);
    const addr: string[] = [];
    for (const l of allFirstPage.slice(btIdx + (after ? 1 : 2), btIdx + 5)) {
      if (/gstin|s\.?\s*no|description|particulars/i.test(l.text)) break;
      addr.push(l.text.split('  ')[0].trim());
    }
    if (addr.length) set('billingAddress', addr.join(', '), null, 0.8);
  }

  return { header, confidence, boxes, docKind };
}

function findVendorName(topLines: Line[], firstPage: Line[], docKind: HeaderResult['docKind']): { value: string; line: Line; conf: number } | null {
  // Client's own PO/WO documents (e.g. DOCX): the vendor is the "To:" party.
  if (docKind === 'WORK_ORDER' || docKind === 'PURCHASE_ORDER') {
    for (const line of firstPage) {
      const m = line.text.match(/^\s*(?:To|Vendor|Contractor|Supplier|M\/s\.?)\s*[:\-]\s*(?:M\/s\.?\s*)?(.+)$/i);
      if (m) {
        const name = m[1].split(/,| {2,}/)[0].trim();
        if (name.length > 2) return { value: name, line, conf: 0.85 };
      }
    }
  }
  const candidates = topLines
    .slice(0, 12)
    .filter((l) => l.y / l.pageHeight < 0.35 || l.source === 'docx')
    .filter((l) => /\p{L}{3,}/u.test(l.text))
    .filter((l) => !KEYWORD_LINE.test(l.text) || /\b(traders|hardwares?|stores?|agencies|enterprises?|electricals?|timbers?|depot|centre|center|steels?|works|company|co\.|movers)\b/i.test(l.text))
    .filter((l) => !/^\s*(to|from|date|no)\b/i.test(l.text));
  if (!candidates.length) return null;
  const maxH = Math.max(...candidates.map((c) => c.height));
  const big = candidates.filter((c) => c.height >= maxH * 0.8);
  // Prefer an English line among the largest ones (Tamil + English letterheads)
  let pick = big.find((c) => isLatin(c.text)) ?? big[0];
  if (!isLatin(pick.text)) {
    // Tamil letterhead with the English name printed just below it
    const i = candidates.indexOf(pick);
    const eng = candidates.slice(i + 1, i + 3).find((c) => isLatin(c.text) && c.height >= maxH * 0.6);
    if (eng) pick = eng;
  }
  let value = pick.text.split('  ')[0].trim().replace(/^(m\/s\.?\s*)/i, '');
  if (value.length < 3) return null;
  value = value.replace(/\s+/g, ' ');
  const conf = pick.source === 'docx' ? 0.7 : big.length === 1 ? 0.92 : 0.8;
  return { value, line: pick, conf: conf * Math.min(1, wordsConfidence(pick.words) + 0.05) };
}
