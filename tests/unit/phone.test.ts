import { describe, expect, it } from 'vitest';
import { normalizePhone } from '../../src/domain/phone.js';

describe('E.164 normalization', () => {
  it.each(['5512 3456', '+974 5512 3456', '  +97455123456  '])(
    'normalizes Qatar number %s',
    (input) => {
      expect(normalizePhone(input, 'QA')).toBe('+97455123456');
    },
  );
  it('accepts international numbers independently of the default country', () => {
    expect(normalizePhone('+44 7911 123456', 'QA')).toBe('+447911123456');
    expect(normalizePhone('07911 123456', 'GB')).toBe('+447911123456');
  });
  it.each([
    '',
    ' ',
    '123',
    'not a phone',
    '1'.repeat(41),
    '+97400000000',
    'Call me at +97455123456',
    '+447911123456 ext. 4',
  ])('rejects invalid/ambiguous input: %s', (input) => {
    expect(normalizePhone(input, 'QA')).toBeNull();
  });
  it('rejects unsupported restaurant countries', () => {
    expect(() => normalizePhone('55123456', 'ZZ')).toThrow();
  });
});
