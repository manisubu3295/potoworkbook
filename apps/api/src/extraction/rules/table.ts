import { DocLine, FieldBox, parseAmount, round2 } from '@pow/core';
import { Line, lineBox, Word, wordsConfidence } from './layout';

export type ColKey = 'sno' | 'desc' | 'hsn' | 'qty' | 'unit' | 'rate' | 'disc' | 'gst' | 'amount' | 'paise';

interface Col {
  key: ColKey;
  x0: number;
  x1: number;
  text?: string;
}

const HEADER_PATTERNS: [ColKey, RegExp][] = [
  ['sno', /^(s\.?\s?no\.?|sl\.?\s?no\.?|sr\.?\s?no\.?|#|no\.?|s\.?n\.?)$/i],
  ['desc', /^(description|particulars|item|items|goods|material|materials|work|details|name)$/i],
  ['hsn', /^(hsn|sac|hsn\/sac|hsn\/\s?sac|hsn\s?code)$/i],
  ['qty', /^([qo0][tl]y\.?|qtv|quantity|qnty|nos\.?|days|c\.?u\.?m\.?|cft|c\.?f\.?t\.?)$/i],
  ['unit', /^(unit|uom|per|units)$/i],
  ['rate', /^(rate|price|unit\s?price|rate\/unit|rs\.?)$/i],
  ['disc', /^(d[il1]s[ce]\.?%?|discount|disc%)$/i],
  ['paise', /^(ps\.?|paise)$/i],
  ['gst', /^(gst%?|gst\s?%|tax%?|gst\s?rate|igst%?)$/i],
  ['amount', /^(amount|amt\.?|value|total|amount\(rs\.?\)|amount\s?rs\.?)$/i],
];

export const UNIT_WORDS = /^(nos?|no\.?s?|pcs|pc|kg|kgs|mtr|mtrs|m|ltr|ltrs|l|day|days|hr|hrs|hour|cft|sqft|sq\.?ft|bag|bags|box|set|sets|roll|rolls|bdl|bundle|ton|tons|mt|ls|l\.s\.?|lot|job|trip|trips|load|unit|each|ea|cum|rmt|rft)$/i;

const STOP_RE = /\b(sub\s*-?\s*total|total\s+taxable|taxable\s+value|grand\s+total|net\s+amount|cgst|sgst|igst|round\s*(?:ed)?\s*off|amount\s+in\s+words|rupees|continued|carried\s+forward|c\/f|total)\b/i;

/** Match a line against column header words. Returns columns if at least 3 known headers (incl. desc and amount or rate). */
export function detectHeader(line: Line): Col[] | null {
  const cols: Col[] = [];
  const ws = line.words;
  for (let i = 0; i < ws.length; i++) {
    // try 2-word headers first ("Unit Price", "S No", "HSN Code", "Description of Goods")
    const two = i + 1 < ws.length ? `${ws[i].text} ${ws[i + 1].text}` : '';
    let matched = false;
    for (const [key, re] of HEADER_PATTERNS) {
      if (two && re.test(two.replace(/[:]/g, ''))) {
        cols.push({ key, x0: ws[i].x0, x1: ws[i + 1].x1, text: two });
        i++;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    const t = ws[i].text.replace(/[:]/g, '');
    for (const [key, re] of HEADER_PATTERNS) {
      if (re.test(t)) {
        if (!cols.find((c) => c.key === key)) cols.push({ key, x0: ws[i].x0, x1: ws[i].x1, text: t });
        break;
      }
    }
  }
  // "Description of Goods" -> extend desc to cover trailing words that are not headers themselves
  const desc = cols.find((c) => c.key === 'desc');
  if (desc) {
    const after = ws.filter((w) => w.x0 > desc.x1 && w.x0 - desc.x1 < 60).sort((a, b) => a.x0 - b.x0);
    for (const w of after) {
      if (HEADER_PATTERNS.some(([, re]) => re.test(w.text))) break;
      if (w.x0 - desc.x1 > 20) break;
      desc.x1 = w.x1;
    }
  }
  // "Amount / Rs. Ps." stacked header: "Rs." under Amount is not a rate column
  const amt = cols.find((c) => c.key === 'amount');
  const rsIdx = cols.findIndex((c) => c.key === 'rate' && /^rs\.?$/i.test(c.text ?? '') && !!amt && c.x1 > amt.x0 - 40 && c.x0 < amt.x1 + 40);
  if (rsIdx >= 0) cols.splice(rsIdx, 1);
  const keys = cols.map((c) => c.key);
  const ok = keys.includes('desc') && (keys.includes('amount') || keys.includes('rate')) && keys.length >= 3;
  return ok ? cols.sort((a, b) => a.x0 - b.x0) : null;
}

interface Span {
  key: ColKey;
  from: number;
  to: number;
  numeric: boolean;
}

function spans(cols: Col[]): Span[] {
  return cols.map((c, i) => {
    const prev = cols[i - 1];
    const next = cols[i + 1];
    return {
      key: c.key,
      // a left-aligned text column (description) runs right up to the next header
      from: prev ? (prev.key === 'desc' ? c.x0 - 3 : (prev.x1 + c.x0) / 2) : -Infinity,
      to: next ? (c.key === 'desc' ? next.x0 - 3 : (c.x1 + next.x0) / 2) : Infinity,
      numeric: !['desc', 'unit'].includes(c.key),
    };
  });
}

function assign(words: Word[], sp: Span[]): Record<ColKey, Word[]> {
  const out = {} as Record<ColKey, Word[]>;
  let snoToDesc = false;
  for (const w of [...words].sort((a, b) => a.x0 - b.x0)) {
    const cx = (w.x0 + w.x1) / 2;
    let s = sp.find((x) => cx >= x.from && cx < x.to) ?? sp[sp.length - 1];
    const isNum = parseAmount(w.text) != null || /^\d+(\.\d+)?%$/.test(w.text);
    // A wide right-aligned number can spill left; if it lands in desc/unit but its right edge is in a numeric column, move it.
    if (isNum && !s.numeric) {
      const byRight = sp.find((x) => w.x1 >= x.from && w.x1 < x.to);
      if (byRight?.numeric && byRight.key !== 'sno') s = byRight;
    }
    // the serial column only holds serials; text printed under it ("No. of logs & Sizes" column) is description
    if (s.key === 'sno' && (snoToDesc || (out.sno?.length ?? 0) > 0 || !/^\d{1,3}[.)]?$/.test(w.text))) {
      s = sp.find((x) => x.key === 'desc') ?? s;
      snoToDesc = true;
    }
    (out[s.key] ??= []).push(w);
  }
  return out;
}

/** OCR number cleanup: table borders glued to digits, colon or comma read for the decimal point. */
export function ocrNumber(text: string): number | null {
  let t = text.replace(/[|\]\[}{"'`‘’“”_]/g, '').replace(/%$/, '').replace(/[,.]$/, '');
  t = t.replace(/(\d):(\d{2,3})$/, '$1.$2');
  if (/^\d{1,3}(,\d{2,3})*,\d{2}$/.test(t) && !/^\d{1,3}(,\d{2})*,\d{3}$/.test(t)) t = t.replace(/,(\d{2})$/, '.$1');
  return parseAmount(t);
}

const num = (ws?: Word[]) => {
  if (!ws?.length) return null;
  const vals = ws.map((w) => ocrNumber(w.text)).filter((v): v is number => v != null && v >= 0);
  // several numbers in one cell (rows merged, totals spilling): the right-most is the cell value
  if (vals.length > 1) return vals[vals.length - 1];
  const joined = ocrNumber(ws.map((w) => w.text).join(''));
  if (joined != null && joined >= 0) return joined;
  return vals[0] ?? null;
};

const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);

/**
 * Column positions drift on scans. When qty x rate does not give the amount, look for the pair of numbers
 * on the row that does (qty may be printed with 3 decimals, discount may apply).
 */
export function repairByArithmetic(nums: number[], line: { qty?: number | null; rate?: number | null; amount?: number | null; discountPct?: number | null }) {
  const amount = line.amount;
  if (amount == null || amount === 0) return false;
  const d = line.discountPct ?? 0;
  const ok = (q: number, r: number) => near(q * r * (1 - d / 100), amount);
  if (line.qty != null && line.rate != null && ok(line.qty, line.rate)) return false;
  const cands = nums.filter((n) => n > 0 && n !== amount);
  for (let i = 0; i < cands.length; i++) {
    for (let j = 0; j < cands.length; j++) {
      if (i === j) continue;
      for (const q of [cands[i], cands[i] / 1000]) {
        if (ok(q, cands[j])) {
          line.qty = Math.round(q * 1000) / 1000;
          line.rate = cands[j];
          return true;
        }
      }
    }
  }
  if (line.rate && line.qty == null) {
    const q = amount / line.rate / (1 - d / 100);
    if (Math.abs(q * 1000 - Math.round(q * 1000)) < 0.01) {
      line.qty = Math.round(q * 1000) / 1000;
      return true;
    }
  }
  return false;
}

const INLINE_QR = /^(\d+(?:\.\d+)?)\s*[x×X*]\s*(\d+(?:\.\d+)?)$/;
const PER_RATE = /^(\d+(?:\.\d+)?)\s*\/\s*([A-Za-z][A-Za-z .]*)$/;
const SERIAL_PREFIX = /^["'‘“|\]\[\s]*(\d{1,3})\s*[|\])}.:]?\s+(?=\S)/;
const hasLetters = (s: string) => (s.match(/[A-Za-z\u0B80-\u0BFF]/g) ?? []).length >= 2;

export interface TableResult {
  lines: DocLine[];
  confidence: Record<string, number>;
  boxes: Record<string, FieldBox>;
  /** index of the first line after the table on the last page */
  endLine: Line | null;
  headerLine: Line | null;
}

/**
 * Parse item rows from one or more pages. `pagesLines` are the bill's pages in order.
 * Each page must have its own header row (repeated headers on continuation pages are normal).
 */
export function parseTable(pagesLines: Line[][]): TableResult {
  const lines: DocLine[] = [];
  const confidence: Record<string, number> = {};
  const boxes: Record<string, FieldBox> = {};
  let endLine: Line | null = null;
  let headerLine: Line | null = null;
  let lastCols: Col[] | null = null;

  for (let pageLines of pagesLines) {
    let cols: Col[] | null = null;
    let start = -1;
    // single-line header first; headers printed over two or three lines ("No. of logs & / Sizes") only if none
    for (let i = 0; i < pageLines.length && !cols; i++) {
      const c = detectHeader(pageLines[i]);
      if (c) {
        cols = c;
        start = i + 1;
        headerLine ??= pageLines[i];
      }
    }
    const hasHeaderWord = (l: Line) => l.words.some((w) => HEADER_PATTERNS.some(([, re]) => re.test(w.text.replace(/[:]/g, ''))));
    for (let i = 0; i < pageLines.length && !cols; i++) {
      for (let n = 2; n <= 3 && i + n <= pageLines.length; n++) {
        const group = pageLines.slice(i, i + n);
        if (group[n - 1].y - group[0].y > group[0].height * 3.2 * (n - 1)) break;
        if (!group.every(hasHeaderWord)) break;
        const merged: Line = { ...group[0], words: group.flatMap((g) => g.words).sort((a, b) => a.x0 - b.x0), text: group.map((g) => g.text).join('  ') };
        const c = detectHeader(merged);
        if (c) {
          cols = c;
          start = i + n;
          headerLine ??= group[0];
          break;
        }
      }
    }
    if (!cols && lastCols) {
      // continuation page without a header row: reuse the previous page's columns
      cols = lastCols;
      start = 0;
    }
    if (!cols) continue;
    lastCols = cols;
    // rows printed a little off the baseline split into two lines ("21 AS APEX FLOOR 320890 18%" / "3.000 1655.08 4965.25"):
    // merge a line into the one above when they are closer than a line height and their words do not overlap
    pageLines = pageLines.slice();
    for (let i = Math.max(start, 0); i + 1 < pageLines.length; i++) {
      const a = pageLines[i];
      const b = pageLines[i + 1];
      const h = Math.min(a.height, b.height) || a.height;
      const overlaps = b.words.some((w) => a.words.some((v) => w.x0 < v.x1 - 1 && v.x0 < w.x1 - 1));
      if (b.y - a.y < Math.max(a.height, b.height) * 0.95 && b.y - a.y < h * 1.3 && !overlaps) {
        const words = [...a.words, ...b.words].sort((x, y) => x.x0 - y.x0);
        pageLines.splice(i, 2, { ...a, words, text: words.map((w) => w.text).join('  ') });
        i--;
      }
    }
    const sp = spans(cols);
    const hasCol = (k: ColKey) => cols!.some((c) => c.key === k);
    let lastRowY = -Infinity;
    let title = null as { text: string; qty: number | null; unit: string | null } | null;
    let lastQty: { qty: number; unit: string | null; title: string } | null = null;
    for (let i = start; i < pageLines.length; i++) {
      const line = pageLines[i];
      if (STOP_RE.test(line.text) && !/^\s*\d+\s/.test(line.text.replace(/total/i, ''))) {
        endLine = line;
        break;
      }
      const a = assign(line.words, sp);
      let amount = num(a.amount);
      const paise = (a.paise ?? []).map((w) => w.text).join('');
      if (amount != null && /^\d{2}$/.test(paise)) amount = round2(amount + Number(paise) / 100);
      let qty = num(a.qty);
      let rate = num(a.rate);
      let descText = (a.desc ?? []).map((w) => w.text).join(' ').trim();
      let serial = (a.sno ?? []).map((w) => w.text).join('').replace(/[^\w]/g, '');
      const sm = descText.match(SERIAL_PREFIX);
      if (sm) {
        serial ||= sm[1];
        descText = descText.slice(sm[0].length).trim();
      }
      descText = descText.replace(/^[|\][;:'"`‘“,.\-\s]+/, '').replace(/[|\][\s]+$/, '');
      // "90 / Sawing": the leading number can fall into the serial column
      if (/^\/\s*[A-Za-z]/.test(descText) && /^\d+(\.\d+)?$/.test(serial)) {
        descText = `${serial} ${descText}`;
        serial = '';
      }
      let unitText: string | null = null;
      // timber style: "195.5 x 400" under a title line "Mango Tree   195.5 cft"
      const qr = descText.match(INLINE_QR);
      const per = descText.match(PER_RATE);
      if (qr && amount != null) {
        qty = Number(qr[1]);
        rate = Number(qr[2]);
        const cur = title as { text: string; unit: string | null } | null;
        const t: string | null = cur?.text ?? null;
        unitText = cur?.unit ?? null;
        descText = t ? `${t} (${qr[1]} x ${qr[2]})` : `${qr[1]} x ${qr[2]}`;
        lastQty = { qty, unit: unitText, title: t ?? '' };
      } else if (per && amount != null && lastQty) {
        // "90 / Sawing": rate per unit of the log above
        const r = Number(per[1]);
        if (near(r * lastQty.qty, amount)) {
          qty = lastQty.qty;
          rate = r;
          unitText = lastQty.unit;
        }
        descText = `${per[2].trim()}${lastQty.title ? ` - ${lastQty.title}` : ''} @ ${per[1]}/${(lastQty.unit ?? 'unit').toLowerCase()}`;
      }
      const isItem = amount != null || (qty != null && rate != null);
      if (!isItem) {
        const measure = [...(a.qty ?? []), ...(a.unit ?? [])];
        if (descText && hasLetters(descText) && (qty != null || measure.some((w) => UNIT_WORDS.test(w.text)))) {
          // a title row with a measure but no amount ("Mango Tree  195.5 cft")
          const u = measure.find((w) => UNIT_WORDS.test(w.text.replace(/[^a-z.]/gi, '')));
          title = { text: descText, qty, unit: u ? u.text.replace(/[^a-z.]/gi, '').toUpperCase() : null };
          continue;
        }
        // wrapped description line: append to the previous item if close below it
        if (descText && hasLetters(descText) && lines.length && line.y - lastRowY < line.height * 2.6 && !(a.qty || a.rate || a.amount)) {
          const prev = lines[lines.length - 1];
          prev.description = `${prev.description} ${descText}`.trim();
        }
        continue;
      }
      if (!hasLetters(descText)) {
        // a row of numbers only: the items total ("55.00  5283.05") ends the table; anything else is noise
        const running = lines.reduce((t, l) => t + (l.amount ?? 0), 0);
        if (lines.length && amount != null && near(amount, running)) {
          endLine = line;
          break;
        }
        if (!qr) continue;
      }
      const idx = lines.length;
      const unitWords = a.unit ?? [];
      let unit = unitText ?? (unitWords.map((w) => w.text).join(' ').trim() || null);
      // unit glued to qty ("12 Nos") or in desc tail
      if (!unit && a.qty?.length) {
        const u = a.qty.find((w) => UNIT_WORDS.test(w.text));
        if (u) unit = u.text;
      }
      if (unit && !UNIT_WORDS.test(unit.replace(/[^a-z.]/gi, ''))) unit = null;
      const discount = num(a.disc);
      const gst = num(a.gst);
      const hsnText = (a.hsn ?? []).map((w) => w.text).join('').replace(/[^\d]/g, '');
      const doc: DocLine = {
        serial: serial || String(idx + 1),
        description: descText,
        hsn: hsnText || null,
        unit: unit ? unit.toUpperCase().replace(/\.$/, '') : null,
        qty: qty,
        rate: rate,
        discountPct: discount,
        amount: amount ?? (qty != null && rate != null ? round2(qty * rate * (1 - (discount ?? 0) / 100)) : null),
        gstRate: hasCol('gst') ? gst : null,
        kind: classifyLine(descText, unit),
      };
      if (!qr && !per) {
        const nums = [...(a.qty ?? []), ...(a.rate ?? []), ...(a.unit ?? []), ...(a.disc ?? [])].map((w) => ocrNumber(w.text)).filter((n): n is number => n != null);
        repairByArithmetic(nums, doc);
      }
      lines.push(doc);
      lastRowY = line.y;
      title = null;
      const c = wordsConfidence(line.words);
      for (const k of ['description', 'hsn', 'unit', 'qty', 'rate', 'amount'] as const) confidence[`lines.${idx}.${k}`] = Math.round(c * 100) / 100;
      const cellBox = (ws?: Word[]) => (ws?.length ? lineBox(line, ws) : undefined);
      const put = (k: string, ws?: Word[]) => {
        const b = cellBox(ws);
        if (b) boxes[`lines.${idx}.${k}`] = b;
      };
      put('description', a.desc);
      put('qty', a.qty);
      put('rate', a.rate);
      put('amount', a.amount);
      put('hsn', a.hsn);
      put('unit', a.unit);
    }
  }
  return { lines, confidence, boxes, endLine, headerLine };
}

export function classifyLine(desc: string, unit: string | null): DocLine['kind'] {
  const d = desc.toLowerCase();
  if (/\bbatt?a\b/.test(d)) return 'OPERATOR_BATTA';
  if (/\b(jcb|hitachi|excavator|crane|roller|tractor|tipper|machine|mixer|vibrator)\b/.test(d) && /\b(hire|rent|hiring)\b/.test(d)) return 'MACHINE_HIRE';
  if (/\b(transport|transportation|freight|lorry|cartage|delivery)\b/.test(d)) return 'TRANSPORT';
  if (/\b(labour|labor|hamali|loading|unloading|mason|helper)\b/.test(d)) return 'LABOUR';
  if (/lump\s*sum|\bl\.?s\.?\b/.test(d) || (unit && /^l\.?s\.?$/i.test(unit))) return 'LUMP_SUM';
  return 'ITEM';
}
