import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { enroll } from '../../src/db/enroll.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { quoteRefund, refundPurchase } from '../../src/db/refunds.js';
import { readCardData, loadCard } from '../../src/render/card.js';
import { lookupPass } from '../../src/db/drinks.js';
import { publishCardDesign, settingsFromRestaurant } from '../../src/db/cardDesign.js';
import { designerPreview } from '../../src/cards/preview.js';
import { backfillTierProgress } from '../../src/db/tierBackfill.js';
import { mongoCollection, failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { publishMenu } from '../../src/db/menu.js';
import { publishLoyaltyProgram } from '../../src/db/loyaltyPrograms.js';
import { googlePayload } from '../../src/wallet/payload.js';
import { cardPage } from '../../src/views/card.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { testCertificates } from '../helpers/apple.js';
import { unzipSync } from 'fflate';

describe('tier-only MongoDB transactions', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>;
  let restaurantId: string, actor: { id: string; restaurantId: string }, item: string;
  beforeAll(async () => {
    w = await isolatedDatabase();
    const restaurant = await seedRestaurant(w.db, {
      slug: 'tiers-test',
      name: 'Tier Café',
      cooldownSeconds: 0,
      tiers: [
        { name: 'Member', minPoints: 0, discountPct: 15, color: '#123456' },
        { name: 'Gold', minPoints: 2, discountPct: 20, color: '#654321' },
      ],
      staff: [
        {
          email: 'tiers@example.test',
          name: 'Admin',
          password: 'test-password-123',
          role: 'MERCHANT',
        },
      ],
    });
    restaurantId = restaurant.id;
    const staff = await w.db.staffUser.findUniqueOrThrow({
      where: { email: 'tiers@example.test' },
    });
    actor = { id: staff.id, restaurantId };
    await publishMenu(w.db, actor.id, restaurantId, {
      revision: 0,
      currency: 'QAR',
      items: [{ name: 'Coffee', category: 'Drinks', variant: '', price: '10.00' }],
    });
    item = (await w.db.menuItem.findFirstOrThrow({ where: { restaurantId } })).id;
  }, 60000);
  afterAll(async () => {
    await w?.cleanup();
  });
  const customer = () =>
    enroll(w.db, restaurantId, 'Test Customer', `+974${String(Math.random()).slice(2, 10)}`);
  async function quoted(token: string, quantity = 1) {
    const q = await quotePurchase(w.db, restaurantId, {
      token,
      items: [{ menuItemId: item, quantity }],
    });
    return {
      token,
      items: q.items,
      idempotencyKey: randomUUID(),
      expectedRevision: q.expectedRevision,
      expectedMenuRevision: q.expectedMenuRevision,
      expectedPoints: q.expectedPoints,
      expectedPassVersion: q.expectedPassVersion,
    };
  }
  async function refund(purchaseId: string, quantity: number) {
    const purchase = await w.db.purchase.findUniqueOrThrow({
      where: { id: purchaseId },
      include: { lines: true },
    });
    const lines = [{ purchaseLineId: purchase.lines[0]!.id, quantity }];
    const q = await quoteRefund(w.db, restaurantId, purchaseId, { lines });
    const input = {
      lines,
      idempotencyKey: randomUUID(),
      reason: 'Test refund',
      expectedRefundCount: q.expectedRefundCount,
    };
    const result = await refundPurchase(w.db, actor, purchaseId, input);
    expect(await refundPurchase(w.db, actor, purchaseId, input)).toEqual(result);
    return result;
  }
  it('grants immediate 15%, awards one per basket, and upgrades only the next purchase', async () => {
    const pass = await customer();
    expect((await lookupPass(w.db, restaurantId, pass.token)).discountPct).toBe(15);
    expect((await readCardData(w.db, pass.token))?.points).toBe(0);
    const first = await confirmPurchase(w.db, actor, await quoted(pass.token, 5));
    expect(first).toMatchObject({
      points: 1,
      quantity: 5,
      subtotalMinor: 5000,
      discountMinor: 750,
      totalMinor: 4250,
      appliedDiscountPct: 15,
    });
    const second = await confirmPurchase(w.db, actor, await quoted(pass.token));
    expect(second).toMatchObject({
      points: 2,
      appliedDiscountPct: 15,
      discountPct: 20,
      rankUp: true,
    });
    const thirdQuote = await quotePurchase(w.db, restaurantId, {
      token: pass.token,
      items: [{ menuItemId: item, quantity: 1 }],
    });
    expect(thirdQuote).toMatchObject({ discountMinor: 200, pointsToEarn: 1 });
    expect((await readCardData(w.db, pass.token))?.points).toBe(2);
  });
  it('serializes duplicate and competing confirmations and rolls back all effects on failure', async () => {
    const pass = await customer(),
      input = await quoted(pass.token, 3);
    const results = await Promise.all([1, 2, 3].map(() => confirmPurchase(w.db, actor, input)));
    expect(results[0]).toEqual(results[1]);
    expect((await readCardData(w.db, pass.token))?.points).toBe(1);
    const next = await quoted(pass.token);
    const competing = await Promise.allSettled([
      confirmPurchase(w.db, actor, next),
      confirmPurchase(w.db, actor, { ...next, idempotencyKey: randomUUID() }),
    ]);
    expect(competing.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const fresh = await customer(),
      failure = await quoted(fresh.token);
    failNextMongoOperationForTests('pass.update');
    await expect(confirmPurchase(w.db, actor, failure)).rejects.toThrow();
    expect(await w.db.purchase.count({ where: { passId: fresh.id } })).toBe(0);
    expect((await readCardData(w.db, fresh.token))?.points).toBe(0);
  });
  it('reverses one point once only on full refunds and preserves immutable prices', async () => {
    const pass = await customer();
    await confirmPurchase(w.db, actor, await quoted(pass.token));
    const purchase = await confirmPurchase(w.db, actor, await quoted(pass.token, 4));
    await refund(purchase.purchaseId, 1);
    expect((await readCardData(w.db, pass.token))?.points).toBe(2);
    await refund(purchase.purchaseId, 3);
    expect(await readCardData(w.db, pass.token)).toMatchObject({
      points: 1,
      rank: { discountPct: 15 },
    });
    expect(
      await w.db.purchase.findUniqueOrThrow({ where: { id: purchase.purchaseId } }),
    ).toMatchObject({ totalMinor: 3400, discountMinor: 600 });
    await expect(w.db.purchase.delete({ where: { id: purchase.purchaseId } })).rejects.toThrow(
      'append-only',
    );
  });
  it('previews without progress and publishes revisions with durable wallet updates', async () => {
    const pass = await customer();
    const merchant = await w.db.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      include: { tiers: true },
    });
    const draft = settingsFromRestaurant(merchant);
    draft.tiers[1]!.name = 'Premium';
    const pending = await quoted(pass.token);
    expect((await designerPreview(w.db, merchant, draft, 2, w.cacheDir)).discountPct).toBe(20);
    expect((await readCardData(w.db, pass.token))?.points).toBe(0);
    await publishCardDesign(w.db, restaurantId, draft);
    await expect(confirmPurchase(w.db, actor, pending)).rejects.toMatchObject({
      code: 'QUOTE_CHANGED',
    });
    expect(await w.db.walletDelivery.count({ where: { passId: pass.id } })).toBe(2);
    await expect(
      publishLoyaltyProgram(w.db, actor.id, restaurantId, { mode: 'SPEND' }),
    ).rejects.toMatchObject({ code: 'LOYALTY_MODES_RETIRED' });
    await expect(
      quotePurchase(w.db, restaurantId, {
        token: pass.token,
        items: [{ menuItemId: item, quantity: 1 }],
        redeem: true,
      }),
    ).rejects.toMatchObject({ code: 'LOYALTY_MODES_RETIRED' });
  });
  it('isolates merchants and gives matching card, web, and wallet values', async () => {
    const pass = await customer();
    const other = await seedRestaurant(w.db, { slug: 'other-tier', name: 'Other' });
    await expect(
      quotePurchase(w.db, other.id, {
        token: pass.token,
        items: [{ menuItemId: item, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'CARD_NOT_FOUND' });
    const card = (await loadCard(w.db, pass.token, w.cacheDir))!;
    const payload = googlePayload(
      { ...card, stripHash: 'a'.repeat(64) },
      '1234',
      'https://example.test',
    );
    expect(payload.loyaltyObject.loyaltyPoints?.balance?.int).toBe(0);
    expect(
      payload.loyaltyObject.textModulesData?.find((module) => module.id === 'discount')?.body,
    ).toBe('15%');
    const signer = createAppleSigner(
      testCertificates().credentials,
      'https://loyalty.example',
      w.cacheDir,
    );
    const signed = unzipSync(
      await signer.sign(card, {
        serial: pass.appleSerial,
        authenticationToken: pass.appleAuthToken,
      }),
    );
    const apple = JSON.parse(Buffer.from(signed['pass.json']!).toString());
    expect(
      apple.storeCard.secondaryFields.find((field: { key: string }) => field.key === 'discount')
        .value,
    ).toBe('15%');
    expect(
      apple.storeCard.auxiliaryFields.find((field: { key: string }) => field.key === 'points')
        .value,
    ).toBe(card.points);
    expect(
      cardPage({ ...card, stripHash: 'a'.repeat(64), qrDataUrl: 'data:image/png;base64,' }, 'en', {
        googleMode: 'mock',
        appleMode: 'mock',
      }),
    ).toContain('15%');
    expect(
      cardPage({ ...card, stripHash: 'a'.repeat(64), qrDataUrl: '' }, 'ar', {
        googleMode: 'mock',
        appleMode: 'mock',
      }),
    ).toContain('عمليات الشراء المؤهلة');
  });
  it('dry-runs and backfills recorded purchases idempotently, reporting standalone events', async () => {
    const pass = await customer();
    await confirmPurchase(w.db, actor, await quoted(pass.token, 5));
    const returned = await confirmPurchase(w.db, actor, await quoted(pass.token, 2));
    await refund(returned.purchaseId, 2);
    await w.db.drinkEvent.create({
      data: { passId: pass.id, staffUserId: actor.id, idempotencyKey: randomUUID() },
    });
    await mongoCollection(w.db, 'pass').updateOne(
      { _id: pass.id },
      { $set: { tierProgressVersion: 0, qualifyingPurchaseCount: 0, rewardBalanceMilli: 12345n } },
    );
    await expect(quoted(pass.token)).rejects.toMatchObject({ code: 'TIER_MIGRATION_REQUIRED' });
    const dry = await backfillTierProgress(w.db, { restaurantId });
    const row = dry.reports[0]!.cards.find((row) => row.passId === pass.id)!;
    expect(row.qualifyingPurchases).toBe(1);
    expect(row.legacyEventIds).toHaveLength(1);
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).tierProgressVersion,
    ).toBe(0);
    await backfillTierProgress(w.db, { apply: true, restaurantId });
    expect(
      (await backfillTierProgress(w.db, { apply: true, restaurantId })).reports[0]!.cards,
    ).toHaveLength(0);
    const restored = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    expect(restored).toMatchObject({
      token: pass.token,
      appleSerial: pass.appleSerial,
      googleObjectId: pass.googleObjectId,
      appleAuthToken: pass.appleAuthToken,
      qualifyingPurchaseCount: 1,
      rewardBalanceMilli: 12345n,
    });
  });
  it('retains original reward accounting for historical refunds after conversion', async () => {
    const pass = await customer();
    const program = await w.db.loyaltyProgram.create({
      data: {
        restaurantId,
        revision: 100,
        mode: 'SPEND',
        pointsPerCurrency: 1,
        rewardCostMilli: 10000n,
        rewardValueMinor: 500,
        rewardItemId: null,
      },
    });
    const purchase = await w.db.purchase.create({
      data: {
        restaurantId,
        passId: pass.id,
        staffUserId: actor.id,
        idempotencyKey: randomUUID(),
        inputHash: 'historical',
        currency: 'QAR',
        menuRevision: 1,
        programRevision: 0,
        subtotalMinor: 3000,
        discountMinor: 0,
        totalMinor: 3000,
        quantity: 3,
        result: {},
        loyaltyProgramId: program.id,
        earnedMilli: 30000n,
        redeemedMilli: 0n,
        lines: {
          create: [
            {
              menuItemId: item,
              name: 'Historical coffee',
              variant: '',
              unitPriceMinor: 1000,
              quantity: 3,
            },
          ],
        },
      },
    });
    await w.db.loyaltyEntry.create({
      data: {
        passId: pass.id,
        purchaseId: purchase.id,
        programId: program.id,
        kind: 'EARN',
        amountMilli: 30000n,
      },
    });
    await mongoCollection(w.db, 'pass').updateOne(
      { _id: pass.id },
      { $set: { tierProgressVersion: 0, rewardBalanceMilli: 30000n } },
    );
    await refund(purchase.id, 1);
    expect((await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).rewardBalanceMilli).toBe(
      20000n,
    );
    await backfillTierProgress(w.db, { apply: true, restaurantId });
    expect((await readCardData(w.db, pass.token))?.points).toBe(1);
    await refund(purchase.id, 2);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
      rewardBalanceMilli: 0n,
      qualifyingPurchaseCount: 0,
    });
    expect(
      (await w.db.purchase.findUniqueOrThrow({ where: { id: purchase.id } })).earnedMilli,
    ).toBe(30000n);
  });
  it('publishes a reviewed legacy starting tier even when its normalized preview is unchanged', async () => {
    const merchant = await seedRestaurant(w.db, {
      slug: 'legacy-tier-review',
      name: 'Legacy review',
    });
    const tier = await w.db.tier.findFirstOrThrow({ where: { restaurantId: merchant.id } });
    await w.db.tier.update({ where: { id: tier.id }, data: { discountPct: 0 } });
    const legacy = await w.db.restaurant.findUniqueOrThrow({
      where: { id: merchant.id },
      include: { tiers: true },
    });
    const reviewed = settingsFromRestaurant(legacy);
    expect(reviewed.tiers[0]?.discountPct).toBe(15);
    expect((await publishCardDesign(w.db, merchant.id, reviewed)).changed).toBe(true);
    expect(
      (await w.db.tier.findFirstOrThrow({ where: { restaurantId: merchant.id } })).discountPct,
    ).toBe(15);
  });
});
