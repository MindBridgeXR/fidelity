import type { LoyaltyProgram } from '@prisma/client';
import { z } from 'zod';
import { publishedTiersSchema } from './tiers.js';
import { AppError } from '../errors.js';
import { iconsFilled, rankForPoints, type Tier } from '../domain/loyalty.js';

export const loyaltySettingsSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    mode: z.literal('TIERS'),
    tiers: publishedTiersSchema,
  })
  .strict();

export function displayPoints(milli: bigint): number {
  return Number(milli) / 1000;
}
export function netDrinks(pass: {
  refundedDrinks: number;
  _count: { drinkEvents: number };
}): number {
  return Math.max(0, pass._count.drinkEvents - pass.refundedDrinks);
}
export function activeReward(program: LoyaltyProgram | null | undefined) {
  return program && program.mode !== 'LEGACY' ? program : null;
}
export function rewardSummary(program: LoyaltyProgram, balance: bigint) {
  return {
    mode: program.mode,
    balanceMilli: balance.toString(),
    rewardCost: displayPoints(program.rewardCostMilli),
    rewardValueMinor: program.rewardValueMinor,
    rewardItemId: program.rewardItemId,
    canRedeem: balance >= program.rewardCostMilli,
    pointsPerCurrency: program.pointsPerCurrency,
  };
}

export function loyaltyPresentation(
  program: LoyaltyProgram | null | undefined,
  balance: bigint,
  drinks: number,
  stampCount: number,
  tiers: Tier[],
) {
  const reward = activeReward(program);
  const rank = rankForPoints(reward ? 0 : drinks, tiers);
  const points = reward ? displayPoints(balance) : drinks;
  const filled = reward
    ? Math.min(
        stampCount,
        Number(((balance > 0n ? balance : 0n) * BigInt(stampCount)) / reward.rewardCostMilli),
      )
    : iconsFilled(drinks, stampCount);
  return {
    rank,
    points,
    iconsFilled: filled,
    ...(reward ? { loyalty: rewardSummary(reward, balance) } : {}),
  };
}

export type PriceLine = { menuItemId: string; unitPriceMinor: number; quantity: number };
export function rewardCalculation(
  program: LoyaltyProgram | null,
  balance: bigint,
  lines: PriceLine[],
  currency: string,
  redeem: boolean,
  legacyDiscountPct: number,
) {
  const subtotalMinor = lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0);
  const quantity = lines.reduce((s, l) => s + l.quantity, 0);
  let discountMinor = Math.round((subtotalMinor * legacyDiscountPct) / 100);
  let redeemedMilli = 0n;
  let rewardItemId: string | null = null;
  if (program) {
    discountMinor = 0;
    if (redeem) {
      if (balance < program.rewardCostMilli)
        throw new AppError(409, 'INSUFFICIENT_POINTS', 'invalidRequest');
      redeemedMilli = program.rewardCostMilli;
      if (program.mode === 'STAMPS') {
        const line = lines.find((l) => l.menuItemId === program.rewardItemId);
        if (!line) throw new AppError(409, 'REWARD_ITEM_REQUIRED', 'invalidRequest');
        rewardItemId = line.menuItemId;
        discountMinor = Math.min(line.unitPriceMinor, program.rewardValueMinor);
      } else discountMinor = Math.min(subtotalMinor, program.rewardValueMinor);
    }
  } else if (redeem) throw new AppError(409, 'REWARD_UNAVAILABLE', 'invalidRequest');
  const totalMinor = subtotalMinor - discountMinor;
  const earnedMilli = !program
    ? 0n
    : program.mode === 'STAMPS'
      ? BigInt(quantity - (rewardItemId ? 1 : 0)) * 1000n
      : (BigInt(totalMinor) * BigInt(program.pointsPerCurrency) * 1000n) /
        BigInt(currency === 'TND' ? 1000 : 100);
  return {
    subtotalMinor,
    quantity,
    discountMinor,
    totalMinor,
    earnedMilli,
    redeemedMilli,
    rewardItemId,
  };
}

/** Stable largest-remainder allocation, reused for historical and new purchases. */
export function lineNetAmounts(
  lines: PriceLine[],
  discountMinor: number,
  rewardItemId: string | null,
): Map<string, number> {
  const gross = lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0);
  const shares = lines.map((l) => {
    const amount = l.unitPriceMinor * l.quantity;
    const weighted = BigInt(amount) * BigInt(discountMinor);
    return {
      id: l.menuItemId,
      amount,
      discount: rewardItemId
        ? l.menuItemId === rewardItemId
          ? discountMinor
          : 0
        : Number(weighted / BigInt(gross)),
      remainder: weighted % BigInt(gross),
    };
  });
  if (!rewardItemId) {
    const remainder = discountMinor - shares.reduce((s, l) => s + l.discount, 0);
    shares.sort((a, b) =>
      a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1,
    );
    for (let i = 0; i < remainder; i++) shares[i]!.discount++;
  }
  return new Map(shares.map((s) => [s.id, s.amount - s.discount]));
}

export function cumulativeAmount(amount: number, returned: number, original: number): number {
  return Number((BigInt(amount) * BigInt(returned)) / BigInt(original));
}
