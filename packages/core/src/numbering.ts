/** Document numbering: financial year, period keys and pattern formatting. */

export type DocType = 'PO' | 'WO' | 'EST';
export type ResetPeriod = 'NEVER' | 'YEARLY' | 'MONTHLY';
export type Separator = '/' | '-' | '';

export const DEFAULT_PATTERNS: Record<DocType, string> = {
  PO: '{ENTITY}{DISTRICT}/{FY}/{SEQ}',
  WO: '{ENTITY}{DISTRICT}/WO/{FY}/{SEQ}',
  EST: '{ENTITY}{DISTRICT}/EST/{FY}/{SEQ}',
};

const ALLOWED_TOKENS = ['ENTITY', 'DISTRICT', 'TYPE', 'FY', 'YYYY', 'YY', 'MM', 'SEQ', 'SEP'];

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

export function draftRef(id: number): string {
  return `DRAFT-${String(id).padStart(4, '0')}`;
}
