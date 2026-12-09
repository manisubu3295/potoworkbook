import {
  amountInWords,
  checkGstin,
  computeTotals,
  formatINR,
  gstinChecksumChar,
  integerToIndianWords,
  lineAmount,
  normalizeGstin,
  parseAmount,
  parseIndianDate,
  isRatifiedAfterPurchase,
  supplyTypeFor,
  validateExtraction,
  ExtractedBill,
} from '../src';

describe('line amount', () => {
  it('qty x rate', () => expect(lineAmount({ description: 'x', qty: 10, rate: 450 })).toBe(4500));
  it('applies discount', () => expect(lineAmount({ description: 'x', qty: 3, rate: 100, discountPct: 10 })).toBe(270));
  it('decimal qty (71.50 days)', () => expect(lineAmount({ description: 'JCB', qty: 71.5, rate: 3500 })).toBe(250250));
  it('lump sum uses amount', () => expect(lineAmount({ description: 'Transport', amount: 5000 })).toBe(5000));
  it('rounds to paise', () => expect(lineAmount({ description: 'x', qty: 1.333, rate: 3 })).toBe(4));
  it('cubic feet x rate', () => expect(lineAmount({ description: 'Teak', qty: 12.35, rate: 2400 })).toBe(29640));
});

describe('computeTotals', () => {
  it('Siva Hardwares style: 5% and 18% lines, intra-state', () => {
    const t = computeTotals({
      lines: [
        { description: 'PVC pipe 4"', hsn: '3917', qty: 10, rate: 450, gstRate: 18 },
        { description: 'Binding wire', hsn: '7217', qty: 25, rate: 85, gstRate: 18 },
        { description: 'Jute bag', hsn: '6305', qty: 5, rate: 120, gstRate: 5 },
      ],
      supplyType: 'INTRA',
    });
    expect(t.taxRows).toEqual([
      { rate: 5, taxable: 600, cgst: 15, sgst: 15, igst: 0 },
      { rate: 18, taxable: 6625, cgst: 596.25, sgst: 596.25, igst: 0 },
    ]);
    expect(t.totalTax).toBe(1222.5);
    expect(t.beforeRound).toBe(8447.5);
    expect(t.roundOff).toBe(0.5);
    expect(t.grandTotal).toBe(8448);
    expect(t.amountInWords).toBe('Rupees Eight Thousand Four Hundred Forty Eight Only');
  });

  it('timber bill: cft x rate, sawing, transport and labour at 18% (SGST 9 + CGST 9)', () => {
    const t = computeTotals({
      lines: [
        { description: 'Country teak wood', unit: 'CFT', qty: 12.5, rate: 2400, gstRate: 18 },
        { description: 'Sawing charges', unit: 'CFT', qty: 12.5, rate: 90, gstRate: 18 },
      ],
      charges: [
        { label: 'Transportation', amount: 1500, taxable: true, gstRate: null },
        { label: 'Labour', amount: 800, taxable: true, gstRate: null },
      ],
    });
    expect(t.taxable).toBe(33425);
    expect(t.cgst).toBe(3008.25);
    expect(t.sgst).toBe(3008.25);
    expect(t.roundOff).toBe(0.5);
    expect(t.grandTotal).toBe(39442);
  });

  it('work order: machine hire 71.50 days, batta, lump-sum transport', () => {
    const t = computeTotals({
      lines: [
        { description: 'JCB hire', unit: 'DAY', qty: 71.5, rate: 3500, gstRate: 18, kind: 'MACHINE_HIRE' },
        { description: 'Operator batta', unit: 'DAY', qty: 71.5, rate: 300, gstRate: 18, kind: 'OPERATOR_BATTA' },
        { description: 'Transport (lump sum)', amount: 5000, gstRate: 18, kind: 'TRANSPORT' },
      ],
    });
    expect(t.itemsTotal).toBe(276700);
    expect(t.cgst).toBe(24903);
    expect(t.grandTotal).toBe(326506);
    expect(t.roundOff).toBe(0);
  });

  it('inter-state gives IGST', () => {
    const t = computeTotals({ lines: [{ description: 'x', qty: 1, rate: 1000, gstRate: 18 }], supplyType: 'INTER' });
    expect(t.taxRows[0]).toEqual({ rate: 18, taxable: 1000, cgst: 0, sgst: 0, igst: 180 });
    expect(t.grandTotal).toBe(1180);
  });

  it('non-taxable charges are added without tax', () => {
    const t = computeTotals({
      lines: [{ description: 'x', qty: 1, rate: 100, gstRate: 5 }],
      charges: [{ label: 'Loading', amount: 50, taxable: false }],
    });
    expect(t.taxable).toBe(100);
    expect(t.nonTaxable).toBe(50);
    expect(t.grandTotal).toBe(155);
  });

  it('overrides replace computed values and are flagged', () => {
    const t = computeTotals({
      lines: [{ description: 'x', qty: 1, rate: 999.4, gstRate: 0 }],
      overrides: { roundOff: { value: 0, reason: 'as printed' }, 'lines.0.amount': { value: 1000, reason: 'printed' } },
    });
    expect(t.lineAmounts[0]).toBe(1000);
    expect(t.roundOff).toBe(0);
    expect(t.overridden.sort()).toEqual(['lines.0.amount', 'roundOff']);
  });

  it('keeps user-edited amount in words', () => {
    const t = computeTotals({ lines: [{ description: 'x', amount: 10 }], amountInWords: 'Ten rupees only' });
    expect(t.amountInWords).toBe('Ten rupees only');
  });

  it('negative round off', () => {
    const t = computeTotals({ lines: [{ description: 'x', qty: 1, rate: 100.4 }] });
    expect(t.roundOff).toBe(-0.4);
    expect(t.grandTotal).toBe(100);
  });
});

