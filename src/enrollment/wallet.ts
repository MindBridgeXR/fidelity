import type { PrismaClient } from '@prisma/client';
import { AppError } from '../errors.js';
import { readPendingEnrollment, enrollmentEligibility } from './service.js';
import { verificationHash } from './verification.js';
import { verificationStore } from './verificationStore.js';

/** Both opaque cookies and durable provider evidence are required for initial issuance. */
export async function enrollmentWalletMembership(
  db: PrismaClient,
  slug: string,
  handle: string,
  grant: string | undefined,
  requireRealApproval = false,
) {
  const pending = await readPendingEnrollment(db, slug, handle);
  if (
    pending.status !== 'COMPLETED' ||
    !pending.customerId ||
    !grant ||
    !pending.handoffHash ||
    verificationHash(grant) !== pending.handoffHash ||
    !pending.handoffExpiresAt ||
    pending.handoffExpiresAt <= new Date()
  )
    throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
  const { merchant } = await enrollmentEligibility(db, slug);
  if (requireRealApproval) {
    const store = verificationStore(db);
    const approval =
      pending.verificationApprovalId &&
      (await store.approvals.findOne(
        {
          _id: pending.verificationApprovalId,
          pendingId: pending._id,
          generation: pending.generation,
          merchantId: merchant.id,
          phoneE164: pending.phoneE164,
          assurance: 'TWILIO_VERIFY',
          consumedAt: { $type: 'date' },
        },
        store.options,
      ));
    if (!approval || approval.verifiedAt > new Date())
      throw new AppError(403, 'REAL_VERIFICATION_REQUIRED', 'walletVerificationRequired');
  }
  const customer = await db.customer.findFirst({
    where: { id: pending.customerId, restaurantId: merchant.id, phoneE164: pending.phoneE164 },
    include: { pass: true },
  });
  if (!customer?.pass || !customer.mobileVerifiedAt || customer.mobileVerifiedAt > new Date())
    throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
  return { customer, merchant, pending };
}
