import { ExtractedBill } from '@pow/core';

/**
 * Learning loop (section 6): corrections staff make per vendor become hints.
 * - aliases: extracted vendor name -> corrected name (applied by rules automatically)
 * - fields: counts of "extracted -> corrected" per field, given to the AI step as context
 */
export interface VendorHints {
  aliases?: Record<string, string>;
  fixes?: { field: string; from: string | null; to: string | null; count: number }[];
  defaultUnit?: string;
}

export const vendorKeyOf = (bill: { header?: { vendorGstin?: string | null; vendorName?: string | null } }) =>
  bill.header?.vendorGstin?.toUpperCase() || (bill.header?.vendorName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || null;

export function applyHints(bill: ExtractedBill, hints: VendorHints | null | undefined): string[] {
  const applied: string[] = [];
  if (!hints) return applied;
  const name = bill.header.vendorName ?? '';
  const alias = hints.aliases?.[name.toLowerCase()];
  if (alias && alias !== name) {
    bill.header.vendorName = alias;
    bill.confidence['header.vendorName'] = Math.max(bill.confidence['header.vendorName'] ?? 0, 0.9);
    applied.push(`vendorName: "${name}" -> "${alias}" (learned)`);
  }
  if (hints.defaultUnit) {
    bill.lines.forEach((l, i) => {
      if (!l.unit) {
        l.unit = hints.defaultUnit!;
        bill.confidence[`lines.${i}.unit`] = 0.6;
      }
    });
  }
  return applied;
}

export function hintsForPrompt(hints: VendorHints | null | undefined): string | null {
  if (!hints?.fixes?.length && !hints?.aliases) return null;
  const lines: string[] = [];
  for (const [from, to] of Object.entries(hints.aliases ?? {})) lines.push(`- vendor name read as "${from}" is "${to}"`);
  for (const f of (hints.fixes ?? []).filter((x) => x.count >= 1).slice(0, 20)) {
    lines.push(`- ${f.field}: read as ${JSON.stringify(f.from)}, corrected to ${JSON.stringify(f.to)} (${f.count}x)`);
  }
  return lines.join('\n') || null;
}

/** Diff original extraction vs reviewed data. Returns field-level corrections. */
export function diffCorrections(orig: ExtractedBill, reviewed: ExtractedBill) {
  const out: { field: string; extracted: string | null; corrected: string | null }[] = [];
  const s = (v: unknown) => (v == null || v === '' ? null : String(v));
  for (const k of Object.keys({ ...orig.header, ...reviewed.header }) as (keyof ExtractedBill['header'])[]) {
    if (s(orig.header[k]) !== s(reviewed.header[k])) out.push({ field: `header.${k}`, extracted: s(orig.header[k]), corrected: s(reviewed.header[k]) });
  }
  const n = Math.max(orig.lines.length, reviewed.lines.length);
  for (let i = 0; i < n; i++) {
    const a: any = orig.lines[i] ?? {};
    const b: any = reviewed.lines[i] ?? {};
    for (const k of ['description', 'hsn', 'unit', 'qty', 'rate', 'discountPct', 'amount', 'gstRate']) {
      if (s(a[k]) !== s(b[k])) out.push({ field: `lines.${i}.${k}`, extracted: s(a[k]), corrected: s(b[k]) });
    }
  }
  for (const k of ['grandTotal', 'cgst', 'sgst', 'igst', 'roundOff'] as const) {
    if (s(orig.printed?.[k]) !== s(reviewed.printed?.[k])) out.push({ field: `printed.${k}`, extracted: s(orig.printed?.[k]), corrected: s(reviewed.printed?.[k]) });
  }
  return out;
}

export function mergeHints(hints: VendorHints, corrections: ReturnType<typeof diffCorrections>): VendorHints {
  const next: VendorHints = { aliases: { ...(hints.aliases ?? {}) }, fixes: [...(hints.fixes ?? [])], defaultUnit: hints.defaultUnit };
  for (const c of corrections) {
    if (c.field === 'header.vendorName' && c.extracted && c.corrected) next.aliases![c.extracted.toLowerCase()] = c.corrected;
    const generic = c.field.replace(/^lines\.\d+\./, 'lines.*.');
    const hit = next.fixes!.find((f) => f.field === generic && f.from === c.extracted && f.to === c.corrected);
    if (hit) hit.count++;
    else next.fixes!.push({ field: generic, from: c.extracted, to: c.corrected, count: 1 });
  }
  next.fixes = next.fixes!.sort((a, b) => b.count - a.count).slice(0, 50);
  return next;
}
