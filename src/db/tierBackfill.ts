import type { PrismaClient } from '@prisma/client';
import { compatibleTiers, isFullyRefunded } from '../commerce/tiers.js';
import { cashierStore } from '../cashier/store.js';
import { acquireTransactionLock } from './mongo.js';
import { lockRestaurantProgram } from './programLocks.js';
import { nextPassUpdateTag } from './passUpdates.js';
import { requestWalletDelivery } from './walletDelivery.js';

export function backfillCount(purchases: Parameters<typeof isFullyRefunded>[0][]) {
  return purchases.filter((purchase) => !isFullyRefunded(purchase)).length;
}

/** Explicit operator action only. Never invoked by startup or a customer request. */
export async function backfillTierProgress(
  db: PrismaClient,
  options: { apply?: boolean; restaurantId?: string } = {},
) {
  const merchants = await db.restaurant.findMany({
    where: options.restaurantId ? { id: options.restaurantId } : {},
    include: { tiers: true },
    orderBy: { id: 'asc' },
  });
  const reports = [];
  for (const merchant of merchants) {
    const report = await db.$transaction(async (tx) => {
      if (options.apply) await lockRestaurantProgram(tx, merchant.id, 'write');
      const cards = await tx.pass.findMany({
        where: { customer: { restaurantId: merchant.id } },
        include: {
          purchases: { include: { lines: true, refunds: { include: { lines: true } } } },
          drinkEvents: true,
        },
        orderBy: { id: 'asc' },
      });
      const pending = cards.filter((card) => card.tierProgressVersion !== 1);
      const conversion = await Promise.all(
        pending.map(async (card) => ({
          passId: card.id,
          qualifyingPurchases:
            backfillCount(card.purchases) +
            ((
              await cashierStore(tx)
                .confirmations.aggregate(
                  [
                    { $match: { passId: card.id, merchantId: merchant.id } },
                    {
                      $lookup: {
                        from: 'LoyaltyConfirmationVoid',
                        localField: 'id',
                        foreignField: 'confirmationId',
                        as: 'voids',
                      },
                    },
                    { $match: { 'voids.0': { $exists: false } } },
                    { $count: 'total' },
                  ],
                  cashierStore(tx).options,
                )
                .toArray()
            )[0]?.total ?? 0),
          legacyEventIds: card.drinkEvents
            .filter((event) => !event.purchaseId)
            .map((event) => event.id),
          preservedRewardBalanceMilli: card.rewardBalanceMilli.toString(),
        })),
      );
      if (options.apply && pending.length) {
        for (const card of pending) await acquireTransactionLock(tx, `pass:${card.id}`);
        const tag = await nextPassUpdateTag(tx);
        for (const row of conversion) {
          const card = pending.find((card) => card.id === row.passId)!;
          await tx.pass.update({
            where: { id: row.passId },
            data: {
              qualifyingPurchaseCount: row.qualifyingPurchases,
              tierProgressVersion: 1,
              updateTag: tag,
              lastUpdated: new Date(Math.max(Date.now(), card.lastUpdated.getTime() + 1000)),
            },
          });
          await requestWalletDelivery(tx, row.passId);
        }
        await tx.restaurant.update({
          where: { id: merchant.id },
          data: { cardRevision: { increment: 1 } },
        });
        await tx.auditEvent.create({
          data: {
            actorId: '00000000-0000-0000-0000-000000000000',
            restaurantId: merchant.id,
            action: 'TIER_PROGRESS_BACKFILLED_V1',
            subjectId: merchant.id,
          },
        });
      }
      return {
        restaurantId: merchant.id,
        slug: merchant.slug,
        alreadyConverted: cards.length - pending.length,
        cards: conversion,
        existingTiers: merchant.tiers,
        proposedCompatibleTiers: compatibleTiers(merchant.tiers),
        thresholdReviewRequired: true,
      };
    });
    reports.push(report);
  }
  return { mode: options.apply ? 'apply' : 'dry-run', reports };
}
