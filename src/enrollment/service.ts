import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { acquireTransactionLock } from '../db/mongo.js';
import { requireService } from '../billing/service.js';
import { requirePublishedMerchantProgram } from '../programs/service.js';
import { activateVerifiedMembership } from '../db/enroll.js';
import { enrollmentStore, type PendingEnrollment } from './store.js';
import { verificationStore } from './verificationStore.js';
export const pendingLifetimeMs = 15 * 60 * 1000;
// A verified browser may resume interrupted delivery; an unverified phone alone grants nothing.
export const verifiedEnrollmentLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const enrollmentHandleSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const digest = (handle: string) =>
  createHash('sha256').update(enrollmentHandleSchema.parse(handle)).digest('hex');
export async function enrollmentEligibility(
  db: Prisma.TransactionClient,
  slug: string,
  now = new Date(),
) {
  const merchant = await db.restaurant.findUnique({ where: { slug }, include: { tiers: true } });
  if (!merchant || merchant.status !== 'ACTIVE')
    throw new AppError(403, 'ENROLLMENT_UNAVAILABLE', 'serviceUnavailable');
  await requireService(db, merchant.id, now);
  const program = await requirePublishedMerchantProgram(db, merchant);
  return { merchant, program };
}
export async function beginEnrollment(
  db: PrismaClient,
  slug: string,
  handle: string,
  details: { name: string; email: string | null; phoneE164: string },
) {
  const id = digest(handle);
  return db.$transaction(async (tx) => {
    const merchant = await tx.restaurant.findUnique({ where: { slug }, select: { id: true } });
    if (!merchant) throw new AppError(403, 'ENROLLMENT_UNAVAILABLE', 'serviceUnavailable');
    await lockRestaurantProgram(tx, merchant.id, 'read');
    await acquireTransactionLock(tx, `pending-enrollment:${id}`);
    const now = new Date();
    await enrollmentEligibility(tx, slug, now);
    const s = enrollmentStore(tx),
      existing = await s.pending.findOne({ _id: id }, s.options);
    if (existing && existing.merchantId !== merchant.id)
      throw new AppError(403, 'FORBIDDEN', 'forbidden');
    if (existing && existing.expiresAt > now && existing.status === 'COMPLETED') {
      if (existing.phoneE164 !== details.phoneE164)
        throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
      return;
    }
    if (existing && existing.expiresAt > now && existing.phoneE164 === details.phoneE164) {
      const verified = verificationStore(tx);
      const approval = await verified.approvals.findOne(
        {
          pendingId: id,
          generation: existing.generation,
          merchantId: merchant.id,
          phoneE164: existing.phoneE164,
          expiresAt: { $gt: now },
        },
        verified.options,
      );
      if (approval) return; // Submitted profile edits must not discard approved evidence.
    }
    if (
      existing &&
      existing.expiresAt > now &&
      existing.status === 'PENDING' &&
      existing.name === details.name &&
      existing.email === details.email &&
      existing.phoneE164 === details.phoneE164
    )
      return;
    const pending: PendingEnrollment = {
      _id: id,
      merchantId: merchant.id,
      ...details,
      generation: randomUUID(),
      createdAt: existing && existing.expiresAt > now ? existing.createdAt : now,
      expiresAt:
        existing && existing.expiresAt > now
          ? new Date(Math.min(existing.expiresAt.getTime(), now.getTime() + pendingLifetimeMs))
          : new Date(now.getTime() + pendingLifetimeMs),
      sendAttempts: existing && existing.expiresAt > now ? (existing.sendAttempts ?? 0) : 0,
      status: 'PENDING',
    };
    await s.pending.replaceOne({ _id: id }, pending, { ...s.options, upsert: true });
  });
}
export async function readPendingEnrollment(db: PrismaClient, slug: string, handle: string) {
  const { merchant } = await enrollmentEligibility(db, slug),
    s = enrollmentStore(db);
  const pending = await s.pending.findOne(
    { _id: digest(handle), merchantId: merchant.id },
    s.options,
  );
  if (!pending || pending.expiresAt <= new Date())
    throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
  return pending;
}
/** Future OTP adapter must verify AND consume its server-side challenge in this transaction.
 * No HTTP endpoint, config bypass, or default successful verifier exists. Never accept a browser boolean.
 * Bind OTP evidence to merchantId, phoneE164, pendingId and generation. Do network/SMS work outside the transaction.
 */
export interface EnrollmentOtpVerifier {
  verifyAndConsume(
    tx: Prisma.TransactionClient,
    binding: { pendingId: string; generation: string; merchantId: string; phoneE164: string },
    proof: unknown,
  ): Promise<{ verifiedAt: Date; approvalId?: string } | null>;
}
export async function finalizeVerifiedEnrollment(
  db: PrismaClient,
  slug: string,
  handle: string,
  proof: unknown,
  verifier?: EnrollmentOtpVerifier,
) {
  if (!verifier) throw new AppError(503, 'OTP_UNAVAILABLE', 'invalidRequest');
  const id = digest(handle);
  return db.$transaction(async (tx) => {
    const merchant = await tx.restaurant.findUnique({ where: { slug }, select: { id: true } });
    if (!merchant) throw new AppError(403, 'ENROLLMENT_UNAVAILABLE', 'serviceUnavailable');
    await lockRestaurantProgram(tx, merchant.id, 'read');
    await acquireTransactionLock(tx, `pending-enrollment:${id}`);
    const now = new Date(),
      s = enrollmentStore(tx);
    await enrollmentEligibility(tx, slug, now);
    const pending = await s.pending.findOne({ _id: id, merchantId: merchant.id }, s.options);
    if (!pending || pending.expiresAt <= now)
      throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
    if (pending.status === 'COMPLETED') return;
    const evidence = await verifier.verifyAndConsume(
      tx,
      {
        pendingId: id,
        generation: pending.generation,
        merchantId: merchant.id,
        phoneE164: pending.phoneE164,
      },
      proof,
    );
    const verifiedNow = new Date();
    if (pending.expiresAt <= verifiedNow)
      throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
    await requireService(tx, merchant.id, verifiedNow);
    if (
      !evidence ||
      !(evidence.verifiedAt instanceof Date) ||
      !Number.isFinite(evidence.verifiedAt.getTime()) ||
      evidence.verifiedAt > verifiedNow ||
      verifiedNow.getTime() - evidence.verifiedAt.getTime() > verifiedEnrollmentLifetimeMs
    )
      throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
    const customerId = await activateVerifiedMembership(tx, {
      restaurantId: merchant.id,
      name: pending.name,
      email: pending.email,
      phoneE164: pending.phoneE164,
      verifiedAt: evidence.verifiedAt,
    });
    await s.pending.updateOne(
      { _id: id, generation: pending.generation },
      {
        $set: {
          status: 'COMPLETED',
          customerId,
          completedAt: now,
          ...(evidence.approvalId ? { verificationApprovalId: evidence.approvalId } : {}),
          expiresAt: new Date(evidence.verifiedAt.getTime() + verifiedEnrollmentLifetimeMs),
        },
      },
      s.options,
    );
    await tx.auditEvent.create({
      data: {
        actorId: '00000000-0000-0000-0000-000000000000',
        restaurantId: merchant.id,
        action: 'ENROLLMENT_MOBILE_VERIFIED',
        subjectId: customerId,
      },
    });
  });
}
export function enrollmentUrl(baseUrl: string, slug: string) {
  return new URL(`/join/${slug}`, baseUrl).href;
}
