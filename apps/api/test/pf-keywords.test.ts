import { applyPfTerm, cleanPfKeywords, DEFAULT_PF_KEYWORDS, matchPfKeyword } from '@pow/core';

const TERMS = ['PRICE BASIS : FOR Site', 'PACKING & FORWARDING : Excluded', 'DELIVERY : '];
const order = (charges: string[], lines: string[] = [], terms = TERMS) => ({
  charges: charges.map((label) => ({ label })),
  lines: lines.map((description) => ({ description })),
  terms: [...terms],
  pfAuto: null as 'auto' | 'manual' | null,
});

describe('P&F keywords', () => {
  const kw = DEFAULT_PF_KEYWORDS;

  it('matches the usual charge names, whatever the spacing, case or plural', () => {
    for (const t of ['Freight Charges', 'L&F', 'l & f charges (bill 12)', 'LOADING CHARGES', 'Packing charge', 'Transportation', 'P&F', 'Transport charges', 'Transport', 'Loading & Unloading']) {
      expect(matchPfKeyword(t, kw)).not.toBeNull();
    }
  });

  it('does not match unrelated items or words inside other words', () => {
    for (const t of ['ULTRATECH CEMENT 50 KG', 'Packing tape 2 inch', 'Loading ramp', 'Transporter tarpaulin', 'Self-forwarding clip']) {
      expect(matchPfKeyword(t, kw)).toBeNull();
    }
  });

  it('sets the term to Included when a charge matches, and marks it as set by the app', () => {
    const c = order(['Freight charges']);
    expect(applyPfTerm(c, kw)).toBe(true);
    expect(c.terms[1]).toBe('PACKING & FORWARDING : Included');
    expect(c.pfAuto).toBe('auto');
    expect(c.terms[0]).toBe(TERMS[0]);
  });

  it('leaves Excluded when nothing matches', () => {
    const c = order(['Discount'], ['ULTRATECH CEMENT 50 KG']);
    expect(applyPfTerm(c, kw)).toBe(false);
    expect(c.terms[1]).toBe('PACKING & FORWARDING : Excluded');
  });

  it('puts Excluded back when the matching charge is removed (only if the app set it)', () => {
    const c = order(['L & F']);
    applyPfTerm(c, kw);
    c.charges = [];
    expect(applyPfTerm(c, kw)).toBe(true);
    expect(c.terms[1]).toBe('PACKING & FORWARDING : Excluded');
    expect(c.pfAuto).toBeNull();
  });

  it('never overrides a value typed by hand', () => {
    const typed = order(['Freight'], [], ['PACKING & FORWARDING : Extra at actuals']);
    expect(applyPfTerm(typed, kw)).toBe(false);
    expect(typed.terms[0]).toBe('PACKING & FORWARDING : Extra at actuals');

    const changedBack = order(['Freight']);
    applyPfTerm(changedBack, kw);
    changedBack.terms[1] = 'PACKING & FORWARDING : Excluded';
    applyPfTerm(changedBack, kw);
    expect(changedBack.pfAuto).toBe('manual');
    expect(applyPfTerm(changedBack, kw)).toBe(false);
    expect(changedBack.terms[1]).toBe('PACKING & FORWARDING : Excluded');
  });

  it('does nothing when the template has no P&F term', () => {
    const c = order(['Freight'], [], ['PRICE BASIS : FOR Site']);
    expect(applyPfTerm(c, kw)).toBe(false);
  });

  it('cleans the master list: blanks and repeats dropped', () => {
    expect(cleanPfKeywords([' Freight ', 'freight', 'L&F', 'L & F', '', null, 'Lorry hire'])).toEqual(['Freight', 'L&F', 'Lorry hire']);
    expect(cleanPfKeywords('not a list')).toEqual(DEFAULT_PF_KEYWORDS);
  });
});
