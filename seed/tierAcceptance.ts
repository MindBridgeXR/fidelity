import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { seedRestaurant } from './onboard.js';
import { publishMenu } from '../src/db/menu.js';
import { enroll } from '../src/db/enroll.js';
import { quotePurchase, confirmPurchase } from '../src/db/purchases.js';
import { quoteRefund, refundPurchase } from '../src/db/refunds.js';

export const fixturePassword = 'tier-test-only-2026';
export const fixtureTiers = [
  { name: 'Starter', minPoints: 0, discountPct: 15, color: '#284638' },
  { name: 'Silver', minPoints: 2, discountPct: 20, color: '#667788' },
  { name: 'Gold', minPoints: 4, discountPct: 25, color: '#A57615' },
];

/** Guard before any I/O. A separate, explicitly named test database is mandatory. */
export function fixtureTarget(env: NodeJS.ProcessEnv = process.env) {
  if (!['development', 'test'].includes(env.NODE_ENV ?? ''))
    throw new Error('Fixtures require NODE_ENV=development or test; production is refused.');
  if (!env.TIER_FIXTURE_URI)
    throw new Error('Set TIER_FIXTURE_URI explicitly to a separate database ending in _test.');
  const url = new URL(env.TIER_FIXTURE_URI);
  if (
    !['mongodb:', 'mongodb+srv:'].includes(url.protocol) ||
    !decodeURIComponent(url.pathname).endsWith('_test')
  )
    throw new Error('Fixture database must end in _test.');
  if (
    env.MONGODB_URI &&
    new URL(env.MONGODB_URI).pathname === url.pathname &&
    new URL(env.MONGODB_URI).host === url.host
  )
    throw new Error('Fixture database must differ from the application database.');
  return env.TIER_FIXTURE_URI;
}

export async function createTierAcceptanceFixtures(db: PrismaClient) {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? ''))
    throw new Error('Production fixture creation refused.');
  const merchants = [];
  for (const [suffix, phone] of [
    ['a', '+97455001001'],
    ['b', '+97455001002'],
    ['history', '+97455001003'],
  ] as const) {
    const slug = `tier-acceptance-${suffix}`;
    let merchant = await db.restaurant.findUnique({ where: { slug } });
    if (
      merchant &&
      !(await db.auditEvent.findFirst({
        where: { restaurantId: merchant.id, action: 'TIER_ACCEPTANCE_FIXTURE_V1' },
      }))
    )
      throw new Error(
        `Reserved fixture slug ${slug} already exists without an ownership marker. No reset performed.`,
      );
    if (!merchant) {
      merchant = await seedRestaurant(db, {
        slug,
        name: `Tier Acceptance ${suffix.toUpperCase()}`,
        cooldownSeconds: 0,
        tiers: fixtureTiers,
        staff: [
          {
            email: `tier-${suffix}-admin@example.test`,
            name: 'Fixture Admin',
            password: fixturePassword,
            role: 'MERCHANT',
          },
          {
            email: `tier-${suffix}-operator@example.test`,
            name: 'Fixture Operator',
            password: fixturePassword,
            role: 'MERCHANT',
          },
        ],
      });
      await db.restaurant.update({ where: { id: merchant.id }, data: { billingPolicy: null } }); // Explicit pre-rollout fixture; never production.
      await db.auditEvent.create({
        data: {
          restaurantId: merchant.id,
          actorId: '00000000-0000-0000-0000-000000000000',
          subjectId: merchant.id,
          action: 'TIER_ACCEPTANCE_FIXTURE_V1',
        },
      });
    }
    const actor = await db.staffUser.findUniqueOrThrow({
      where: { email: `tier-${suffix}-admin@example.test` },
    });
    if (!merchant.menuRevision)
      await publishMenu(db, actor.id, merchant.id, {
        revision: 0,
        currency: 'QAR',
        items: [
          { name: 'Coffee', category: 'Drinks', variant: 'Regular', price: '20.00' },
          { name: 'Coffee', category: 'Drinks', variant: 'Large', price: '40.00' },
          { name: 'Tea', category: 'Drinks', variant: 'Regular', price: '10.00' },
        ],
      });
    const pass = await enroll(db, merchant.id, `Fixture Customer ${suffix.toUpperCase()}`, phone);
    const items = await db.menuItem.findMany({
      where: { restaurantId: merchant.id, active: true },
    });
    if (
      suffix === 'history' &&
      !(await db.auditEvent.findFirst({
        where: { restaurantId: merchant.id, action: 'TIER_HISTORY_FIXTURE_V1' },
      }))
    ) {
      // Stable request keys also make interrupted fixture creation resumable.
      const key = (label: string) => {
        const h = createHash('sha256').update(`${merchant!.id}:${label}`).digest('hex');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
      };
      for (const [index, quantity] of [2, 4, 2].entries()) {
        const idempotencyKey = key(`purchase-${index}`);
        let purchase = await db.purchase.findUnique({ where: { idempotencyKey } });
        if (!purchase) {
          const q = await quotePurchase(db, merchant.id, {
            token: pass.token,
            items:
              index === 0
                ? [
                    { menuItemId: items[0]!.id, quantity: 1 },
                    { menuItemId: items[2]!.id, quantity: 1 },
                  ]
                : [{ menuItemId: items[0]!.id, quantity }],
          });
          const input = {
            token: pass.token,
            items: q.items,
            idempotencyKey,
            expectedRevision: q.expectedRevision,
            expectedMenuRevision: q.expectedMenuRevision,
            expectedPoints: q.expectedPoints,
            expectedPassVersion: q.expectedPassVersion,
          };
          const result = await confirmPurchase(
            db,
            { id: actor.id, restaurantId: merchant.id },
            input,
          );
          await confirmPurchase(db, { id: actor.id, restaurantId: merchant.id }, input);
          purchase = await db.purchase.findUniqueOrThrow({ where: { id: result.purchaseId } });
        }
        if (
          index > 0 &&
          !(await db.purchaseRefund.findUnique({
            where: { idempotencyKey: key(`refund-${index}`) },
          }))
        ) {
          const line = await db.purchaseLine.findFirstOrThrow({
            where: { purchaseId: purchase.id },
          });
          const lines = [{ purchaseLineId: line.id, quantity: index === 1 ? 1 : quantity }];
          const quote = await quoteRefund(db, merchant.id, purchase.id, { lines });
          await refundPurchase(db, { id: actor.id, restaurantId: merchant.id }, purchase.id, {
            lines,
            reason: 'Historical fixture refund',
            idempotencyKey: key(`refund-${index}`),
            expectedRefundCount: quote.expectedRefundCount,
          });
        }
      }
      await db.$transaction(async (tx) => {
        await tx.drinkEvent.create({
          data: { passId: pass.id, staffUserId: actor.id, idempotencyKey: key('unmatched-event') },
        });
        await tx.pass.update({
          where: { id: pass.id },
          data: { tierProgressVersion: 0, qualifyingPurchaseCount: 0, rewardBalanceMilli: 10000n },
        });
        await tx.auditEvent.create({
          data: {
            restaurantId: merchant!.id,
            actorId: actor.id,
            subjectId: pass.id,
            action: 'TIER_HISTORY_FIXTURE_V1',
          },
        });
      });
    }
    merchants.push({
      slug,
      restaurantId: merchant.id,
      admin: actor.email,
      operator: `tier-${suffix}-operator@example.test`,
      card: `/card/${pass.token}`,
      token: pass.token,
      history: suffix === 'history',
    });
  }
  return { password: fixturePassword, merchants };
}
