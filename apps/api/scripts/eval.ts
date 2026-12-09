/* eslint-disable no-console */
/**
 * npm run eval — field-level accuracy of extraction against labelled fixtures.
 *
 * For every fixtures/expected/<file>.json:
 *   RULES : text layer / DOCX -> rules            (typed files only)
 *   OCR   : forced OCR -> rules                   (every PDF/image)
 *   AI    : Claude vision                          (only when ANTHROPIC_API_KEY is set and --ai is passed)
 *   PIPE  : the production RULES_THEN_AI decision  (which path each bill would end up on)
 *
 * Analyses are cached in fixtures/analyzed/ so runs are repeatable without the extractor service;
 * pass --refresh to re-analyse via EXTRACTOR_URL.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { BillScore, ExtractedBill, scoreBill, validateExtraction } from '@pow/core';
import { AnalyzeResult, parseDocument, RuleBill } from '../src/extraction/rules';

const ROOT = path.resolve(__dirname, '../../..');
const FIX = path.join(ROOT, 'fixtures');
const args = new Set(process.argv.slice(2));
const EXTRACTOR = process.env.EXTRACTOR_URL ?? 'http://localhost:8090';

interface Expected {
  file: string;
  kind: 'typed' | 'scan' | 'photo' | 'docx';
  layout: string;
  bills: ExtractedBill[];
}

// --ocr=google runs the OCR path with Google Vision (needs GOOGLE_VISION_API_KEY on the extractor); cached separately
const OCR_ENGINE = [...args].find((a) => a.startsWith('--ocr='))?.slice(6) ?? 'tesseract';

async function analyze(file: string, forceOcr: boolean): Promise<AnalyzeResult> {
  const engineTag = OCR_ENGINE === 'tesseract' ? '' : `.${OCR_ENGINE}`;
  const cache = path.join(FIX, 'analyzed', `${file}${forceOcr ? '.ocr' : ''}${engineTag}.json`);
  if (!args.has('--refresh') && fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8'));
  const buf = fs.readFileSync(path.join(FIX, 'files', file));
  const form = new FormData();
  form.append('file', new Blob([buf]), file);
  form.append('force_ocr', String(forceOcr));
  form.append('ocr_engine', OCR_ENGINE);
  const r = await fetch(`${EXTRACTOR}/analyze`, { method: 'POST', body: form, headers: { 'x-extractor-token': process.env.EXTRACTOR_TOKEN ?? '' } });
  if (!r.ok) throw new Error(`extractor ${r.status}: ${await r.text()}`);
  const json = (await r.json()) as AnalyzeResult;
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify(json));
  return json;
}

/** Pair extracted bills with expected bills by overlapping pages. */
function pair(expected: ExtractedBill[], actual: RuleBill[]) {
  return expected.map((e) => actual.find((a) => a.pages.some((p) => e.pages.includes(p))) ?? null);
}

interface Agg {
  header: [number, number];
  lines: [number, number];
  totals: [number, number];
  bills: number;
  gatePass: number;
  splitOk: number;
}
const agg = (): Agg => ({ header: [0, 0], lines: [0, 0], totals: [0, 0], bills: 0, gatePass: 0, splitOk: 0 });
const add = (a: Agg, s: BillScore, gate: boolean) => {
  a.header[0] += s.header.correct;
  a.header[1] += s.header.total;
  a.lines[0] += s.lines.correct;
  a.lines[1] += s.lines.total;
  a.totals[0] += s.totals.correct;
  a.totals[1] += s.totals.total;
  a.bills++;
  if (gate) a.gatePass++;
};
const pct = ([c, t]: [number, number]) => (t ? `${((100 * c) / t).toFixed(1)}%` : '—');

