import * as fs from 'fs';
import * as path from 'path';
import { validateExtraction } from '@pow/core';
import { parseDocument } from '../src/extraction/rules';

const dir = path.resolve(__dirname, '../../../fixtures/files');
const files = process.argv.slice(2);
(async () => {
  for (const f of files) {
    const buf = fs.readFileSync(path.join(dir, f));
    const mime = f.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buf)], { type: mime }), f);
    form.append('mime', mime);
    const t0 = Date.now();
    const r = await fetch('http://localhost:8090/analyze', { method: 'POST', body: form, headers: { 'x-extractor-token': 'dev-extractor-token' } });
    const a: any = await r.json();
    fs.writeFileSync(path.resolve(__dirname, `../../../fixtures/analyzed/${f}.json`), JSON.stringify(a));
    console.log(`\n=== ${f}  pages=${a.pages.length} src=${a.pages.map((p: any) => p.source).join(',')} ${Date.now() - t0}ms`);
    for (const b of parseDocument(a)) {
      const g = validateExtraction(b, { tolerance: 1 });
      console.log(`- p${b.pages} ${b.docKind} vendor="${b.header.vendorName}" gstin=${b.header.vendorGstin} no=${b.header.billNo} date=${b.header.billDate} lines=${b.lines.length} grand=${b.printed.grandTotal} gate=${g.ok} missing=${g.missing} problems=${g.problems.slice(0, 3).join(' | ')}`);
      console.log("    printed", JSON.stringify(b.printed), "charges", JSON.stringify(b.charges));
      for (const l of b.lines.slice(0, 40)) console.log(`    ${l.description?.slice(0, 40).padEnd(40)} hsn=${l.hsn} ${l.qty} ${l.unit} x ${l.rate} = ${l.amount} @${l.gstRate}`);
    }
  }
})();
