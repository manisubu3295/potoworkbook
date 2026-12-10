import { combineBills, groupByStore } from '../src/merge';
import type { ExtractedBill } from '../src/types';

const bill = (no: string, date: string, gstin: string | null, name: string, lines: [string, number, number][], total: number, pages: number[]): ExtractedBill => ({
  header: { vendorName: name, vendorGstin: gstin, billNo: no, billDate: date } as any,
  lines: lines.map(([d, q, r]) => ({ description: d, qty: q, rate: r, amount: q * r, gstRate: 18 })),
  charges: [{ label: 'Transport', amount: 100, taxable: true }],
  printed: { grandTotal: total, cgst: 10, sgst: 10, taxRows: [{ rate: 18, taxable: 100, cgst: 9, sgst: 9, igst: 0 }] },
  confidence: { 'header.billNo': 0.9, 'lines.0.rate': 0.5 },
  pages,
  path: 'OCR',
});

describe('combining bills of one store', () => {
  const a = bill('SIT-1', '2026-08-18', '33ABCDE1234F1Z5', 'S Siva Hardwares', [['Cement', 10, 400]], 5000, [1, 2]);
  const b = bill('SIT-2', '2026-08-16', null, 'S. SIVA HARDWARES', [['Sand', 2, 1500], ['Putty', 1, 900]], 4400, [3]);
  const other = bill('KTD-9', '2026-08-17', '33AFKPT7788L1ZF', 'Kanyakumari Timber Depot', [['Teak', 1, 2400]], 2900, [4]);

  it('groups by GSTIN or store name, keeping file order', () => {
    const g = groupByStore([a, other, b], (x) => x);
    expect(g.map((x) => x.map((y) => y.header.billNo))).toEqual([['SIT-1', 'SIT-2'], ['KTD-9']]);
  });

  it('keeps every line tagged with its bill, sums totals, uses the earliest date', () => {
    const c = combineBills([a, b]);
    expect(c.lines.map((l) => [l.description, l.billRef])).toEqual([['Cement', 'SIT-1'], ['Sand', 'SIT-2'], ['Putty', 'SIT-2']]);
    expect(c.charges.map((x) => x.label)).toEqual(['Transport (bill SIT-1)', 'Transport (bill SIT-2)']);
    expect(c.header.billNo).toBe('SIT-1, SIT-2');
    expect(c.header.billDate).toBe('2026-08-16');
    expect(c.header.vendorGstin).toBe('33ABCDE1234F1Z5');
    expect(c.printed.grandTotal).toBe(9400);
    expect(c.printed.taxRows).toEqual([{ rate: 18, taxable: 200, cgst: 18, sgst: 18, igst: 0 }]);
    expect(c.pages).toEqual([1, 2, 3]);
    expect(c.confidence['lines.0.rate']).toBe(0.5);
    expect(c.confidence['lines.1.rate']).toBe(0.5);
    expect(c.parts?.map((p) => [p.billNo, p.grandTotal, p.lines])).toEqual([['SIT-1', 5000, 1], ['SIT-2', 4400, 2]]);
  });

  it('a single bill is returned unchanged', () => {
    expect(combineBills([a])).toBe(a);
  });
});
