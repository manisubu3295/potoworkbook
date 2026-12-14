/**
 * "PACKING & FORWARDING : Included" when an order carries a freight / L & F / loading / packing /
 * transport charge. The keywords are a master an admin edits; this file only matches and sets the term.
 */

export const DEFAULT_PF_KEYWORDS = [
  'freight charge',
  'freight',
  'L & F',
  'loading charge',
  'packing charge',
  'packing & forwarding',
  'P & F',
  'transportation',
  'transport charge',
  'transport',
  'loading & unloading',
  'cartage',
];

/** Lower case, "&" as "and", punctuation as spaces, plural "s" dropped: "L&F Charges" -> "l and f charge". */
export function pfNormalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))
    .join(' ');
}

/** Clean, de-duplicated keyword list (blank entries dropped, at most 100). */
export function cleanPfKeywords(list: unknown): string[] {
  if (!Array.isArray(list)) return [...DEFAULT_PF_KEYWORDS];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of list) {
    const text = String(k ?? '').trim().slice(0, 60);
    const key = pfNormalize(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out.slice(0, 100);
}

/** The first keyword found as whole words in the text, or null. */
export function matchPfKeyword(text: string | null | undefined, keywords: string[]): string | null {
  const t = ` ${pfNormalize(text ?? '')} `;
  if (t.trim() === '') return null;
  for (const k of keywords) {
    const n = pfNormalize(k);
    if (n && t.includes(` ${n} `)) return k;
  }
  return null;
}

interface PfContent {
  lines?: { description?: string | null }[];
  charges?: { label?: string | null }[];
  terms?: string[];
  /** 'auto': the app set "Included"; 'manual': someone changed it by hand afterwards, never touch again */
  pfAuto?: 'auto' | 'manual' | null;
}

const PF_TERM = /^\s*packing\s*(?:&|and)\s*forwarding\s*:/i;

/** Which charge or line made the order "P&F included", if any. */
export function pfReason(c: PfContent, keywords: string[]): string | null {
  for (const ch of c.charges ?? []) if (matchPfKeyword(ch.label, keywords)) return ch.label ?? null;
  for (const l of c.lines ?? []) if (matchPfKeyword(l.description, keywords)) return l.description ?? null;
  return null;
}

/**
 * Set the PACKING & FORWARDING term from the order's charges. Changes the content in place and
 * returns true when it changed. Only flips the template default ("Excluded" or blank) to "Included",
 * and back again only if the app itself set it; a value typed by hand is left alone for good.
 */
export function applyPfTerm(c: PfContent, keywords: string[]): boolean {
  const terms = c.terms ?? [];
  const i = terms.findIndex((t) => PF_TERM.test(t));
  if (i < 0 || c.pfAuto === 'manual') return false;
  const label = terms[i].slice(0, terms[i].indexOf(':')).trimEnd();
  const value = terms[i].slice(terms[i].indexOf(':') + 1).trim();
  if (c.pfAuto === 'auto' && !/^included$/i.test(value)) {
    // someone changed what the app set: theirs from now on
    c.pfAuto = 'manual';
    return true;
  }
  const included = !!pfReason(c, keywords);
  if (included && !c.pfAuto && (value === '' || /^excluded$/i.test(value))) {
    terms[i] = `${label} : Included`;
    c.terms = terms;
    c.pfAuto = 'auto';
    return true;
  }
  if (!included && c.pfAuto === 'auto') {
    terms[i] = `${label} : Excluded`;
    c.terms = terms;
    c.pfAuto = null;
    return true;
  }
  return false;
}
