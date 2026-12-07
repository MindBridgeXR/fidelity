import { z } from 'zod';

const nonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const stampCountSchema = z.number().int().min(1).max(24);
const instantSchema = z.date();

export const tierSchema = z.object({
  name: z.string().trim().min(1).max(60),
  minPoints: nonnegativeInteger,
  discountPct: z.number().int().min(0).max(100),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
});

export const tiersSchema = z
  .array(tierSchema)
  .min(1)
  .superRefine((tiers, ctx) => {
    if (!tiers.some((tier) => tier.minPoints === 0 && tier.discountPct === 0)) {
      ctx.addIssue({ code: 'custom', message: 'A tier at 0 points with 0% discount is required.' });
    }
    if (new Set(tiers.map((tier) => tier.minPoints)).size !== tiers.length) {
      ctx.addIssue({ code: 'custom', message: 'Tier thresholds must be unique.' });
    }
  });

export type Tier = z.infer<typeof tierSchema>;

export function lifetimePoints(events: readonly unknown[]): number {
  return events.length;
}

export function iconsFilled(points: number, stampCount: number): number {
  nonnegativeInteger.parse(points);
  stampCountSchema.parse(stampCount);
  if (points === 0) return 0;
  return points % stampCount || stampCount;
}

export function rankForPoints(points: number, tiers: readonly Tier[]): Tier {
  nonnegativeInteger.parse(points);
  const validTiers = tiersSchema.parse(tiers);
  // A zero-point tier is guaranteed by validation; input order does not matter.
  return validTiers
    .filter((tier) => tier.minPoints <= points)
    .reduce((highest, tier) => (tier.minPoints > highest.minPoints ? tier : highest));
}

export function drinkOutcome(pointsBefore: number, stampCount: number, tiers: readonly Tier[]) {
  const before = rankForPoints(pointsBefore, tiers);
  const points = pointsBefore + 1;
  const after = rankForPoints(points, tiers);
  return {
    appliedDiscountPct: before.discountPct,
    points,
    iconsFilled: iconsFilled(points, stampCount),
    rank: after.name,
    discountPct: after.discountPct,
    rankUp: after.minPoints > before.minPoints,
  };
}

export function cooldownRemainingSeconds(
  lastDrinkAt: Date | null,
  now: Date,
  cooldownSeconds: number,
): number {
  nonnegativeInteger.parse(cooldownSeconds);
  instantSchema.parse(now);
  if (lastDrinkAt === null) return 0;
  instantSchema.parse(lastDrinkAt);
  const elapsed = Math.max(0, now.getTime() - lastDrinkAt.getTime());
  return Math.max(0, Math.ceil(cooldownSeconds - elapsed / 1000));
}
