import { amountMismatches, applyMargin, copyLines, displayDate, fyLabel, fyOptions, fyRange, fyStart, quotationGateOk, uniformMarkup } from '../src';

const bill = [
  { description: 'Mango Tree', qty: 195.5, rate: 400, unit: 'CFT', gstRate: 18 },
  { description: 'Ayini Tree', qty: 215.4, rate: 500, unit: 'CFT', gstRate: 18 },
  { description: 'Transportation', qty: null, rate: null, amount: 13000, gstRate: 18 },
];

describe('uniform markup detector', () => {
  it('flags a quotation whose every rate is the bill rate times one factor', () => {
    const q = bill.map((l) => ({ ...l, rate: l.rate != null ? l.rate * 1.07 : null, amount: l.amount != null ? l.amount * 1.07 : null }));
    expect(uniformMarkup(q, bill)).toEqual({ factor: 1.07, matched: 3 });
  });
  it('matches lines by description even when reordered', () => {
    const q = [...bill].reverse().map((l) => ({ ...l, rate: l.rate != null ? l.rate * 1.12 : null, amount: l.amount != null ? l.amount * 1.12 : null }));
    expect(uniformMarkup(q, bill)?.factor).toBe(1.12);
  });
  it('does not flag genuine quotations with independent prices', () => {
    const q = [
      { description: 'Mango Tree', qty: 195.5, rate: 410 },
      { description: 'Ayini Tree', qty: 215.4, rate: 495 },
      { description: 'Transportation', qty: null, rate: null, amount: 12500 },
    ];
    expect(uniformMarkup(q, bill)).toBeNull();
  });
  it('does not flag the same prices (factor 1) or a single comparable line', () => {
    expect(uniformMarkup(bill, bill)).toBeNull();
    expect(uniformMarkup([{ description: 'Mango Tree', rate: 440 }], bill)).toBeNull();
  });
});

describe('document helpers', () => {
  it('copies lines with fresh ids and keeps lump sums', () => {
    const c = copyLines(bill);
    expect(new Set(c.map((l) => l.id)).size).toBe(3);
    expect(c[2]).toMatchObject({ description: 'Transportation', amount: 13000, qty: null });
  });
  it('applies a margin to rates and lump sums', () => {
    const m = applyMargin(copyLines(bill), 10);
    expect(m[0].rate).toBe(440);
    expect(m[2].amount).toBe(14300);
  });
  it('finds lines whose printed amount is not qty x rate', () => {
    expect(amountMismatches([{ description: 'a', qty: 2, rate: 10, amount: 20 }, { description: 'b', qty: 2, rate: 10, amount: 25 }])).toEqual([1]);
  });
  it('quotation gate needs a quotation or a real reason', () => {
    expect(quotationGateOk({ vendorQuotations: 0, entityQuotations: 0 })).toBe(false);
    expect(quotationGateOk({ vendorQuotations: 0, entityQuotations: 0, noQuotationReason: 'na' })).toBe(false);
    expect(quotationGateOk({ vendorQuotations: 0, entityQuotations: 0, noQuotationReason: 'Emergency purchase at site' })).toBe(true);
    expect(quotationGateOk({ vendorQuotations: 1, entityQuotations: 0 })).toBe(true);
  });
});

describe('financial years', () => {
  it('labels, parses and ranges', () => {
    expect(fyLabel(2026)).toBe('26-27');
    expect(fyStart('26-27')).toBe(2026);
    expect(fyStart('2029-30')).toBe(2029);
    expect(fyStart('26-28')).toBeNull();
    expect(fyRange(2026)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(fyOptions(2026, 5).map((o) => o.label)).toEqual(['26-27', '27-28', '28-29', '29-30', '30-31']);
  });
});

describe('displayDate', () => {
  it('shows a moment in time as the calendar day in India', () => {
    // 00:30 on 10 December in India is still 9 December in UTC
    expect(displayDate(new Date('2026-12-09T19:00:00Z'))).toBe('10-12-2026');
    expect(displayDate('2026-12-09T19:00:00.000Z')).toBe('10-12-2026');
    expect(displayDate('2026-11-30')).toBe('30-11-2026');
    expect(displayDate(null)).toBe('');
  });
});
