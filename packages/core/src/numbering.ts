/** Document numbering: financial year, period keys and pattern formatting. */

export type DocType = 'PO' | 'WO' | 'EST';
export type ResetPeriod = 'NEVER' | 'YEARLY' | 'MONTHLY';
export type Separator = '/' | '-' | '';

export const DEFAULT_PATTERNS: Record<DocType, string> = {
  PO: '{ENTITY}{DISTRICT}/{FY}/{SEQ}',
  WO: '{ENTITY}{DISTRICT}/WO/{FY}/{SEQ}',
  EST: '{ENTITY}{DISTRICT}/EST/{FY}/{SEQ}',
};

const ALLOWED_TOKENS = ['ENTITY', 'SITE', 'DISTRICT', 'TYPE', 'FY', 'YYYY', 'YY', 'MM', 'SEQ', 'SEP'];

/** Indian financial year (April to March) as "26-27" for any date from 1 Apr 2026 to 31 Mar 2027. */
export function financialYear(date: Date): { start: number; label: string } {
  const y = date.getFullYear();
  const start = date.getMonth() >= 3 ? y : y - 1;
  const a = String(start % 100).padStart(2, '0');
  const b = String((start + 1) % 100).padStart(2, '0');
  return { start, label: `${a}-${b}` };
}

/** The key identifying one sequence period. */
export function periodKey(reset: ResetPeriod, date: Date): string {
  switch (reset) {
    case 'NEVER':
      return 'ALL';
    case 'MONTHLY':
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    case 'YEARLY':
    default:
      return `FY${financialYear(date).label}`;
  }
}

export interface FormatOptions {
  pattern: string;
  entityCode: string;
  districtCode: string;
  /** the site's own code, for {SITE}; falls back to the district code */
  siteCode?: string | null;
  docType: DocType;
  seq: number;
  padWidth: number;
  date: Date;
  separator?: Separator;
}

export function validatePattern(pattern: string): string[] {
  const errors: string[] = [];
  const tokens = [...pattern.matchAll(/\{([A-Z]+)\}/g)].map((m) => m[1]);
  for (const t of tokens) if (!ALLOWED_TOKENS.includes(t)) errors.push(`Unknown token {${t}}`);
  if (!tokens.includes('SEQ')) errors.push('Pattern must contain {SEQ}');
  if (/[{}]/.test(pattern.replace(/\{[A-Z]+\}/g, ''))) errors.push('Unbalanced braces');
  return errors;
}

export function formatDocNumber(o: FormatOptions): string {
  const fy = financialYear(o.date).label;
  const map: Record<string, string> = {
    ENTITY: o.entityCode,
    DISTRICT: o.districtCode,
    SITE: o.siteCode || o.districtCode,
    TYPE: o.docType,
    FY: fy,
    YYYY: String(o.date.getFullYear()),
    YY: String(o.date.getFullYear() % 100).padStart(2, '0'),
    MM: String(o.date.getMonth() + 1).padStart(2, '0'),
    SEQ: String(o.seq).padStart(Math.max(1, o.padWidth), '0'),
    SEP: o.separator ?? '/',
  };
  return o.pattern.replace(/\{([A-Z]+)\}/g, (_, t: string) => map[t] ?? '');
}

/** "AVKK/26-27/0001" + revision 2 -> "AVKK/26-27/0001-R2" */
export function withRevision(number: string, revision: number): string {
  return revision > 0 ? `${number}-R${revision}` : number;
}

/** True when numbers of this pattern run per site. */
export const patternUsesSite = (pattern: string) => pattern.includes('{SITE}');

/** A site code: 2 or 3 letters (A-Z), stored upper-case. */
export function normalizeSiteCode(v: unknown): string | null {
  const s = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{2,3}$/.test(s) ? s : null;
}

export function draftRef(id: number): string {
  return `DRAFT-${String(id).padStart(4, '0')}`;
}

/** "26-27" for the financial year starting 1 April 2026. */
export const fyLabel = (startYear: number) => `${String(startYear % 100).padStart(2, '0')}-${String((startYear + 1) % 100).padStart(2, '0')}`;

/** Parse "26-27" or "2026-27" or "2026-2027" to the start year (2026). */
export function fyStart(label: string): number | null {
  const m = label.trim().match(/^(\d{2}|\d{4})\s*-\s*(\d{2}|\d{4})$/);
  if (!m) return null;
  const a = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
  const b = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  return b === a + 1 ? a : null;
}

/** Calendar range of a financial year (1 April to 31 March), ISO dates inclusive. */
export function fyRange(startYear: number): { from: string; to: string } {
  return { from: `${startYear}-04-01`, to: `${startYear + 1}-03-31` };
}

/** Financial years offered on the year picker: `span` years from `firstStart`. */
export function fyOptions(firstStart: number, span: number): { start: number; label: string }[] {
  return Array.from({ length: Math.max(1, span) }, (_, i) => ({ start: firstStart + i, label: fyLabel(firstStart + i) }));
}
