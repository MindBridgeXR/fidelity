import { qualifyingCount, requireTierBackfill, tierState } from '../commerce/tiers.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma as PrismaTypes, PrismaClient } from '@prisma/client';
import { Prisma } from './compat.js';
import { acquireTransactionLock } from './mongo.js';
import { z } from 'zod';
import { basketSchema } from '../commerce/schemas.js';
import { qualificationCooldown } from './qualification.js';
import { rewardCalculation } from '../commerce/rewards.js';
import { AppError } from '../errors.js';
import { tokenParamsSchema } from '../routes/validation.js';
import { confirmationResultSchema } from './drinks.js';
import { lockRestaurantProgram } from './programLocks.js';
import { nextPassUpdateTag } from './passUpdates.js';
import { requestWalletDelivery } from './walletDelivery.js';
import { requirePublishedMerchantProgram } from '../programs/service.js';
import { requireService } from '../billing/service.js';

export const quoteSchema = tokenParamsSchema
  .extend({ items: basketSchema, redeem: z.boolean().optional() })
  .strict();
export const purchaseSchema = quoteSchema
  .extend({
    idempotencyKey: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    expectedMenuRevision: z.number().int().nonnegative(),
    expectedPoints: z.number().int().nonnegative(),
    expectedPassVersion: z.string().regex(/^\d+$/).optional(),
  })
  .strict();
const purchaseResultSchema = confirmationResultSchema.extend({
  purchaseId: z.string().uuid(),
  currency: z.string(),
  subtotalMinor: z.number(),
  discountMinor: z.number(),
  totalMinor: z.number(),
  quantity: z.number(),
  earnedPoints: z.number().optional(),
  redeemedPoints: z.number().optional(),
});
type Actor = { id: string; restaurantId: string };