async function main() {
  const files = fs.readdirSync(path.join(FIX, 'expected')).filter((f) => f.endsWith('.json'));
  const report: any = { generatedAt: new Date().toISOString(), synthetic: true, files: [] as any[], paths: {} };
  const byPath: Record<string, Agg> = { RULES: agg(), OCR: agg() };
  const typedRules = agg();
  let pipeBills = 0;
  let needAi = 0;
  let mismatch = 0;

  for (const f of files) {
    const exp: Expected = JSON.parse(fs.readFileSync(path.join(FIX, 'expected', f), 'utf8'));
    const entry: any = { file: exp.file, layout: exp.layout, kind: exp.kind, runs: {} };
    const runs: [string, boolean][] = [];
    if (exp.kind === 'typed' || exp.kind === 'docx') runs.push(['RULES', false]);
    if (exp.kind !== 'docx') runs.push(['OCR', exp.kind !== 'typed' ? false : true]);
    for (const [p, force] of runs) {
      let analysed: AnalyzeResult;
      try {
        analysed = await analyze(exp.file, force);
      } catch (e: any) {
        entry.runs[p] = { error: e.message };
        continue;
      }
      if (OCR_ENGINE !== 'tesseract') {
        const notUsed = analysed.pages.filter((pg: any) => pg.source === 'ocr' && pg.engine !== 'google');
        if (notUsed.length) console.warn(`  ! ${exp.file}: Google Vision not used on ${notUsed.length} page(s): ${(notUsed[0] as any).fallbackReason ?? 'unknown'}`);
      }
      const bills = parseDocument(analysed);
      const paired = pair(exp.bills, bills);
      const run: any = { billsFound: bills.length, billsExpected: exp.bills.length, bills: [] };
      exp.bills.forEach((e, i) => {
        const a = paired[i];
        const s = scoreBill(e, a);
        const gate = a ? validateExtraction(a, { tolerance: 1 }) : null;
        add(byPath[p], s, !!gate?.ok);
        if (p === 'RULES') add(typedRules, s, !!gate?.ok);
        run.bills.push({
          pages: e.pages,
          gotPages: a?.pages,
          header: `${s.header.correct}/${s.header.total}`,
          lines: `${s.lines.correct}/${s.lines.total} (rows ${s.lines.countActual}/${s.lines.countExpected})`,
          totals: `${s.totals.correct}/${s.totals.total}`,
          gate: gate ? (gate.ok ? 'pass' : [...gate.missing, ...gate.problems].join('; ')) : 'no bill',
          misses: [...s.header.misses, ...s.lines.misses, ...s.totals.misses].slice(0, 12),
        });
      });
      if (bills.length === exp.bills.length && paired.every((a, i) => a && JSON.stringify(a.pages) === JSON.stringify(exp.bills[i].pages))) byPath[p].splitOk++;
      entry.runs[p] = run;
    }
    // Pipeline decision as production would run it (text layer first, OCR for scans/photos)
    const prodPath = exp.kind === 'typed' || exp.kind === 'docx' ? 'RULES' : 'OCR';
    const prodRun = entry.runs[prodPath];
    if (prodRun?.bills) {
      for (const b of prodRun.bills) {
        pipeBills++;
        if (b.gate !== 'pass') {
          needAi++;
          if (/differs/.test(b.gate)) mismatch++;
        }
      }
    }
    report.files.push(entry);
  }

  for (const [p, a] of Object.entries(byPath)) {
    report.paths[p] = { bills: a.bills, header: pct(a.header), lines: pct(a.lines), totals: pct(a.totals), gatePass: `${a.gatePass}/${a.bills}` };
  }
  report.typedBills = { header: pct(typedRules.header), lines: pct(typedRules.lines), targets: { header: '95%', lines: '90%' } };
  report.pipeline = {
    bills: pipeBills,
    shareNeedingAi: pipeBills ? `${((100 * needAi) / pipeBills).toFixed(1)}%` : '—',
    totalMismatchRate: pipeBills ? `${((100 * mismatch) / pipeBills).toFixed(1)}%` : '—',
  };
  report.paths.AI = process.env.ANTHROPIC_API_KEY && args.has('--ai') ? 'see pipeline eval' : 'skipped (set ANTHROPIC_API_KEY and pass --ai)';

  const out = path.join(ROOT, 'eval-report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log('\nExtraction eval (SYNTHETIC fixtures — add real labelled bills for a client-facing number)\n');
  console.table(report.paths.RULES ? Object.fromEntries(Object.entries(report.paths).filter(([, v]) => typeof v === 'object')) : {});
  console.log('Typed bills (rules path):', report.typedBills);
  console.log('Pipeline:', report.pipeline);
  for (const fEntry of report.files) {
    for (const [p, r] of Object.entries<any>(fEntry.runs)) {
      if (r.error) {
        console.log(`  ${fEntry.file} [${p}] ERROR ${r.error}`);
        continue;
      }
      console.log(`  ${fEntry.file} [${p}] bills ${r.billsFound}/${r.billsExpected}`);
      for (const b of r.bills) {
        console.log(`     pages ${b.pages.join(',')} -> ${b.gotPages?.join(',') ?? '-'}  header ${b.header}  lines ${b.lines}  totals ${b.totals}  gate: ${b.gate}`);
        if (args.has('--verbose')) for (const m of b.misses) console.log(`        ✗ ${m.field}: expected ${JSON.stringify(m.expected)} got ${JSON.stringify(m.actual)}`);
      }
    }
  }
  console.log(`\nFull report: ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
