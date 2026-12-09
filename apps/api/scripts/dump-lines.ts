import * as fs from 'fs';
import * as path from 'path';
import { buildLines } from '../src/extraction/rules';
const [f, pg] = process.argv.slice(2);
const a = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../fixtures/analyzed/${f}.json`), 'utf8'));
const p = a.pages[Number(pg) - 1];
for (const l of buildLines(p)) console.log(`${String(Math.round(l.y)).padStart(5)} ${l.text}`);
