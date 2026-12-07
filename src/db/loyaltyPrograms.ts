import type { PrismaClient } from '@prisma/client';
import { compatibleTiers } from '../commerce/tiers.js';
import { AppError } from '../errors.js';
export async function readLoyaltySettings(db: PrismaClient, restaurantId: string) {
  const merchant = await db.restaurant.findUniqueOrThrow({
    where: { id: restaurantId },
    include: { tiers: true },
  });
  return {
    revision: merchant.cardRevision,
    mode: 'TIERS',
    tiers: compatibleTiers(merchant.tiers),
    thresholdReviewRequired: true,
  };
}
export async function publishLoyaltyProgram(
  db: PrismaClient,
  actorId: string,
  restaurantId: string,
  input: unknown,
): Promise<never> {
  void db;
  void actorId;
  void restaurantId;
  void input;
  throw new AppError(410, 'LOYALTY_MODES_RETIRED', 'invalidRequest');
}
