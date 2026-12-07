import { qualifyingCount, tierState } from '../commerce/tiers.js';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from './compat.js';
import { acquireTransactionLock } from './mongo.js';
import { z } from 'zod';
import { qualificationCooldown } from './qualification.js';
import { AppError } from '../errors.js';
import { entitlement } from '../billing/service.js';

import { lockRestaurantProgram } from './programLocks.js';

export const lookupResultSchema = z.object({
  nextTier: z
    .object({ name: z.string(), minPoints: z.number(), discountPct: z.number(), color: z.string() })
    .nullable()
    .optional(),
  remainingPurchases: z.number().optional(),
  progressPurchases: z.number().optional(),
  progressTarget: z.number().optional(),
  progressIconCount: z.number().optional(),
  topTier: z.boolean().optional(),
  programRevision: z.number().int().nonnegative().optional(),
  customerName: z.string(),
  rank: z.string(),
  discountPct: z.number(),
  points: z.number(),
  iconsFilled: z.number(),
  stampCount: z.number(),
  cooldownRemainingSeconds: z.number(),
  loyalty: z
    .object({
      mode: z.enum(['LEGACY', 'SPEND', 'STAMPS']),
      balanceMilli: z.string(),
      rewardCost: z.number(),
      rewardValueMinor: z.number(),
      rewardItemId: z.string().nullable(),
      canRedeem: z.boolean(),
      pointsPerCurrency: z.number(),
    })
    .optional(),
});
export const confirmationResultSchema = lookupResultSchema.extend({
  rankUp: z.boolean(),
  appliedDiscountPct: z.number(),
  confirmedAt: z.string().datetime(),
});
export type ConfirmationResult = z.infer<typeof confirmationResultSchema>;
type Actor = { id: string; restaurantId: string };

export async function lookupPass(db: PrismaClient, restaurantId: string, token: string) {
  const pass = await db.pass.findFirst({
    where: { token, customer: { restaurantId } },
    include: {
      customer: {
        include: { restaurant: { include: { tiers: true, currentLoyaltyProgram: true } } },
      },
      drinkEvents: { orderBy: { createdAt: 'desc' }, take: 1 },
      _count: { select: { drinkEvents: true } },
    },
  });
  if (!pass) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
  const restaurant = pass.customer.restaurant;
  if (restaurant.status !== 'ACTIVE')
    throw new AppError(409, 'MERCHANT_INACTIVE', 'invalidRequest');
  const display = tierState(qualifyingCount(pass), restaurant.tiers);
  const service = await entitlement(db, restaurantId);
  const { points, rank } = display;
  return {
    purchaseMode: true,
    serviceAvailable: service.available,
    programRevision: restaurant.cardRevision,
    customerName: pass.customer.name,
    rank: rank.name,
    discountPct: rank.discountPct,
    points,
    iconsFilled: display.iconsFilled,
    nextTier: display.nextTier,
    remainingPurchases: display.remainingPurchases,
    progressPurchases: display.progressPurchases,
    progressTarget: display.progressTarget,
    progressIconCount: display.progressIconCount,
    topTier: display.topTier,
    stampCount: display.progressIconCount,
    cooldownRemainingSeconds: qualificationCooldown(
      pass.drinkEvents[0]?.createdAt ?? null,
      pass.lastLoyaltyConfirmationAt,
      new Date(),
      restaurant.cooldownSeconds,
    ),
  };
}

export async function confirmDrink(
  db: PrismaClient,
  actor: Actor,
  token: string,
  idempotencyKey: string,
  expectedRevision?: number,
): Promise<ConfirmationResult> {
  void expectedRevision;
  return db.$transaction(
    async (tx) => {
      await acquireTransactionLock(tx, `idempotency:${idempotencyKey}`);
      await lockRestaurantProgram(tx, actor.restaurantId, 'read');
      const card = await tx.pass.findFirst({
        where: { token, customer: { restaurantId: actor.restaurantId } },
        select: { id: true },
      });
      const id = card?.id;
      if (!id) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
      await acquireTransactionLock(tx, `pass:${id}`);
      const previous = await tx.drinkEvent.findUnique({ where: { idempotencyKey } });
      if (previous) {
        if (
          previous.passId !== id ||
          previous.staffUserId !== actor.id ||
          !previous.result ||
          previous.purchaseId
        ) {
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
        }
        return confirmationResultSchema.parse(previous.result);
      }
      if (await tx.purchaseRefund.findUnique({ where: { idempotencyKey } }))
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');

      // New confirmations must record a priced purchase. Historical retries above remain valid.
      throw new AppError(409, 'PURCHASE_REQUIRED', 'invalidRequest');
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      maxWait: 10000,
      timeout: 15000,
    },
  );
}
