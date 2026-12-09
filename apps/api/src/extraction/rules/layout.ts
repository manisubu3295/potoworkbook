/** Words -> lines. Shared by text-layer PDFs, OCR output and DOCX. */

export interface Word {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  conf?: number;
}

export interface Page {
  page: number;
  width: number;
  height: number;
  source: 'text' | 'ocr' | 'docx';
  words: Word[];
  ocrConfidence?: number;
}

export interface AnalyzeResult {
  kind: 'pdf_text' | 'pdf_scan' | 'pdf_mixed' | 'image' | 'docx' | 'unknown';
  pageCount: number;
  pages: Page[];
  ms?: number;
}

export interface Line {
  page: number;
  y: number;
  words: Word[];
  /** words joined by one space; gaps wider than ~2 characters become two spaces */
  text: string;
  height: number;
  pageWidth: number;
  pageHeight: number;
  source: Page['source'];
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function buildLines(page: Page): Line[] {
  // strip zero-width joiners (common in Tamil OCR output)
  const words = page.words.map((w) => ({ ...w, text: w.text.replace(/[\u200B-\u200D\uFEFF]/g, '') })).filter((w) => w.text.trim());
  if (!words.length) return [];
  const h = median(words.map((w) => w.y1 - w.y0)) || 10;
  const sorted = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const groups: Word[][] = [];
  let current: Word[] = [];
  let currentY = -Infinity;
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    if (current.length && Math.abs(cy - currentY) > h * 0.55) {
      groups.push(current);
      current = [];
    }
    current.push(w);
    currentY = current.reduce((s, x) => s + (x.y0 + x.y1) / 2, 0) / current.length;
  }
  if (current.length) groups.push(current);

  return groups.map((g) => {
    const ws = g.sort((a, b) => a.x0 - b.x0);
    const charW = median(ws.map((w) => (w.x1 - w.x0) / Math.max(1, w.text.length))) || 5;
    let text = '';
    ws.forEach((w, i) => {
      if (i > 0) {
        const gap = w.x0 - ws[i - 1].x1;
        text += gap > charW * 2.2 ? '  ' : ' ';
      }
      text += w.text;
    });
    return {
      page: page.page,
      y: ws.reduce((s, w) => s + (w.y0 + w.y1) / 2, 0) / ws.length,
      words: ws,
      text,
      height: median(ws.map((w) => w.y1 - w.y0)),
      pageWidth: page.width,
      pageHeight: page.height,
      source: page.source,
    };
  });
}

export function lineBox(line: Line, words: Word[] = line.words) {
  const x0 = Math.min(...words.map((w) => w.x0));
  const y0 = Math.min(...words.map((w) => w.y0));
  const x1 = Math.max(...words.map((w) => w.x1));
  const y1 = Math.max(...words.map((w) => w.y1));
  return {
    page: line.page,
    x0: x0 / line.pageWidth,
    y0: y0 / line.pageHeight,
    x1: x1 / line.pageWidth,
    y1: y1 / line.pageHeight,
  };
}

export function wordsConfidence(words: Word[]): number {
  if (!words.length) return 0;
  return words.reduce((s, w) => s + (w.conf ?? 0.95), 0) / words.length;
}

/** Find the words in a line that make up a matched substring (approximate, by token overlap). */
export function wordsForValue(line: Line, value: string): Word[] {
  const tokens = value.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  for (let i = 0; i < line.words.length; i++) {
    if (line.words[i].text.includes(tokens[0]) || tokens[0].includes(line.words[i].text)) {
      return line.words.slice(i, i + tokens.length);
    }
  }
  return [];
}
