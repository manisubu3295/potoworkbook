import * as fs from 'fs';
import * as path from 'path';
import { normalizeGstin, validateExtraction } from '@pow/core';
import { parseDocument } from '../src/extraction/rules';
import { ocrNumber, repairByArithmetic } from '../src/extraction/rules/table';
import { parseInterleavedSummary } from '../src/extraction/rules/totals';

/** Rules parser on cached analyses (fixtures/analyzed) of real client scans. No services needed. */
const load = (f: string) => JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../fixtures/analyzed/${f}.json`), 'utf8'));
const has = (f: string) => fs.existsSync(path.resolve(__dirname, `../../../fixtures/analyzed/${f}.json`));

describe('OCR number cleanup', () => {
  it.each([
    ['53:33', 53.33],
    ['115.17.', 115.17],
    ['5095.29|', 5095.29],
    ['1,07,700', 107700],
    ['2,99,330', 299330],
    ['[12:71', 12.71],
  ])('%s -> %s', (t, v) => expect(ocrNumber(t)).toBe(v));
});

describe('arithmetic repair', () => {
  it('finds qty and rate that give the printed amount', () => {
    const l: any = { qty: null, rate: 400, amount: 2000 };
    expect(repairByArithmetic([5, 400], l)).toBe(true);
    expect(l.qty).toBe(5);
  });
  it('handles 3-decimal quantities read without the point', () => {
    const l: any = { qty: 4000, rate: 53.33, amount: 213.33 };
    repairByArithmetic([4000, 53.33], l);
    expect(l.qty).toBe(4);
  });
  it('leaves consistent lines alone', () => {
    const l: any = { qty: 2, rate: 10, amount: 20 };
    expect(repairByArithmetic([2, 10], l)).toBe(false);
  });
});

describe('tax summary with a percentage before each amount', () => {
  it('reads CGST + SGST', () => {
    expect(parseInterleavedSummary('18%  3283.05  9%  295.47  9%  295.47  18%  SGST:  345.47')).toEqual({ rate: 18, taxable: 3283.05, cgst: 295.47, sgst: 295.47, igst: 0 });
  });
  it('reads a tax amount whose decimal point OCR dropped', () => {
    expect(parseInterleavedSummary('5%  261.90 2.50%  6.55 2.50%  655  5%  IGST:')).toMatchObject({ cgst: 6.55, sgst: 6.55 });
  });
  it('reads the classic layout too', () => {
    expect(parseInterleavedSummary('18%  6,625.00  596.25  596.25')).toMatchObject({ taxable: 6625, cgst: 596.25, sgst: 596.25 });
  });
  it('ignores empty rate rows', () => {
    expect(parseInterleavedSummary('28%  14%  14%  28%')).toBeNull();
  });
});

describe('GSTIN OCR repair by check digit', () => {
  it('fixes O read for Q', () => expect(normalizeGstin('33ABUFS9639O1ZV')).toBe('33ABUFS9639Q1ZV'));
});

(has('S Siva Hardwares & Tiles- 18-08-2026.pdf') ? describe : describe.skip)('real scan: Siva Hardwares, 8 pages, 6 bills', () => {
  const bills = parseDocument(load('S Siva Hardwares & Tiles- 18-08-2026.pdf'));
  it('splits into 6 bills and merges the two 2-page bills', () => {
    expect(bills.map((b) => b.header.billNo)).toEqual(['SIT-2201', 'SIT-2332', 'SIT-2563', 'SIT-2668', 'SIT-2847', 'SIT-2849']);
    expect(bills.map((b) => b.pages.length)).toEqual([1, 2, 1, 2, 1, 1]);
  });
  it('bill SIT-2201 is read exactly', () => {
    const b = bills[0];
    expect(b.header.vendorGstin).toBe('33ABUFS9639Q1ZV');
    expect(b.header.billDate).toBe('2026-07-11');
    expect(b.lines).toHaveLength(8);
    expect(b.lines[0]).toMatchObject({ description: 'CRACK POWDER', hsn: '52029900', qty: 5, rate: 400, amount: 2000, gstRate: 5 });
    expect(b.printed.grandTotal).toBe(5974);
    expect(validateExtraction(b, { tolerance: 1 }).ok).toBe(true);
  });
  it('at least 5 of 6 bills pass the validation gate', () => {
    expect(bills.filter((b) => validateExtraction(b, { tolerance: 1 }).ok).length).toBeGreaterThanOrEqual(5);
  });
});

(has('SM Timber Agency -  01-12-2026 .pdf') ? describe : describe.skip)('real scan: SM Timber (cft x rate, sawing, paise column)', () => {
  const [b] = parseDocument(load('SM Timber Agency -  01-12-2026 .pdf'));
  it('reads header, lines, tax and passes the gate', () => {
    expect(b.header.billNo).toBe('1011');
    expect(b.header.billDate).toBe('2026-11-30');
    expect(b.lines).toHaveLength(8);
    expect(b.lines[0]).toMatchObject({ qty: 195.5, rate: 400, amount: 78200, unit: 'CFT' });
    expect(b.lines[1]).toMatchObject({ qty: 195.5, rate: 90, amount: 17595 });
    expect(b.printed).toMatchObject({ cgst: 26939.7, sgst: 26939.7, grandTotal: 353209 });
    expect(validateExtraction(b, { tolerance: 1 }).ok).toBe(true);
  });
});

(has('V P ASSOCIATES W O 14-07-2026.docx') ? describe : describe.skip)('real DOCX work order', () => {
  const [b] = parseDocument(load('V P ASSOCIATES W O 14-07-2026.docx'));
  it('reads machine hire in decimal days and batta', () => {
    expect(b.lines[0]).toMatchObject({ qty: 71.5, unit: 'DAY', rate: 1700, amount: 121550 });
    expect(b.lines.map((l) => l.kind)).toContain('OPERATOR_BATTA');
  });
});
