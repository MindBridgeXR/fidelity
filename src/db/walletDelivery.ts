import { randomUUID } from 'node:crypto';
import type {
  Prisma,
  PrismaClient,
  WalletDelivery,
  WalletProvider,
  DeliveryStatus,
} from '@prisma/client';
import { acquireTransactionLock, mongoCollection } from './mongo.js';

export async function requestWalletDelivery(
  tx: Prisma.TransactionClient,
  passId: string,
  providers: readonly WalletProvider[] = ['GOOGLE', 'APPLE'],
): Promise<void> {
  await acquireTransactionLock(tx, `pass:${passId}`);
  for (const provider of providers) {
    const existing = await tx.walletDelivery.findUnique({
      where: { passId_provider: { passId, provider } },
    });
    const now = new Date();
    if (!existing) {
      await tx.walletDelivery.create({ data: { id: randomUUID(), passId, provider } });
      continue;
    }
    await tx.walletDelivery.update({
      where: { id: existing.id },
      data: {
        revision: { increment: 1n },
        status: existing.status === 'PROCESSING' ? 'PROCESSING' : 'PENDING',
        attempts: 0,
        availableAt: now,
        lastErrorCode: null,
        updatedAt: now,
      },
    });
  }
}

export async function requestRestaurantWalletDelivery(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  selectedPassIds?: readonly string[],
) {
  const passes = await tx.pass.findMany({
    where: selectedPassIds
      ? { id: { in: [...selectedPassIds] }, customer: { restaurantId } }
      : { customer: { restaurantId } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const pass of passes) await requestWalletDelivery(tx, pass.id);
}

interface DeliveryOutcome {
  job: WalletDelivery;
  success: boolean;
  retryable: boolean;
  maxAttempts: number;
  baseDelayMs: number;
}

export async function claimWalletDelivery(
  db: PrismaClient,
  providers: WalletProvider[],
  maxAttempts: number,
  leaseMs: number,
) {
  const now = new Date();
  const collection = mongoCollection(db, 'walletDelivery');
  const exhausted = await collection.updateMany(
    {
      provider: { $in: providers },
      status: 'PROCESSING',
      lockedUntil: { $lt: now },
      attempts: { $gte: maxAttempts },
    },
    {
      $set: {
        status: 'FAILED',
        leaseToken: null,
        lockedUntil: null,
        lastErrorCode: 'LEASE_EXPIRED',
        updatedAt: now,
      },
    },
  );
  const token = randomUUID();
  const job = await collection.findOneAndUpdate(
    {
      provider: { $in: providers },
      $or: [
        { status: 'PENDING', availableAt: { $lte: now }, attempts: { $lt: maxAttempts } },
        { status: 'PROCESSING', lockedUntil: { $lt: now }, attempts: { $lt: maxAttempts } },
      ],
    },
    {
      $set: {
        status: 'PROCESSING',
        leaseToken: token,
        lockedUntil: new Date(now.getTime() + leaseMs),
        updatedAt: now,
      },
      $inc: { attempts: 1 },
    },
    {
      sort: { availableAt: 1, createdAt: 1, id: 1 },
      returnDocument: 'after',
      includeResultMetadata: false,
    },
  );
  return {
    job: job as unknown as WalletDelivery | null,
    exhausted: exhausted.modifiedCount,
  };
}

export async function renewWalletLease(
  db: PrismaClient,
  job: WalletDelivery,
  leaseMs: number,
): Promise<number> {
  const now = new Date();
  const result = await mongoCollection(db, 'walletDelivery').updateOne(
    {
      _id: job.id,
      leaseToken: job.leaseToken,
      status: 'PROCESSING',
      lockedUntil: { $gt: now },
    },
    { $set: { lockedUntil: new Date(now.getTime() + leaseMs), updatedAt: now } },
  );
  return result.matchedCount;
}

/** Acknowledgements are fenced by both lease token and the claimed revision. */
export async function acknowledgeWalletDelivery(db: PrismaClient, outcome: DeliveryOutcome) {
  const { job, success, retryable, maxAttempts, baseDelayMs } = outcome;
  const canRetry = retryable && job.attempts < maxAttempts;
  const delay = Math.min(baseDelayMs * 2 ** Math.min(job.attempts - 1, 20), 30000);
  const state: DeliveryStatus = success ? 'SUCCEEDED' : canRetry ? 'PENDING' : 'FAILED';
  const errorCode = success
    ? null
    : retryable
      ? 'TRANSIENT_PROVIDER_FAILURE'
      : 'PERMANENT_PROVIDER_FAILURE';
  const now = new Date();
  const collection = mongoCollection(db, 'walletDelivery');
  const updated = await collection.findOneAndUpdate(
    {
      _id: job.id,
      leaseToken: job.leaseToken,
      status: 'PROCESSING',
      lockedUntil: { $gt: now },
    },
    [
      {
        $set: {
          status: {
            $cond: [{ $eq: ['$revision', job.revision] }, state, 'PENDING'],
          },
          attempts: {
            $cond: [{ $eq: ['$revision', job.revision] }, '$attempts', 0],
          },
          availableAt: {
            $cond: [
              { $eq: ['$revision', job.revision] },
              new Date(now.getTime() + (canRetry ? delay : 0)),
              now,
            ],
          },
          lastErrorCode: {
            $cond: [{ $eq: ['$revision', job.revision] }, errorCode, null],
          },
          leaseToken: null,
          lockedUntil: null,
          updatedAt: now,
        },
      },
    ],
    { returnDocument: 'after', includeResultMetadata: false },
  );
  return (updated?.status as DeliveryStatus | undefined) ?? undefined;
}
