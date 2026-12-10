import * as fs from 'fs';
import { validateExtraction } from '@pow/core';
import { extractWithGemini } from '../src/extraction/ai';
(async () => {
  const file = process.argv[2];
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(file)]), require('path').basename(file));
  form.append('page', '1');
  form.append('dpi', '150');
  const r = await fetch('http://127.0.0.1:8090/render', { method: 'POST', body: form, headers: { 'x-extractor-token': process.env.EXTRACTOR_TOKEN ?? 'dev-extractor-token' } });
  if (!r.ok) throw new Error(`render ${r.status} ${await r.text()}`);
  const png = Buffer.from(await r.arrayBuffer());
  const t0 = Date.now();
  const out = await extractWithGemini([{ page: 1, png }], null);
  const g = validateExtraction(out.bill as any, { tolerance: 1 });
  console.log(JSON.stringify({ seconds: (Date.now() - t0) / 1000, model: out.model, tokens: [out.inputTokens, out.outputTokens], header: out.bill.header, lines: out.bill.lines.map((l: any) => [l.description, l.qty, l.unit, l.rate, l.amount, l.gstRate]), charges: out.bill.charges, printedTotal: out.bill.printed?.grandTotal, checkPassed: g.ok, problems: g.problems }, null, 1));
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
