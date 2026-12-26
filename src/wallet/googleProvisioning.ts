import type { PrismaClient } from '@prisma/client';
import { acquireTransactionLock, mongoContext } from '../db/mongo.js';
import { requestWalletDelivery } from '../db/walletDelivery.js';
import { AppError } from '../errors.js';

/** Explicitly requested provisioning, never evidence that a user saved the pass. */
export interface GoogleProvisioning {
  _id: string;
  issuerId: string;
  merchantId: string;
  requestedAt: Date;
}
export function googleProvisioning(db: PrismaClient) {
  return mongoContext(db).database.collection<GoogleProvisioning>('GoogleWalletProvisioning');
}

/** Caller must first authorize the genuine verified enrollment handoff. */
export async function requestGoogleProvisioning(db: PrismaClient, token: string, issuerId: string) {
  return db.$transaction(async (tx) => {
    const pass = await tx.pass.findUnique({ where: { token }, include: { customer: true } });
    if (!pass?.customer.mobileVerifiedAt || pass.customer.mobileVerifiedAt > new Date())
      throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
    await acquireTransactionLock(tx, `pass:${pass.id}`);
    const { database, session } = mongoContext(tx);
    const collection = database.collection<GoogleProvisioning>('GoogleWalletProvisioning');
    const previous = await collection.findOne({ _id: pass.id }, { session });
    if (previous && previous.issuerId !== issuerId)
      throw new AppError(503, 'GOOGLE_ISSUER_CHANGED', 'googleUnavailable');
    if (!previous)
      await collection.insertOne(
        { _id: pass.id, issuerId, merchantId: pass.customer.restaurantId, requestedAt: new Date() },
        { session },
      );
    const job = await tx.walletDelivery.findUnique({
      where: { passId_provider: { passId: pass.id, provider: 'GOOGLE' } },
    });
    if (!previous || !job || job.status === 'FAILED')
      await requestWalletDelivery(tx, pass.id, ['GOOGLE']);
    return { passId: pass.id, objectId: `${issuerId}.${pass.googleObjectId}` };
  });
}
