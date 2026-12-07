import type { PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import { restaurantSeedSchema } from './schema.js';
import { lockRestaurantProgram } from '../src/db/programLocks.js';
import { invalidateRestaurantCards } from '../src/db/cardDesign.js';
import { ensureMerchantProgram, lockPrograms } from '../src/programs/service.js';
import { acquireTransactionLock } from '../src/db/mongo.js';

export async function seedRestaurant(db: PrismaClient, input: unknown) {
  const { tiers, staff, ...config } = restaurantSeedSchema.parse(input);
  const staffWithHashes = await Promise.all(
    staff.map(async ({ password, ...user }) => ({
      ...user,
      passwordHash: await hash(password, 12),
    })),
  );

  return db.$transaction(
    async (tx) => {
      await lockPrograms(tx);
      await acquireTransactionLock(tx, `onboarding:${config.slug}`);
      const previous = await tx.restaurant.findUnique({
        where: { slug: config.slug },
        select: { id: true, activeTierProgramId: true },
      });
      if (previous?.activeTierProgramId) {
        const existing = await tx.tier.findMany({
          where: { restaurantId: previous.id },
          orderBy: { minPoints: 'asc' },
        });
        if (
          JSON.stringify(
            existing.map(({ name, minPoints, discountPct, color }) => ({
              name,
              minPoints,
              discountPct,
              color,
            })),
          ) !== JSON.stringify(tiers)
        )
          throw new Error('Use the reusable program editor to change linked tier rules.');
      }
      if (previous) await lockRestaurantProgram(tx, previous.id, 'write');
      const data = {
        ...config,
        logoUrl: config.logoUrl ?? null,
        iconSvg: config.iconSvg ?? null,
        programName: config.programName ?? null,
        cardTagline: config.cardTagline ?? null,
      };
      const restaurant = await tx.restaurant.upsert({
        where: { slug: data.slug },
        create: data,
        update: { ...data, cardRevision: { increment: 1 } },
      });
      await tx.tier.deleteMany({ where: { restaurantId: restaurant.id } });
      await tx.tier.createMany({
        data: tiers.map((tier) => ({ ...tier, restaurantId: restaurant.id })),
      });

      for (const user of staffWithHashes) {
        const existing = await tx.staffUser.findUnique({ where: { email: user.email } });
        if (existing && existing.restaurantId !== restaurant.id) {
          throw new Error('Staff email already belongs to a different restaurant.');
        }
        await tx.staffUser.upsert({
          where: { email: user.email },
          create: { ...user, restaurantId: restaurant.id },
          update: user,
        });
        // Onboarding rewrites listed staff credentials; revoke their old sessions
        // in the same transaction so a password reset takes effect immediately.
        if (existing) await tx.staffSession.deleteMany({ where: { staffUserId: existing.id } });
      }
      await ensureMerchantProgram(
        tx,
        restaurant.id,
        staffWithHashes.length
          ? (await tx.staffUser.findUniqueOrThrow({ where: { email: staffWithHashes[0]!.email } }))
              .id
          : '00000000-0000-0000-0000-000000000000',
      );
      if (previous) await invalidateRestaurantCards(tx, restaurant.id);
      return restaurant;
    },
    { maxWait: 15000, timeout: 30000 },
  );
}
