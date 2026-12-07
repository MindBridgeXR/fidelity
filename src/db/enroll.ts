import { randomBytes } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { MongoDuplicateKeyError } from './mongo.js';
import { nextPassUpdateTag } from './passUpdates.js';
import { requestWalletDelivery } from './walletDelivery.js';
import { lockRestaurantProgram } from './programLocks.js';
import { requireService } from '../billing/service.js';
import { acquireTransactionLock } from './mongo.js';

async function createMembership(
  tx: Prisma.TransactionClient,
  data: {
    restaurantId: string;
    name: string;
    phoneE164: string;
    email?: string | null;
    mobileVerifiedAt?: Date;
  },
) {
  const updateTag = await nextPassUpdateTag(tx);
  const customer = await tx.customer.create({
    data: {
      ...data,
      pass: {
        create: {
          token: randomBytes(16).toString('base64url'),
          appleAuthToken: randomBytes(32).toString('base64url'),
          updateTag,
        },
      },
    },
    include: { pass: true },
  });
  await requestWalletDelivery(tx, customer.pass!.id);
  return customer;
}

/** Internal OTP-completion boundary only; caller owns the merchant/pending transaction. */
export async function activateVerifiedMembership(
  tx: Prisma.TransactionClient,
  data: {
    restaurantId: string;
    name: string;
    phoneE164: string;
    email: string | null;
    verifiedAt: Date;
  },
) {
  const { verifiedAt, ...identity } = data;
  await acquireTransactionLock(tx, `membership:${data.restaurantId}:${data.phoneE164}`);
  const existing = await tx.customer.findUnique({
    where: {
      restaurantId_phoneE164: { restaurantId: data.restaurantId, phoneE164: data.phoneE164 },
    },
    include: { pass: true },
  });
  if (existing) {
    if (!existing.pass) throw new Error('MEMBERSHIP_PASS_MISSING');
    if (!existing.mobileVerifiedAt || existing.mobileVerifiedAt > new Date()) {
      await tx.customer.update({
        where: { id: existing.id },
        data: { mobileVerifiedAt: verifiedAt },
      });
      await tx.pass.update({
        where: { id: existing.pass.id },
        data: {
          updateTag: await nextPassUpdateTag(tx),
          lastUpdated: new Date(Math.max(Date.now(), existing.pass.lastUpdated.getTime() + 1000)),
        },
      });
      await requestWalletDelivery(tx, existing.pass.id);
    }
    return existing.id;
  }
  return (await createMembership(tx, { ...identity, mobileVerifiedAt: verifiedAt })).id;
}

export async function enroll(
  db: PrismaClient,
  restaurantId: string,
  name: string,
  phoneE164: string,
) {
  const where = { restaurantId_phoneE164: { restaurantId, phoneE164 } };
  const existing = await db.customer.findUnique({ where, include: { pass: true } });
  if (existing?.pass) return existing.pass;

  try {
    // The nested write is atomic: no customer can be committed without its pass.
    const customer = await db.$transaction(
      async (tx) => {
        await lockRestaurantProgram(tx, restaurantId, 'read');
        await requireService(tx, restaurantId);
        return createMembership(tx, { restaurantId, name, phoneE164 });
      },
      { maxWait: 10000, timeout: 15000 },
    );
    return customer.pass!;
  } catch (error) {
    // A concurrent sign-up may have committed the same normalized phone first.
    if (error instanceof MongoDuplicateKeyError) {
      const winner = await db.customer.findUnique({ where, include: { pass: true } });
      if (winner?.pass) return winner.pass;
    }
    throw error;
  }
}
