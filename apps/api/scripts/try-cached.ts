import * as fs from 'fs';
import * as path from 'path';
import { validateExtraction } from '@pow/core';
import { parseDocument } from '../src/extraction/rules';
const [f, only] = process.argv.slice(2);
const a = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../fixtures/analyzed/${f}.json`), 'utf8'));
for (const b of parseDocument(a)) {
  if (only && !b.pages.includes(Number(only))) continue;
  const g = validateExtraction(b, { tolerance: 1 });
  console.log(`- p${b.pages} no=${b.header.billNo} date=${b.header.billDate} lines=${b.lines.length} gate=${g.ok} ${g.missing} ${g.problems.join(' | ')}`);
  console.log('    printed', JSON.stringify(b.printed), 'charges', JSON.stringify(b.charges));
  for (const l of b.lines) console.log(`    ${String(l.description).slice(0, 50).padEnd(50)} hsn=${l.hsn} ${l.qty} ${l.unit} x ${l.rate} = ${l.amount} @${l.gstRate}`);
}