async function calculation(
  tx: PrismaTypes.TransactionClient,
  restaurantId: string,
  input: z.infer<typeof quoteSchema>,
) {
  if (input.redeem) throw new AppError(410, 'LOYALTY_MODES_RETIRED', 'invalidRequest');
  const pass = await tx.pass.findFirst({
    where: { token: input.token, customer: { restaurantId } },
    include: {
      customer: {
        include: { restaurant: { include: { tiers: true, currentLoyaltyProgram: true } } },
      },
      _count: { select: { drinkEvents: true } },
      drinkEvents: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  if (!pass) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
  const merchant = pass.customer.restaurant;
  if (merchant.status !== 'ACTIVE') throw new AppError(409, 'MERCHANT_INACTIVE', 'invalidRequest');
  await requireService(tx, restaurantId);
  if (
    !(pass.customer.mobileVerifiedAt instanceof Date) ||
    pass.customer.mobileVerifiedAt > new Date()
  )
    throw new AppError(403, 'MOBILE_VERIFICATION_REQUIRED', 'cashierVerificationRequired');
  await requirePublishedMerchantProgram(tx, merchant);
  if (!merchant.purchaseMode || !merchant.currency)
    throw new AppError(409, 'MENU_REQUIRED', 'invalidRequest');
  const menu = await tx.menuItem.findMany({
    where: { restaurantId, active: true, id: { in: input.items.map((l) => l.menuItemId) } },
  });
  if (menu.length !== input.items.length) throw new AppError(409, 'MENU_CHANGED', 'programChanged');
  const lines = input.items.map((line) => {
    const item = menu.find((m) => m.id === line.menuItemId)!;
    return {
      menuItemId: item.id,
      name: item.name,
      variant: item.variant,
      unitPriceMinor: item.priceMinor,
      quantity: line.quantity,
    };
  });
  requireTierBackfill(pass);
  const program = null;
  const before = tierState(qualifyingCount(pass), merchant.tiers).rank;
  const amounts = rewardCalculation(
    program,
    pass.rewardBalanceMilli,
    lines,
    merchant.currency,
    input.redeem ?? false,
    before.discountPct,
  );
  return {
    pass,
    merchant,
    before,
    lines,
    program,
    ...amounts,
  };
}

export function quotePurchase(
  db: PrismaClient,
  restaurantId: string,
  input: z.infer<typeof quoteSchema>,
) {
  const data = quoteSchema.parse(input);
  return db.$transaction(
    async (tx) => {
      await lockRestaurantProgram(tx, restaurantId, 'read');
      const c = await calculation(tx, restaurantId, data);
      return {
        items: data.items,
        lines: c.lines,
        currency: c.merchant.currency!,
        subtotalMinor: c.subtotalMinor,
        discountMinor: c.discountMinor,
        totalMinor: c.totalMinor,
        quantity: c.quantity,
        pointsToEarn: 1,
        redeemedPoints: 0,
        redeem: data.redeem ?? false,
        appliedDiscountPct: c.before.discountPct,
        expectedRevision: c.merchant.cardRevision,
        expectedMenuRevision: c.merchant.menuRevision,
        expectedPoints: qualifyingCount(c.pass),
        expectedPassVersion: c.pass.updateTag.toString(),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function confirmPurchase(
  db: PrismaClient,
  actor: Actor,
  input: z.infer<typeof purchaseSchema>,
) {
  const data = purchaseSchema.parse(input);
  const inputHash = createHash('sha256')
    .update(
      JSON.stringify({
        ...data,
        items: [...data.items].sort((a, b) => a.menuItemId.localeCompare(b.menuItemId)),
      }),
    )
    .digest('hex');
  return db.$transaction(
    async (tx) => {
      await acquireTransactionLock(tx, `idempotency:${data.idempotencyKey}`);
      await lockRestaurantProgram(tx, actor.restaurantId, 'read');
      const card = await tx.pass.findFirst({
        where: { token: data.token, customer: { restaurantId: actor.restaurantId } },
        select: { id: true },
      });
      if (!card) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
      await acquireTransactionLock(tx, `pass:${card.id}`);
      const previous = await tx.purchase.findUnique({
        where: { idempotencyKey: data.idempotencyKey },
      });
      if (previous) {
        if (
          previous.restaurantId !== actor.restaurantId ||
          previous.staffUserId !== actor.id ||
          previous.passId !== card.id ||
          previous.inputHash !== inputHash
        )
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
        return purchaseResultSchema.parse(previous.result);
      }
      if (
        (await tx.drinkEvent.findUnique({ where: { idempotencyKey: data.idempotencyKey } })) ||
        (await tx.purchaseRefund.findUnique({ where: { idempotencyKey: data.idempotencyKey } }))
      )
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
      const staff = await tx.staffUser.findFirst({
        where: {
          id: actor.id,
          disabled: false,
          OR: [{ restaurantId: actor.restaurantId, role: 'MERCHANT' }, { role: 'MASTER_ADMIN' }],
        },
      });
      if (!staff) throw new AppError(403, 'FORBIDDEN', 'forbidden');
      const c = await calculation(tx, actor.restaurantId, data);
      if (c.merchant.menuRevision !== data.expectedMenuRevision)
        throw new AppError(409, 'MENU_CHANGED', 'programChanged');
      if (
        c.merchant.cardRevision !== data.expectedRevision ||
        qualifyingCount(c.pass) !== data.expectedPoints ||
        data.expectedPassVersion === undefined ||
        (data.expectedPassVersion !== undefined &&
          data.expectedPassVersion !== c.pass.updateTag.toString())
      )
        throw new AppError(409, 'QUOTE_CHANGED', 'programChanged');
      const now = new Date();
      const remaining = qualificationCooldown(
        c.pass.drinkEvents[0]?.createdAt ?? null,
        c.pass.lastLoyaltyConfirmationAt,
        now,
        c.merchant.cooldownSeconds,
      );
      if (remaining > 0)
        throw new AppError(409, 'COOLDOWN', 'cooldownActive', {
          cooldownRemainingSeconds: remaining,
        });
      const display = tierState(qualifyingCount(c.pass) + 1, c.merchant.tiers);
      const after = display.rank;
      const purchaseId = randomUUID();
      const result = purchaseResultSchema.parse({
        purchaseId,
        programRevision: c.merchant.cardRevision,
        customerName: c.pass.customer.name,
        rank: after.name,
        discountPct: after.discountPct,
        points: display.points,
        nextTier: display.nextTier,
        topTier: display.topTier,
        remainingPurchases: display.remainingPurchases,
        progressPurchases: display.progressPurchases,
        progressTarget: display.progressTarget,
        progressIconCount: display.progressIconCount,
        iconsFilled: display.iconsFilled,
        earnedPoints: 1,
        redeemedPoints: 0,
        stampCount: display.progressIconCount,
        cooldownRemainingSeconds: c.merchant.cooldownSeconds,
        rankUp: after.minPoints > c.before.minPoints,
        appliedDiscountPct: c.before.discountPct,
        confirmedAt: now.toISOString(),
        currency: c.merchant.currency,
        subtotalMinor: c.subtotalMinor,
        discountMinor: c.discountMinor,
        totalMinor: c.totalMinor,
        quantity: c.quantity,
      });
      await tx.purchase.create({
        data: {
          id: purchaseId,
          restaurantId: actor.restaurantId,
          passId: c.pass.id,
          staffUserId: actor.id,
          idempotencyKey: data.idempotencyKey,
          inputHash,
          currency: c.merchant.currency!,
          menuRevision: c.merchant.menuRevision,
          programRevision: c.merchant.cardRevision,
          subtotalMinor: c.subtotalMinor,
          discountMinor: c.discountMinor,
          totalMinor: c.totalMinor,
          quantity: c.quantity,
          createdAt: now,
          result,
          loyaltyProgramId: null,
          tierProgramId: c.merchant.activeTierProgramId,
          tierProgramRevision: c.merchant.activeTierProgramRevision,
          tierRulesSnapshot: c.merchant.tiers.map(({ name, minPoints, discountPct, color }) => ({
            name,
            minPoints,
            discountPct,
            color,
          })),
          earnedMilli: c.earnedMilli,
          redeemedMilli: c.redeemedMilli,
          rewardItemId: c.rewardItemId,
          lines: { create: c.lines },
        },
      });
      // Historical reward ledgers are retained; tier purchases never mutate them.
      // One event per actual drink preserves V1 card/wallet/tier arithmetic. Each event
      // belongs to the immutable purchase; only the primary key is externally retriable.
      await tx.drinkEvent.createMany({
        data: Array.from({ length: c.quantity }, (_, i) => ({
          passId: c.pass.id,
          staffUserId: actor.id,
          purchaseId,
          createdAt: now,
          idempotencyKey: i === 0 ? data.idempotencyKey : `${data.idempotencyKey}:${i}`,
        })),
      });
      const updateTag = await nextPassUpdateTag(tx);
      await tx.pass.update({
        where: { id: c.pass.id },
        data: {
          updateTag,
          qualifyingPurchaseCount: { increment: 1 },
          lastUpdated: new Date(
            Math.max(now.getTime(), (Math.floor(c.pass.lastUpdated.getTime() / 1000) + 1) * 1000),
          ),
        },
      });
      await requestWalletDelivery(tx, c.pass.id);
      return result;
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      maxWait: 10000,
      timeout: 15000,
    },
  );
}
