import { describe, expect, it } from 'vitest';
import { phoneCountries } from '../../src/catalogue/phoneCountries.js';
import { normalizeEnrollmentPhone } from '../../src/enrollment/phone.js';

describe('enrollment country catalogue', () => {
  it('contains the three supported countries', () => {
    expect(phoneCountries.map((country) => [country.iso, country.dialCode])).toEqual([
      ['QA', '+974'],
      ['TN', '+216'],
      ['DZ', '+213'],
    ]);
  });
  it.each([
    ['5512 3456', '+974', '+97455123456'],
    ['20 123 456', '+216', '+21620123456'],
    ['0550 12 34 56', '+213', '+213550123456'],
    ['+216 20 123 456', '+216', '+21620123456'],
  ])('normalizes national and compatible pasted international numbers', (input, code, expected) => {
    expect(normalizeEnrollmentPhone(input, code, 'QA')).toBe(expected);
  });
  it('rejects country mismatches and unsupported/invalid numbers', () => {
    expect(normalizeEnrollmentPhone('+21620123456', '+974', 'QA')).toBeNull();
    expect(normalizeEnrollmentPhone('7911123456', '+44', 'QA')).toBeNull();
    expect(normalizeEnrollmentPhone('123', '+216', 'QA')).toBeNull();
    expect(normalizeEnrollmentPhone('+447911123456', undefined, 'QA')).toBeNull();
  });
  it('accepts compatible legacy requests without the new field', () => {
    expect(normalizeEnrollmentPhone('55123456', undefined, 'QA')).toBe('+97455123456');
    expect(normalizeEnrollmentPhone('20123456', undefined, 'TN')).toBe('+21620123456');
    expect(normalizeEnrollmentPhone('+213550123456', undefined, 'QA')).toBe('+213550123456');
  });
});
