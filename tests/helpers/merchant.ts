import type { PrismaClient } from '@prisma/client';
import { seedRestaurant as seed } from '../../seed/onboard.js';
import { mongoContext } from '../../src/db/mongo.js';
import { audit } from '../../src/db/administration.js';

/** Existing loyalty suites model merchants created before subscription rollout. */
export async function markLegacyFixture(db: PrismaClient, id: string) {
  if (process.env.NODE_ENV !== 'test' || !mongoContext(db).database.databaseName.endsWith('_test'))
    throw new Error('LEGACY_FIXTURE_TEST_DATABASE_REQUIRED');
  await db.$transaction(async (tx) => {
    await tx.restaurant.update({ where: { id }, data: { billingPolicy: null } });
    await audit(
      tx,
      '00000000-0000-0000-0000-000000000000',
      id,
      'TEST_FIXTURE_LEGACY_ROLLOUT_STATE',
      id,
    );
  });
}
export async function seedRestaurant(db: PrismaClient, input: unknown) {
  const merchant = await seed(db, input);
  await markLegacyFixture(db, merchant.id);
  return { ...merchant, billingPolicy: null };
}
