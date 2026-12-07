import { describe, expect, it } from 'vitest';
import type { LoyaltyProgram } from '@prisma/client';
import {
  cumulativeAmount,
  lineNetAmounts,
  loyaltyPresentation,
  rewardCalculation,
} from '../../src/commerce/rewards.js';

const program: LoyaltyProgram = {
  id: 'program',
  restaurantId: 'merchant',
  revision: 1,
  mode: 'SPEND',
  pointsPerCurrency: 1,
  rewardCostMilli: 10000n,
  rewardValueMinor: 500,
  rewardItemId: null,
  createdAt: new Date(),
};
const tiers = [{ name: 'Bronze', minPoints: 0, discountPct: 0, color: '#123456' }];
describe('reward math and refund allocation', () => {
  it('earns precise fractional points and does not earn on redeemed value', () => {
    const lines = [{ menuItemId: 'coffee', unitPriceMinor: 8505, quantity: 1 }];
    expect(rewardCalculation(program, 0n, lines, 'TND', false, 20).earnedMilli).toBe(8505n);
    expect(rewardCalculation(program, 10000n, lines, 'TND', true, 20)).toMatchObject({
      earnedMilli: 8005n,
      redeemedMilli: 10000n,
      totalMinor: 8005,
    });
    expect(() => rewardCalculation(program, -1n, lines, 'TND', true, 0)).toThrow();
  });
  it('excludes the rewarded drink from stamp earning and permits a capped upgrade', () => {
    const stamps = { ...program, mode: 'STAMPS' as const, rewardItemId: 'coffee' };
    const result = rewardCalculation(
      stamps,
      10000n,
      [{ menuItemId: 'coffee', unitPriceMinor: 1000, quantity: 2 }],
      'QAR',
      true,
      10,
    );
    expect(result).toMatchObject({ discountMinor: 500, totalMinor: 1500, earnedMilli: 1000n });
    expect(() =>
      rewardCalculation(
        stamps,
        10000n,
        [{ menuItemId: 'tea', unitPriceMinor: 1000, quantity: 1 }],
        'QAR',
        true,
        0,
      ),
    ).toThrow();
  });
  it('allocates discounts deterministically and conserves minor units across partial refunds', () => {
    const lines = [
      { menuItemId: 'b', unitPriceMinor: 333, quantity: 3 },
      { menuItemId: 'a', unitPriceMinor: 333, quantity: 3 },
    ];
    const amounts = lineNetAmounts(lines, 101, null);
    expect([...amounts.values()].reduce((a, b) => a + b, 0)).toBe(1897);
    expect(lineNetAmounts([...lines].reverse(), 101, null)).toEqual(amounts);
    expect(lineNetAmounts(lines, 333, 'a').get('b')).toBe(999);
    const cumulative = [0, 1, 2, 3].map((n) => cumulativeAmount(899, n, 3));
    expect(cumulative).toEqual([0, 299, 599, 899]);
  });
  it('shows deficits without negative progress and keeps legacy tiers independent', () => {
    expect(loyaltyPresentation(program, -500n, 20, 8, tiers)).toMatchObject({
      points: -0.5,
      iconsFilled: 0,
      loyalty: { canRedeem: false },
    });
    expect(loyaltyPresentation(program, 20000n, 20, 8, tiers).iconsFilled).toBe(8);
    expect(loyaltyPresentation(null, 0n, 3, 8, tiers)).toMatchObject({ points: 3, iconsFilled: 3 });
  });
});
