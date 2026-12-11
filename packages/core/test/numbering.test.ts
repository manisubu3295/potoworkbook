import { DEFAULT_PATTERNS, financialYear, formatDocNumber, normalizeSiteCode, periodKey, validatePattern, withRevision } from '../src';

describe('numbering', () => {
  it('financial year runs April to March', () => {
    expect(financialYear(new Date(2026, 3, 1)).label).toBe('26-27');
    expect(financialYear(new Date(2027, 2, 31)).label).toBe('26-27');
    expect(financialYear(new Date(2026, 2, 31)).label).toBe('25-26');
    expect(financialYear(new Date(2099, 11, 1)).label).toBe('99-00');
  });
  it('period keys', () => {
    const d = new Date(2026, 6, 15);
    expect(periodKey('NEVER', d)).toBe('ALL');
    expect(periodKey('YEARLY', d)).toBe('FY26-27');
    expect(periodKey('MONTHLY', d)).toBe('2026-07');
  });
  const base = { entityCode: 'AV', districtCode: 'KK', seq: 1, padWidth: 4, date: new Date(2026, 4, 2) };
  it('default PO pattern', () => expect(formatDocNumber({ ...base, pattern: DEFAULT_PATTERNS.PO, docType: 'PO' })).toBe('AVKK/26-27/0001'));
  it('default WO pattern', () => expect(formatDocNumber({ ...base, pattern: DEFAULT_PATTERNS.WO, docType: 'WO' })).toBe('AVKK/WO/26-27/0001'));
  it('site code pattern AV/KK/03', () =>
    expect(formatDocNumber({ ...base, pattern: '{ENTITY}/{SITE}/{SEQ}', siteCode: 'KK', seq: 3, padWidth: 2, docType: 'PO' })).toBe('AV/KK/03'));
  it('{SITE} falls back to the district code', () => expect(formatDocNumber({ ...base, pattern: '{ENTITY}/{SITE}/{SEQ}', padWidth: 2, docType: 'PO' })).toBe('AV/KK/01'));
  it('site codes: 2 or 3 letters', () => {
    expect(normalizeSiteCode(' mad ')).toBe('MAD');
    expect(normalizeSiteCode('kk')).toBe('KK');
    expect(normalizeSiteCode('K')).toBeNull();
    expect(normalizeSiteCode('KK2')).toBeNull();
    expect(normalizeSiteCode('ABCD')).toBeNull();
  });
  it('estimate pattern', () => expect(formatDocNumber({ ...base, pattern: DEFAULT_PATTERNS.EST, docType: 'EST' })).toBe('AVKK/EST/26-27/0001'));
  it('all tokens with hyphen separator', () =>
    expect(
      formatDocNumber({ ...base, seq: 42, padWidth: 3, pattern: '{ENTITY}{SEP}{DISTRICT}{SEP}{TYPE}{SEP}{YYYY}{MM}{SEP}{YY}{SEP}{SEQ}', docType: 'WO', separator: '-' }),
    ).toBe('AV-KK-WO-202605-26-042'));
  it('pad width wider than value', () => expect(formatDocNumber({ ...base, seq: 123456, pattern: '{SEQ}', docType: 'PO' })).toBe('123456'));
  it('validates patterns', () => {
    expect(validatePattern(DEFAULT_PATTERNS.PO)).toEqual([]);
    expect(validatePattern('{ENTITY}/{FOO}')).toEqual(['Unknown token {FOO}', 'Pattern must contain {SEQ}']);
  });
  it('revisions', () => {
    expect(withRevision('AVKK/26-27/0001', 0)).toBe('AVKK/26-27/0001');
    expect(withRevision('AVKK/26-27/0001', 2)).toBe('AVKK/26-27/0001-R2');
  });
});
