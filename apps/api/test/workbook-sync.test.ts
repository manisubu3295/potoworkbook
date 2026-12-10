import { contentTotals } from '../src/documents/documents.service';
import { workbookRows } from '../src/orders/workbook-sync';

const order = { id: 'o1', billId: 'b1', entityId: 'e', districtId: 'd', siteId: 's', vendorId: null, number: 'AVTM/26-27/0001', revision: 0 };
const sum = (xs: unknown[]) => Math.round(xs.map((x) => Number(String(x))).reduce((a, b) => a + b, 0) * 100) / 100;

describe('workbook rows', () => {
  const c: any = {
    vendor: { name: 'Kanyakumari Timber Depot' },
    supplyType: 'INTRA',
    roundToRupee: true,
    lines: [
      { description: 'Country teak wood', unit: 'CFT', qty: 12.5, rate: 2400, gstRate: 18 },
      { description: 'Venteak planks', unit: 'CFT', qty: 8.75, rate: 1650, gstRate: 18 },
      { description: 'Cement OPC 53', unit: 'BAG', qty: 10, rate: 380, gstRate: 28 },
    ],
    charges: [
      { label: 'Transportation', amount: 1500, taxable: true },
      { label: 'Labour', amount: 800, taxable: true, gstRate: 5 },
      { label: 'Loading (no GST)', amount: 250, taxable: false },
    ],
  };
  const rows = workbookRows(order, c, new Date('2026-12-10'));
  const t = contentTotals(c);

  it('has a row for every item line and every charge', () => {
    expect(rows.map((r) => r.item)).toEqual(['Country teak wood', 'Venteak planks', 'Cement OPC 53', 'Transportation', 'Labour', 'Loading (no GST)']);
    expect(rows.slice(3).every((r) => r.category === 'charges' && r.qty === null && r.rate === null)).toBe(true);
  });

  it('charges take the GST rate the order used: the main rate, their own, or none', () => {
    expect(rows.slice(3).map((r) => (r.gstRate == null ? null : Number(r.gstRate)))).toEqual([18, 5, null]);
    expect(Number(rows[5].gstAmount)).toBe(0);
  });

  it('adds up to the order exactly (before round-off)', () => {
    expect(sum(rows.map((r) => r.taxable))).toBe(Math.round((t.taxable + t.nonTaxable) * 100) / 100);
    expect(sum(rows.map((r) => r.gstAmount))).toBe(t.totalTax);
    expect(sum(rows.map((r) => r.total))).toBe(Math.round((t.grandTotal - t.roundOff) * 100) / 100);
  });
});
