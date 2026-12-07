import { describe, it, expect } from 'vitest';
import {
  compatibleTiers,
  isFullyRefunded,
  publishedTiersSchema,
  tierState,
} from '../../src/commerce/tiers.js';
import { backfillCount } from '../../src/db/tierBackfill.js';
const tiers = [
  { name: 'Member', minPoints: 0, discountPct: 15, color: '#123456' },
  { name: 'Gold', minPoints: 2, discountPct: 20, color: '#654321' },
];
describe('purchase qualification', () => {
  it('derives progress from the current tier gap while retaining lifetime qualifying purchases', () => {
    const program = [
      ...tiers,
      { name: 'Platinum', minPoints: 7, discountPct: 25, color: '#AABBCC' },
    ];
    expect(tierState(0, program)).toMatchObject({
      progressPurchases: 0,
      progressTarget: 2,
      progressIconCount: 2,
      iconsFilled: 0,
      qualifyingPurchases: 0,
    });
    expect(tierState(1, program)).toMatchObject({
      progressPurchases: 1,
      progressTarget: 2,
      progressIconCount: 2,
      iconsFilled: 1,
      qualifyingPurchases: 1,
    });
    expect(tierState(2, program)).toMatchObject({
      rank: { name: 'Gold' },
      progressPurchases: 0,
      progressTarget: 5,
      qualifyingPurchases: 2,
      remainingPurchases: 5,
    });
    expect(tierState(3, program)).toMatchObject({
      progressPurchases: 1,
      progressTarget: 5,
      iconsFilled: 1,
      qualifyingPurchases: 3,
    });
    expect(tierState(7, program)).toMatchObject({
      topTier: true,
      nextTier: null,
      progressTarget: 0,
      qualifyingPurchases: 7,
    });
    const largeGap = [program[0]!, { ...program[1]!, minPoints: 100 }];
    expect(tierState(50, largeGap)).toMatchObject({
      progressPurchases: 50,
      progressTarget: 100,
      progressIconCount: 24,
      iconsFilled: 12,
      qualifyingPurchases: 50,
    });
    expect(tierState(0, [program[0]!])).toMatchObject({
      topTier: true,
      progressTarget: 0,
      qualifyingPurchases: 0,
    });
  });
  it('grants 15% immediately and uses lifetime purchase counts', () => {
    expect(tierState(0, tiers)).toMatchObject({
      points: 0,
      rank: { discountPct: 15 },
      remainingPurchases: 2,
    });
    expect(tierState(2, tiers)).toMatchObject({
      rank: { name: 'Gold', discountPct: 20 },
      topTier: true,
    });
    expect(tierState(1, tiers).rank.discountPct).toBe(15);
  });
  it('rejects invalid starting benefits, fractional thresholds, equal discounts and 100%', () => {
    for (const invalid of [
      [{ ...tiers[0]!, discountPct: 0 }],
      [tiers[0]!, { ...tiers[1]!, minPoints: 1.5 }],
      [tiers[0]!, { ...tiers[1]!, discountPct: 15 }],
      [tiers[0]!, { ...tiers[1]!, discountPct: 100 }],
      [tiers[0]!, { ...tiers[1]!, minPoints: 0 }],
    ])
      expect(publishedTiersSchema.safeParse(invalid).success).toBe(false);
    expect(publishedTiersSchema.parse(tiers)).toEqual(tiers);
  });
  it('does not invent higher benefits when normalizing old configurations', () => {
    expect(
      compatibleTiers([
        { ...tiers[0]!, discountPct: 0 },
        { ...tiers[1]!, discountPct: 5 },
      ]),
    ).toEqual([tiers[0]]);
    expect(compatibleTiers(tiers)).toEqual(tiers);
  });
  it('counts purchases once, ignoring quantity and reversing only complete returns', () => {
    const purchase = {
      lines: [{ id: 'a', quantity: 5 }],
      refunds: [{ lines: [{ purchaseLineId: 'a', quantity: 2 }] }],
    };
    expect(isFullyRefunded(purchase)).toBe(false);
    expect(backfillCount([purchase])).toBe(1);
    purchase.refunds.push({ lines: [{ purchaseLineId: 'a', quantity: 3 }] });
    expect(backfillCount([purchase])).toBe(0);
  });
});
