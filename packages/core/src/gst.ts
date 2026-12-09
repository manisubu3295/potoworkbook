/** GST helpers: state codes, GSTIN format + checksum, supply type. */

export const GST_STATE_CODES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
  '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
  '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
  '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
  '97': 'Other Territory',
};

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Compute the 15th (checksum) character for the first 14 chars of a GSTIN. */
export function gstinChecksumChar(first14: string): string {
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARSET.indexOf(first14[i]);
    if (v < 0) return '?';
    const product = v * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET[(36 - (total % 36)) % 36];
}

export interface GstinCheck {
  valid: boolean;
  formatOk: boolean;
  checksumOk: boolean;
  stateCode?: string;
  stateName?: string;
}

export function checkGstin(raw: string | null | undefined): GstinCheck {
  const g = normalizeGstin(raw);
  if (!g) return { valid: false, formatOk: false, checksumOk: false };
  const formatOk = GSTIN_REGEX.test(g);
  const checksumOk = formatOk && gstinChecksumChar(g.slice(0, 14)) === g[14];
  const stateCode = g.slice(0, 2);
  return {
    valid: formatOk && checksumOk && !!GST_STATE_CODES[stateCode],
    formatOk,
    checksumOk,
    stateCode,
    stateName: GST_STATE_CODES[stateCode],
  };
}

/** Upper-case, strip spaces, and fix common OCR confusions in positions that must be digits/letters. */
export function normalizeGstin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let g = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (g.length !== 15) return g || null;
  const chars = g.split('');
  const digitPos = [0, 1, 7, 8, 9, 10];
  const letterPos = [2, 3, 4, 5, 6, 11];
  const toDigit: Record<string, string> = { O: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6' };
  const toLetter: Record<string, string> = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '8': 'B', '6': 'G' };
  for (const p of digitPos) if (toDigit[chars[p]]) chars[p] = toDigit[chars[p]];
  for (const p of letterPos) if (toLetter[chars[p]]) chars[p] = toLetter[chars[p]];
  if (chars[13] === '2') chars[13] = 'Z';
  g = chars.join('');
  if (gstinChecksumChar(g.slice(0, 14)) === g[14]) return g;
  // OCR confuses look-alike letters (O/Q/D/0, B/8, S/5...): try one swap that makes the check digit valid
  const alike: Record<string, string[]> = { O: ['Q', 'D', '0'], Q: ['O', '0'], D: ['O', '0'], '0': ['O', 'Q', 'D'], B: ['8'], '8': ['B'], S: ['5'], '5': ['S'], I: ['1', 'L'], '1': ['I', 'L'], Z: ['2'], '2': ['Z'], G: ['6'], '6': ['G'] };
  for (let p = 0; p < 15; p++) {
    for (const alt of alike[g[p]] ?? []) {
      const tryG = g.slice(0, p) + alt + g.slice(p + 1);
      if (GSTIN_REGEX.test(tryG) && gstinChecksumChar(tryG.slice(0, 14)) === tryG[14]) return tryG;
    }
  }
  return g;
}

export function stateCodeFromGstin(gstin: string | null | undefined): string | null {
  const g = normalizeGstin(gstin);
  if (!g || g.length < 2 || !/^\d{2}/.test(g)) return null;
  return g.slice(0, 2);
}

export type SupplyType = 'INTRA' | 'INTER';

/**
 * Intra-state when vendor state equals the place of supply (site state).
 * Vendor state comes from the vendor GSTIN first; falls back to the stored vendor state code.
 * Unknown vendor state is treated as intra-state (local purchase is the common case).
 */
export function supplyTypeFor(opts: {
  vendorGstin?: string | null;
  vendorStateCode?: string | null;
  supplyStateCode?: string | null;
}): SupplyType {
  const vendorState = stateCodeFromGstin(opts.vendorGstin) ?? opts.vendorStateCode ?? null;
  const supply = opts.supplyStateCode ?? null;
  if (!vendorState || !supply) return 'INTRA';
  return vendorState === supply ? 'INTRA' : 'INTER';
}

export const STANDARD_GST_RATES = [0, 5, 12, 18, 28];
