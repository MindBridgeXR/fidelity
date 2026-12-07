import { describe, expect, it } from 'vitest';
import {
  cooldownRemainingSeconds,
  drinkOutcome,
  iconsFilled,
  lifetimePoints,
  rankForPoints,
  tiersSchema,
} from '../../src/domain/loyalty.js';

const tiers = [
  { name: 'Gold', minPoints: 50, discountPct: 15, color: '#F9A825' },
  { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
  { name: 'Silver', minPoints: 25, discountPct: 10, color: '#78909C' },
  { name: 'Bronze', minPoints: 10, discountPct: 5, color: '#8D6E63' },
];

describe('lifetime points and card stamps', () => {
  it('counts the complete ledger', () => {
    expect(lifetimePoints([])).toBe(0);
    expect(lifetimePoints([{ id: 'first' }, { id: 'second' }])).toBe(2);
  });
  it.each([
    [0, 0],
    [1, 1],
    [7, 7],
    [8, 8],
    [9, 1],
    [16, 8],
    [25, 1],
    [800, 8],
  ])('%i points fills %i stamps for N=8', (points, expected) => {
    expect(iconsFilled(points, 8)).toBe(expected);
  });
  it('never exceeds the card capacity across repeated cycles', () => {
    for (const count of [1, 6, 7, 8, 24]) {
      for (let points = 1; points <= 300; points++) {
        expect(iconsFilled(points, count)).toBeGreaterThan(0);
        expect(iconsFilled(points, count)).toBeLessThanOrEqual(count);
      }
    }
  });
  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid points: %s',
    (points) => {
      expect(() => iconsFilled(points, 8)).toThrow();
      expect(() => rankForPoints(points, tiers)).toThrow();
    },
  );
  it.each([0, -1, 1.5, 25])('rejects invalid stamp counts: %s', (count) => {
    expect(() => iconsFilled(2, count)).toThrow();
  });
});

describe('ranks and discount timing', () => {
  it.each([
    [0, 'Red'],
    [9, 'Red'],
    [10, 'Bronze'],
    [24, 'Bronze'],
    [25, 'Silver'],
    [49, 'Silver'],
    [50, 'Gold'],
    [5000, 'Gold'],
  ])('selects highest eligible tier for %i points', (points, expected) => {
    expect(rankForPoints(points as number, tiers).name).toBe(expected);
  });
  it('does not mutate tier configuration', () => {
    rankForPoints(10, Object.freeze(tiers));
    expect(tiers[0]?.name).toBe('Gold');
  });
  it('keeps the pre-drink discount when crossing a threshold', () => {
    expect(drinkOutcome(9, 8, tiers)).toEqual({
      appliedDiscountPct: 0,
      points: 10,
      iconsFilled: 2,
      rank: 'Bronze',
      discountPct: 5,
      rankUp: true,
    });
    expect(drinkOutcome(24, 8, tiers)).toMatchObject({
      appliedDiscountPct: 5,
      discountPct: 10,
      rankUp: true,
    });
  });
  it('does not award a new rank when completing an icon row', () => {
    expect(drinkOutcome(7, 8, tiers)).toMatchObject({
      iconsFilled: 8,
      rankUp: false,
      appliedDiscountPct: 0,
    });
    expect(drinkOutcome(50, 8, tiers)).toMatchObject({
      rank: 'Gold',
      rankUp: false,
      appliedDiscountPct: 15,
    });
  });
  it('rejects missing or invalid baseline tiers and duplicate thresholds', () => {
    expect(() => rankForPoints(0, [])).toThrow();
    expect(() => rankForPoints(0, [tiers[0]!])).toThrow();
    expect(() => tiersSchema.parse([{ ...tiers[1], discountPct: 5 }])).toThrow();
    expect(() => tiersSchema.parse([...tiers, tiers[1]])).toThrow();
  });
  it('rejects overflowing lifetime counts', () => {
    expect(() => drinkOutcome(Number.MAX_SAFE_INTEGER, 8, tiers)).toThrow();
  });
});

describe('cooldown', () => {
  const start = new Date('2026-10-11T12:00:00Z');
  it('allows a first drink', () => {
    expect(cooldownRemainingSeconds(null, start, 120)).toBe(0);
  });
  it.each([
    [0, 120],
    [40000, 80],
    [119001, 1],
    [119999, 1],
    [120000, 0],
    [150000, 0],
  ])('handles an elapsed time of %i ms', (elapsed, expected) => {
    expect(cooldownRemainingSeconds(start, new Date(start.getTime() + elapsed), 120)).toBe(
      expected,
    );
  });
  it('handles disabled cooldown and clock skew', () => {
    expect(cooldownRemainingSeconds(start, start, 0)).toBe(0);
    expect(cooldownRemainingSeconds(start, new Date(start.getTime() - 30000), 120)).toBe(120);
  });
  it('uses the restaurant cooldown', () => {
    expect(cooldownRemainingSeconds(start, new Date(start.getTime() + 1000), 30)).toBe(29);
  });
  it('rejects invalid dates and intervals', () => {
    expect(() => cooldownRemainingSeconds(null, start, -1)).toThrow();
    expect(() => cooldownRemainingSeconds(null, new Date('invalid'), 120)).toThrow();
    expect(() => cooldownRemainingSeconds(new Date('invalid'), start, 120)).toThrow();
  });
});
