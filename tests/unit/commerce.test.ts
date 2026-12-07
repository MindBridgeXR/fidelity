import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { basketSchema, minorUnits, money } from '../../src/commerce/schemas.js';

describe('currency precision and basket limits', () => {
  it('preserves three-decimal TND and two-decimal currencies without float rounding', () => {
    expect(minorUnits('8.505', 'TND')).toBe(8505);
    expect(minorUnits('8.50', 'TND')).toBe(8500);
    expect(minorUnits('8.5', 'QAR')).toBe(850);
    expect(minorUnits('300', 'DZD')).toBe(30000);
    expect(money(8505, 'TND')).toContain('8.505');
    for (const amount of ['0', '-1', '1e2', '8.505', '999999999', 'NaN', '1.2.3'])
      expect(() => minorUnits(amount, 'QAR')).toThrow();
  });
  it('rejects duplicate, fractional, negative and oversized baskets', () => {
    const id = randomUUID();
    for (const items of [
      [],
      [{ menuItemId: id, quantity: 0 }],
      [{ menuItemId: id, quantity: 1.5 }],
      [{ menuItemId: id, quantity: 51 }],
      [
        { menuItemId: id, quantity: 1 },
        { menuItemId: id, quantity: 1 },
      ],
      [
        { menuItemId: id, quantity: 30 },
        { menuItemId: randomUUID(), quantity: 30 },
      ],
    ])
      expect(basketSchema.safeParse(items).success).toBe(false);
  });
});
