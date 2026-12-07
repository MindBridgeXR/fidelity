import type { PrismaClient } from '@prisma/client';
import { mongoContext } from '../src/db/mongo.js';
import { enroll } from '../src/db/enroll.js';
import { audit } from '../src/db/administration.js';
import { seedBillingAcceptance } from './billingAcceptance.js';
/** No application endpoint calls this. Wallet mock mode never grants verification. */
export async function seedCashierAcceptance(db: PrismaClient) {
  if (
    !['development', 'test'].includes(process.env.NODE_ENV ?? '') ||
    !mongoContext(db).database.databaseName.endsWith('_test')
  )
    throw new Error('CASHIER_FIXTURES_REQUIRE_ISOLATED_TEST_DATABASE');
  const billing = await seedBillingAcceptance(db),
    merchant = billing.merchants.find((m) => m.kind === 'paid')!;
  const existing = await db.customer.findUnique({
    where: { restaurantId_phoneE164: { restaurantId: merchant.id, phoneE164: '+97455339991' } },
    include: { pass: true },
  });
  if (
    existing &&
    !(await db.auditEvent.findFirst({
      where: { action: 'TEST_VERIFIED_MEMBERSHIP_CREATED', subjectId: existing.id },
    }))
  )
    throw new Error('RESERVED_VERIFIED_FIXTURE_NOT_OWNED');
  let verified = existing?.pass;
  if (!verified) {
    verified = await enroll(db, merchant.id, 'TEST Verified cashier member', '+97455339991');
    await db.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: verified!.customerId },
        data: { mobileVerifiedAt: new Date() },
      });
      await audit(
        tx,
        billing.platformAdminId,
        merchant.id,
        'TEST_VERIFIED_MEMBERSHIP_CREATED',
        verified!.customerId,
      );
    });
  }
  const unverified = await enroll(
    db,
    merchant.id,
    'TEST Unverified cashier member',
    '+97455339992',
  );
  return {
    merchantId: merchant.id,
    merchantEmail: 'billing-paid@example.test',
    masterEmail: billing.platformAdmin,
    password: billing.password,
    verifiedToken: verified.token,
    unverifiedToken: unverified.token,
    verifiedCardPath: `/card/${verified.token}`,
    unverifiedCardPath: `/card/${unverified.token}`,
  };
}
