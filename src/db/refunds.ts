import { qualifyingCount, tierState } from '../commerce/tiers.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Prisma as PrismaRuntime } from './compat.js';
import { acquireTransactionLock } from './mongo.js';
import { z } from 'zod';
import { cumulativeAmount, displayPoints, lineNetAmounts } from '../commerce/rewards.js';
import { AppError } from '../errors.js';
import { audit } from './administration.js';
import { lockRestaurantProgram } from './programLocks.js';
import { nextPassUpdateTag } from './passUpdates.js';
import { requestWalletDelivery } from './walletDelivery.js';

export const refundQuoteSchema = z
  .object({
    lines: z
      .array(
        z
          .object({ purchaseLineId: z.string().uuid(), quantity: z.number().int().min(1).max(50) })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict()
  .refine((v) => new Set(v.lines.map((l) => l.purchaseLineId)).size === v.lines.length);
export const refundSchema = z
  .object({
    lines: refundQuoteSchema.innerType().shape.lines,
    idempotencyKey: z.string().uuid(),
    reason: z.string().trim().min(3).max(300),
    expectedRefundCount: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => new Set(v.lines.map((l) => l.purchaseLineId)).size === v.lines.length);

async function calculateRefund(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  purchaseId: string,
  lines: z.infer<typeof refundQuoteSchema>['lines'],
) {
  const purchase = await tx.purchase.findFirst({
    where: { id: purchaseId, restaurantId },
    include: { lines: true, loyaltyProgram: true, refunds: { include: { lines: true } } },
  });
  if (!purchase) throw new AppError(404, 'NOT_FOUND', 'notFound');
  const netAmounts = lineNetAmounts(purchase.lines, purchase.discountMinor, purchase.rewardItemId);
  const returned = new Map<string, number>();
  for (const refund of purchase.refunds)
    for (const line of refund.lines)
      returned.set(line.purchaseLineId, (returned.get(line.purchaseLineId) ?? 0) + line.quantity);
  const newLines = lines.map((line) => {
    const original = purchase.lines.find((l) => l.id === line.purchaseLineId);
    if (!original) throw new AppError(404, 'NOT_FOUND', 'notFound');
    const before = returned.get(original.id) ?? 0;
    if (line.quantity + before > original.quantity)
      throw new AppError(409, 'REFUND_EXCEEDS_PURCHASE', 'invalidRequest');
    const net = netAmounts.get(original.menuItemId)!;
    return {
      ...line,
      totalMinor:
        cumulativeAmount(net, before + line.quantity, original.quantity) -
        cumulativeAmount(net, before, original.quantity),
    };
  });
  for (const line of newLines)
    returned.set(line.purchaseLineId, (returned.get(line.purchaseLineId) ?? 0) + line.quantity);
  const quantity = newLines.reduce((s, l) => s + l.quantity, 0);
  const totalMinor = newLines.reduce((s, l) => s + l.totalMinor, 0);
  const allReturned = purchase.lines.every((l) => returned.get(l.id) === l.quantity);
  const refundedCash = purchase.refunds.reduce((s, r) => s + r.totalMinor, 0) + totalMinor;
  let totalEarnedReversal = 0n;
  if (purchase.loyaltyProgram?.mode === 'SPEND' && purchase.totalMinor > 0)
    totalEarnedReversal =
      (purchase.earnedMilli * BigInt(refundedCash)) / BigInt(purchase.totalMinor);
  else if (purchase.loyaltyProgram?.mode === 'STAMPS') {
    const paidUnitsReturned = purchase.lines.reduce(
      (sum, line) =>
        sum +
        Math.min(
          returned.get(line.id) ?? 0,
          line.quantity - (purchase.rewardItemId === line.menuItemId ? 1 : 0),
        ),
      0,
    );
    totalEarnedReversal = BigInt(paidUnitsReturned) * 1000n;
  }
  // Completing the refund always reverses the exact saved accrual, including rounding.
  if (allReturned) totalEarnedReversal = purchase.earnedMilli;
  const earnedReversedMilli =
    totalEarnedReversal - purchase.refunds.reduce((s, r) => s + r.earnedReversedMilli, 0n);
  const redeemedRestoredMilli = allReturned ? purchase.redeemedMilli : 0n;
  return {
    purchase,
    lines: newLines,
    quantity,
    totalMinor,
    earnedReversedMilli,
    redeemedRestoredMilli,
    allReturned,
  };
}

export function quoteRefund(
  db: PrismaClient,
  restaurantId: string,
  purchaseId: string,
  input: z.infer<typeof refundQuoteSchema>,
) {
  const data = refundQuoteSchema.parse(input);
  return db.$transaction(
    async (tx) => {
      const c = await calculateRefund(tx, restaurantId, purchaseId, data.lines);
      const pass = await tx.pass.findUniqueOrThrow({ where: { id: c.purchase.passId } });
      return {
        currency: c.purchase.currency,
        totalMinor: c.totalMinor,
        pointsToReverse: displayPoints(c.earnedReversedMilli),
        pointsToRestore: displayPoints(c.redeemedRestoredMilli),
        expectedRefundCount: c.purchase.refunds.length,
        fullRefund: c.allReturned,
        qualifyingProgressToReverse: pass.tierProgressVersion === 1 && c.allReturned ? 1 : 0,
      };
    },
    { isolationLevel: PrismaRuntime.TransactionIsolationLevel.RepeatableRead },
  );
}

export function refundPurchase(
  db: PrismaClient,
  actor: { id: string; restaurantId: string },
  purchaseId: string,
  input: z.infer<typeof refundSchema>,
) {
  const data = refundSchema.parse(input);
  const inputHash = createHash('sha256')
    .update(
      JSON.stringify({
        purchaseId,
        ...data,
        lines: [...data.lines].sort((a, b) => a.purchaseLineId.localeCompare(b.purchaseLineId)),
      }),
    )
    .digest('hex');
  return db.$transaction(
    async (tx) => {
      await acquireTransactionLock(tx, `idempotency:${data.idempotencyKey}`);
      await lockRestaurantProgram(tx, actor.restaurantId, 'read');
      const authorized = await tx.staffUser.findFirst({
        where: {
          id: actor.id,
          disabled: false,
          OR: [{ restaurantId: actor.restaurantId, role: 'MERCHANT' }, { role: 'MASTER_ADMIN' }],
        },
      });
      if (!authorized) throw new AppError(403, 'FORBIDDEN', 'forbidden');
      const purchase = await tx.purchase.findFirst({
        where: { id: purchaseId, restaurantId: actor.restaurantId },
      });
      if (!purchase) throw new AppError(404, 'NOT_FOUND', 'notFound');
      await acquireTransactionLock(tx, `pass:${purchase.passId}`);
      const previous = await tx.purchaseRefund.findUnique({
        where: { idempotencyKey: data.idempotencyKey },
      });
      if (previous) {
        if (
          previous.purchaseId !== purchaseId ||
          previous.actorId !== actor.id ||
          previous.inputHash !== inputHash
        )
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
        return previous.result;
      }
      if (
        (await tx.purchase.findUnique({ where: { idempotencyKey: data.idempotencyKey } })) ||
        (await tx.drinkEvent.findUnique({ where: { idempotencyKey: data.idempotencyKey } }))
      )
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
      const c = await calculateRefund(tx, actor.restaurantId, purchaseId, data.lines);
      if (c.purchase.refunds.length !== data.expectedRefundCount)
        throw new AppError(409, 'REFUND_CHANGED', 'programChanged');
      const pass = await tx.pass.findUniqueOrThrow({ where: { id: purchase.passId } });
      const balance = pass.rewardBalanceMilli - c.earnedReversedMilli + c.redeemedRestoredMilli;
      const reverseProgress =
        pass.tierProgressVersion === 1 &&
        c.allReturned &&
        !c.purchase.refunds.some(
          (refund) => (refund.result as { fullRefund?: boolean })?.fullRefund,
        );
      const progress = qualifyingCount(pass) - (reverseProgress ? 1 : 0);
      if (progress < 0) throw new AppError(409, 'TIER_MIGRATION_REQUIRED', 'programChanged');
      const merchant = await tx.restaurant.findUniqueOrThrow({
        where: { id: actor.restaurantId },
        include: { tiers: true },
      });
      const currentTier = tierState(progress, merchant.tiers);
      const refundId = randomUUID();
      const result = {
        refundId,
        purchaseId,
        currency: purchase.currency,
        totalMinor: c.totalMinor,
        quantity: c.quantity,
        pointsReversed: displayPoints(c.earnedReversedMilli),
        pointsRestored: displayPoints(c.redeemedRestoredMilli),
        rewardBalance: displayPoints(balance),
        fullRefund: c.allReturned,
        qualifyingPurchases: progress,
        qualifyingProgressReversed: reverseProgress ? 1 : 0,
        tier: currentTier.rank.name,
        discountPct: currentTier.rank.discountPct,
      };
      await tx.purchaseRefund.create({
        data: {
          id: refundId,
          purchaseId,
          actorId: actor.id,
          idempotencyKey: data.idempotencyKey,
          inputHash,
          reason: data.reason,
          quantity: c.quantity,
          totalMinor: c.totalMinor,
          earnedReversedMilli: c.earnedReversedMilli,
          redeemedRestoredMilli: c.redeemedRestoredMilli,
          result,
          lines: { create: c.lines },
        },
      });
      if (purchase.loyaltyProgramId) {
        if (c.earnedReversedMilli > 0n)
          await tx.loyaltyEntry.create({
            data: {
              passId: pass.id,
              purchaseId,
              refundId,
              programId: purchase.loyaltyProgramId,
              kind: 'REFUND_EARN',
              amountMilli: -c.earnedReversedMilli,
            },
          });
        if (c.redeemedRestoredMilli > 0n)
          await tx.loyaltyEntry.create({
            data: {
              passId: pass.id,
              purchaseId,
              refundId,
              programId: purchase.loyaltyProgramId,
              kind: 'REFUND_REDEEM',
              amountMilli: c.redeemedRestoredMilli,
            },
          });
      }
      const updateTag = await nextPassUpdateTag(tx);
      await tx.pass.update({
        where: { id: pass.id },
        data: {
          rewardBalanceMilli: balance,
          ...(reverseProgress ? { qualifyingPurchaseCount: { decrement: 1 } } : {}),
          refundedDrinks: { increment: c.quantity },
          updateTag,
          lastUpdated: new Date(
            Math.max(Date.now(), (Math.floor(pass.lastUpdated.getTime() / 1000) + 1) * 1000),
          ),
        },
      });
      await requestWalletDelivery(tx, pass.id);
      await audit(tx, actor.id, actor.restaurantId, 'PURCHASE_REFUNDED', refundId);
      return result;
    },
    {
      isolationLevel: PrismaRuntime.TransactionIsolationLevel.ReadCommitted,
      maxWait: 10000,
      timeout: 15000,
    },
  );
}