describe('amount in words (Indian system)', () => {
  it.each([
    [0, 'Zero'],
    [15, 'Fifteen'],
    [100, 'One Hundred'],
    [1005, 'One Thousand Five'],
    [100000, 'One Lakh'],
    [123456, 'One Lakh Twenty Three Thousand Four Hundred Fifty Six'],
    [9999999, 'Ninety Nine Lakh Ninety Nine Thousand Nine Hundred Ninety Nine'],
    [12500000, 'One Crore Twenty Five Lakh'],
  ])('%d', (n, w) => expect(integerToIndianWords(n)).toBe(w));
  it('paise', () => expect(amountInWords(250.75)).toBe('Rupees Two Hundred Fifty and Seventy Five Paise Only'));
});

describe('GST helpers', () => {
  const sample = '33AAAAA0000A1Z';
  const valid = sample + gstinChecksumChar(sample);
  it('valid GSTIN', () => expect(checkGstin(valid)).toMatchObject({ valid: true, stateCode: '33', stateName: 'Tamil Nadu' }));
  it('bad checksum', () => {
    const bad = sample + (valid[14] === 'A' ? 'B' : 'A');
    expect(checkGstin(bad).valid).toBe(false);
  });
  it('fixes OCR confusions', () => expect(normalizeGstin('33 AAAAA OOOO A1Z5')).toBe('33AAAAA0000A1Z5'));
  it('intra vs inter', () => {
    expect(supplyTypeFor({ vendorGstin: valid, supplyStateCode: '33' })).toBe('INTRA');
    expect(supplyTypeFor({ vendorGstin: '29' + valid.slice(2), supplyStateCode: '33' })).toBe('INTER');
    expect(supplyTypeFor({ vendorStateCode: '32', supplyStateCode: '33' })).toBe('INTER');
  });
});

describe('parsing', () => {
  it.each([
    ['1,23,456.50', 123456.5],
    ['Rs. 450/-', 450],
    ['₹ 12,000', 12000],
    ['(120.00)', -120],
    ['abc', null],
  ])('amount %s', (s, n) => expect(parseAmount(s)).toBe(n));
  it.each([
    ['12/04/2026', '2026-04-12'],
    ['12-04-26', '2026-04-12'],
    ['12.Apr.2026', '2026-04-12'],
    ['5 April 2026', '2026-04-05'],
    ['Date: 31-02-2026', null],
    ['2026-04-12', '2026-04-12'],
  ])('date %s', (s, d) => expect(parseIndianDate(s)).toBe(d));
  it('formats INR', () => expect(formatINR(1234567.5)).toBe('12,34,567.50'));
});

describe('ratified after purchase', () => {
  it('bill earlier than PO date', () => expect(isRatifiedAfterPurchase('2026-04-01', '2026-04-10')).toBe(true));
  it('same day is not ratified', () => expect(isRatifiedAfterPurchase('2026-04-10', '2026-04-10')).toBe(false));
  it('no bill date', () => expect(isRatifiedAfterPurchase(null, '2026-04-10')).toBe(false));
});

describe('validation gate', () => {
  const base: ExtractedBill = {
    header: { vendorName: 'Siva Hardwares', billNo: 'SH/1023', billDate: '2026-04-12' },
    lines: [
      { description: 'PVC pipe', qty: 10, rate: 450, amount: 4500, gstRate: 18 },
      { description: 'Jute bag', qty: 5, rate: 120, amount: 600, gstRate: 5 },
    ],
    charges: [],
    printed: { grandTotal: 5940 },
    confidence: {},
    pages: [1],
  };
  it('passes when totals match', () => expect(validateExtraction(base).ok).toBe(true));
  it('fails when printed total differs', () => {
    const r = validateExtraction({ ...base, printed: { grandTotal: 5990 } });
    expect(r.ok).toBe(false);
    expect(r.difference).toBe(50);
  });
  it('fails when a line misreads', () => {
    const r = validateExtraction({ ...base, lines: [{ ...base.lines[0], rate: 460 }, base.lines[1]] });
    expect(r.lineMismatches).toEqual([0]);
    expect(r.ok).toBe(false);
  });
  it('requires bill number', () => {
    const r = validateExtraction({ ...base, header: { ...base.header, billNo: '' } });
    expect(r.missing).toContain('header.billNo');
  });
  it('within Rs 1 tolerance passes', () => expect(validateExtraction({ ...base, printed: { grandTotal: 5940.8 } }).ok).toBe(true));
});
