import { hash } from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';
import { seedRestaurant } from './onboard.js';
import { fixtureTiers } from './tierAcceptance.js';
import { savePlan, assignPlan, recordPayment } from '../src/billing/service.js';
import { billingStore } from '../src/billing/store.js';
import { enroll } from '../src/db/enroll.js';
import { audit } from '../src/db/administration.js';
import { publishMenu } from '../src/db/menu.js';
import { mongoContext } from '../src/db/mongo.js';

export const billingFixturePassword = 'billing-test-only-2026';
export async function seedBillingAcceptance(db: PrismaClient) {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? ''))
    throw new Error('BILLING_FIXTURES_REFUSE_PRODUCTION');
  if (!mongoContext(db).database.databaseName.endsWith('_test'))
    throw new Error('BILLING_FIXTURES_REQUIRE_TEST_DATABASE');
  let platform = await db.staffUser.findUnique({
    where: { email: 'billing-platform@example.test' },
  });
  if (
    platform &&
    !(await db.auditEvent.findFirst({
      where: { actorId: platform.id, action: 'BILLING_TEST_ADMIN_CREATED' },
    }))
  )
    throw new Error('RESERVED_TEST_EMAIL_NOT_OWNED');
  if (!platform) {
    const passwordHash = await hash(billingFixturePassword, 12);
    platform = await db.$transaction(async (tx) => {
      const admin = await tx.staffUser.create({
        data: {
          email: 'billing-platform@example.test',
          name: 'TEST Billing Platform',
          passwordHash,
          role: 'MASTER_ADMIN',
        },
      });
      await audit(tx, admin.id, null, 'BILLING_TEST_ADMIN_CREATED', admin.id);
      return admin;
    });
  }
  const plan = await savePlan(db, platform.id, {
    name: 'TEST DATA ONLY — managed loyalty',
    currency: 'QAR',
    monthly: '100.00',
    annual: '1000.00',
    status: 'ACTIVE',
    idempotencyKey: '00000000-0000-4000-a000-000000000101',
  });
  const merchants = [];
  for (const [kind, phone] of [
    ['paid', '+97455330001'],
    ['unpaid', '+97455330002'],
    ['legacy', '+97455330003'],
  ] as const) {
    let merchant = await db.restaurant.findUnique({ where: { slug: `billing-demo-${kind}` } });
    if (
      merchant &&
      !(await db.auditEvent.findFirst({
        where: { restaurantId: merchant.id, action: 'BILLING_TEST_MERCHANT_CREATED' },
      }))
    )
      throw new Error('RESERVED_TEST_MERCHANT_NOT_OWNED');
    if (!merchant) {
      merchant = await seedRestaurant(db, {
        slug: `billing-demo-${kind}`,
        name: `TEST Billing ${kind}`,
        brandColor: '#284638',
        cooldownSeconds: 0,
        tiers: fixtureTiers,
        staff: [
          {
            name: 'Test Owner',
            email: `billing-${kind}@example.test`,
            password: billingFixturePassword,
            role: 'MERCHANT',
          },
          {
            name: 'Test Cashier',
            email: `billing-${kind}-cashier@example.test`,
            password: billingFixturePassword,
            role: 'MERCHANT',
          },
        ],
      });
      if (kind === 'legacy')
        await db.restaurant.update({ where: { id: merchant.id }, data: { billingPolicy: null } });
      await audit(db, platform.id, merchant.id, 'BILLING_TEST_MERCHANT_CREATED', merchant.id);
    }
    if (!merchant.menuRevision)
      await publishMenu(db, platform.id, merchant.id, {
        revision: 0,
        currency: 'QAR',
        items: [
          { name: 'Coffee', category: 'Drinks', variant: 'Regular', price: '40.00' },
          { name: 'Tea', category: 'Drinks', variant: 'Large', price: '20.00' },
        ],
      });
    const s = billingStore(db);
    if (kind !== 'legacy' && !(await s.agreements.findOne({ _id: merchant.id })))
      await assignPlan(db, platform.id, merchant.id, {
        planId: plan._id,
        interval: 'MONTHLY',
        reason: 'Explicit local billing fixture agreement',
        applyRollout: true,
        expectedRevision: 0,
      });
    if (
      kind === 'paid' &&
      !(await s.payments.findOne({
        merchantId: merchant.id,
        key: '00000000-0000-4000-a000-000000000102',
      }))
    ) {
      const agreement = await s.agreements.findOne({ _id: merchant.id });
      await recordPayment(db, platform.id, merchant.id, {
        idempotencyKey: '00000000-0000-4000-a000-000000000102',
        amount: '100.00',
        currency: 'QAR',
        receivedAt: new Date().toISOString(),
        coverageStart: new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').toISOString(),
        method: 'OTHER',
        externalReference: 'TEST-ONLY-RECEIPT-001',
        notes: 'Synthetic payment fixture; no money was collected.',
        expectedRevision: agreement!.revision,
      });
    }
    let card: string | undefined;
    if (kind !== 'unpaid') {
      const customer = await db.customer.findUnique({
        where: { restaurantId_phoneE164: { restaurantId: merchant.id, phoneE164: phone } },
        include: { pass: true },
      });
      const pass =
        customer?.pass ?? (await enroll(db, merchant.id, `TEST ${kind} Customer`, phone));
      card = `/card/${pass.token}`;
    }
    merchants.push({
      kind,
      id: merchant.id,
      slug: merchant.slug,
      admin: `billing-${kind}@example.test`,
      cashier: `billing-${kind}-cashier@example.test`,
      card,
    });
  }
  return {
    platformAdmin: 'billing-platform@example.test',
    platformAdminId: platform.id,
    password: billingFixturePassword,
    planId: plan._id,
    merchants,
  };
}
