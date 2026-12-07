import { z } from 'zod';
import type { Tier } from '../domain/loyalty.js';
import { AppError } from '../errors.js';

export const publishedTiersSchema = z
  .array(
    z
      .object({
        name: z.string().trim().min(1).max(60),
        minPoints: z.number().int().min(0).max(1000000),
        discountPct: z.number().int().min(15).max(99),
        color: z.string().regex(/^#[0-9a-f]{6}$/i),
      })
      .strict(),
  )
  .min(1)
  .max(8)
  .superRefine((tiers, ctx) => {
    if (tiers[0]?.minPoints !== 0 || tiers[0]?.discountPct !== 15)
      ctx.addIssue({ code: 'custom', message: 'The starting tier must be 0 purchases and 15%.' });
    const names = new Set<string>();
    tiers.forEach((tier, i) => {
      const key = tier.name.normalize('NFKC').toLowerCase();
      if (names.has(key))
        ctx.addIssue({ code: 'custom', path: [i, 'name'], message: 'Tier names must be unique.' });
      names.add(key);
      const previous = tiers[i - 1];
      if (
        previous &&
        (tier.minPoints <= previous.minPoints || tier.discountPct <= previous.discountPct)
      )
        ctx.addIssue({
          code: 'custom',
          path: [i],
          message: 'Purchase thresholds and discounts must strictly increase.',
        });
    });
  });

/** Never invent higher benefits when displaying an unconverted merchant. */
export function compatibleTiers(tiers: readonly Tier[]): Tier[] {
  const ordered = [...tiers].sort((a, b) => a.minPoints - b.minPoints);
  const first = ordered.find((t) => t.minPoints === 0);
  const result: Tier[] = [
    {
      name: first?.name ?? 'Member',
      minPoints: 0,
      discountPct: 15,
      color: first?.color ?? '#284638',
    },
  ];
  for (const tier of ordered) {
    const last = result.at(-1)!;
    if (
      Number.isInteger(tier.minPoints) &&
      Number.isInteger(tier.discountPct) &&
      tier.minPoints > last.minPoints &&
      tier.discountPct > last.discountPct &&
      tier.discountPct < 100
    )
      result.push(tier);
  }
  return result;
}

export function tierState(count: number, tiers: readonly Tier[]) {
  z.number().int().nonnegative().parse(count);
  const published = compatibleTiers(tiers);
  const rank = published.filter((t) => t.minPoints <= count).at(-1)!;
  const nextTier = published.find((t) => t.minPoints > count) ?? null;
  const progressPurchases = nextTier ? count - rank.minPoints : 0;
  const progressTarget = nextTier ? nextTier.minPoints - rank.minPoints : 0;
  // Small gaps show one icon per purchase. Larger gaps use a bounded visual
  // indicator while the textual purchase counts always remain exact.
  const progressIconCount = nextTier ? Math.min(progressTarget, 24) : 1;
  return {
    rank,
    points: count,
    qualifyingPurchases: count,
    nextTier,
    remainingPurchases: nextTier ? nextTier.minPoints - count : 0,
    progressPurchases,
    progressTarget,
    progressPercent: nextTier
      ? Math.max(0, Math.min(100, (progressPurchases / progressTarget) * 100))
      : 100,
    progressIconCount,
    iconsFilled: nextTier
      ? Math.floor((progressPurchases / progressTarget) * progressIconCount)
      : progressIconCount,
    topTier: nextTier === null,
  };
}

export function qualifyingCount(pass: { qualifyingPurchaseCount?: number }): number {
  return pass.qualifyingPurchaseCount ?? 0;
}
export function requireTierBackfill(pass: { tierProgressVersion?: number }) {
  if (pass.tierProgressVersion !== 1)
    throw new AppError(409, 'TIER_MIGRATION_REQUIRED', 'tierMigrationRequired');
}

export function isFullyRefunded(purchase: {
  lines: { id: string; quantity: number }[];
  refunds: { lines: { purchaseLineId: string; quantity: number }[] }[];
}) {
  const quantities = new Map<string, number>();
  for (const refund of purchase.refunds)
    for (const line of refund.lines)
      quantities.set(
        line.purchaseLineId,
        (quantities.get(line.purchaseLineId) ?? 0) + line.quantity,
      );
  return (
    purchase.lines.length > 0 &&
    purchase.lines.every((line) => (quantities.get(line.id) ?? 0) >= line.quantity)
  );
}

export const tierText = {
  en: {
    progress: 'Tier progress',
    purchases: 'Qualifying purchases',
    top: 'Highest tier reached',
    remaining: 'purchases to the next tier',
    review:
      'Review purchase-count thresholds before publishing. Historical drink-count thresholds may no longer be appropriate.',
    policy:
      'Lifetime qualifying purchases determine your tier. Every confirmed purchase earns one point. Points cannot be redeemed. The current discount applies before any tier upgrade.',
  },
  ar: {
    progress: 'تقدم المستوى',
    purchases: 'عمليات الشراء المؤهلة',
    top: 'تم الوصول إلى أعلى مستوى',
    remaining: 'عمليات شراء للوصول إلى المستوى التالي',
    review:
      'راجع حدود عمليات الشراء قبل النشر. قد لا تناسب حدود عدد المشروبات السابقة النظام الجديد.',
    policy:
      'تحدد عمليات الشراء المؤهلة طوال مدة العضوية مستواك. كل عملية شراء مؤكدة تمنح نقطة واحدة. لا يمكن استبدال النقاط. يطبق الخصم الحالي قبل الترقية إلى مستوى أعلى.',
  },
};
