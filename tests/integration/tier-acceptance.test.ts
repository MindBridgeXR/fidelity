import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';
import { createTierAcceptanceFixtures, fixturePassword } from '../../seed/tierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { lookupPass } from '../../src/db/drinks.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { quoteRefund, refundPurchase } from '../../src/db/refunds.js';
import { readCardData, loadCard } from '../../src/render/card.js';
import { googlePayload } from '../../src/wallet/payload.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { testCertificates } from '../helpers/apple.js';
import { unzipSync } from 'fflate';
import { settingsFromRestaurant } from '../../src/db/cardDesign.js';
import { designerPreview } from '../../src/cards/preview.js';
import { cardStrip } from '../../src/cards/presentation.js';
import { backfillTierProgress } from '../../src/db/tierBackfill.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { DeliveryWorker } from '../../src/wallet/delivery.js';

describe('tier acceptance workflows on the actual MongoDB replica set', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>;
  let fixtures: Awaited<ReturnType<typeof createTierAcceptanceFixtures>>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let a: (typeof fixtures.merchants)[number], b: typeof a;
  let actor: { id: string; restaurantId: string };
  let admin: Awaited<ReturnType<typeof staffLogin>>, other: typeof admin, operator: typeof admin;
  let items: Awaited<ReturnType<typeof w.db.menuItem.findMany>>;
  beforeAll(async () => {
    w = await isolatedDatabase();
    fixtures = await createTierAcceptanceFixtures(w.db);
    [a, b] = [fixtures.merchants[0]!, fixtures.merchants[1]!];
    actor = {
      id: (await w.db.staffUser.findUniqueOrThrow({ where: { email: a.admin } })).id,
      restaurantId: a.restaurantId,
    };
    items = await w.db.menuItem.findMany({ where: { restaurantId: a.restaurantId } });
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        STRIP_CACHE_DIR: w.cacheDir,
        LOG_LEVEL: 'silent',
      }),
    });
    admin = await staffLogin(app, a.admin, fixturePassword);
    other = await staffLogin(app, b.admin, fixturePassword);
    operator = await staffLogin(app, a.operator, fixturePassword);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  const fresh = () =>
    enroll(
      w.db,
      a.restaurantId,
      `Acceptance ${randomUUID()}`,
      `+974${String(Math.random()).slice(2, 10)}`,
    );
  const coffee = () => items.find((item) => item.variant === 'Regular' && item.name === 'Coffee')!;
  const tea = () => items.find((item) => item.name === 'Tea')!;
  const large = () => items.find((item) => item.variant === 'Large')!;
  async function input(token: string, basket = [{ menuItemId: large().id, quantity: 1 }]) {
    const q = await quotePurchase(w.db, a.restaurantId, { token, items: basket });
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
  const post = (url: string, payload: object, headers: Record<string, string> = admin) =>
    app.inject({ method: 'POST', url, headers, payload });

  it('03 lookup and actual QR-token lookup earn nothing; arbitrary URLs and another merchant fail', async () => {
    const pass = await fresh();
    const before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    for (let i = 0; i < 3; i++)
      expect((await post('/api/staff/lookup', { token: pass.token })).json()).toMatchObject({
        points: 0,
        rank: 'Starter',
        discountPct: 15,
        remainingPurchases: 2,
      });
    expect((await app.inject(`/card/${pass.token}/google`)).statusCode).toBe(200);
    expect((await app.inject(`/card/${pass.token}/apple.pkpass`)).statusCode).toBe(200);
    expect(
      (await post('/api/staff/lookup', { token: 'https://evil.example/card/' + pass.token }))
        .statusCode,
    ).toBe(400);
    expect((await post('/api/staff/lookup', { token: pass.token }, other)).statusCode).toBe(404);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(before);
    expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(0);
  });
  it('03 keeps live card, strip and designer preview aligned with tier thresholds rather than legacy icon settings', async () => {
    const pass = await fresh();
    const card = (await loadCard(w.db, pass.token, w.cacheDir))!;
    const merchant = await w.db.restaurant.findUniqueOrThrow({
      where: { id: a.restaurantId },
      include: { tiers: true },
    });
    const settings = settingsFromRestaurant(merchant);
    settings.stampCount = 24;
    const preview = await designerPreview(w.db, card.restaurant, settings, 0, w.cacheDir);
    expect(preview).toMatchObject({
      progressPurchases: 0,
      progressTarget: 2,
      stampCount: 2,
      iconsFilled: 0,
    });
    const strip = await cardStrip({ ...card.restaurant, stampCount: 2 }, card.rank, 0, w.cacheDir);
    expect(card.stripHash).toBe(strip.hash);
    expect(preview.stripUrl).toBe(`/assets/strip/${strip.hash}.png`);
    expect(await lookupPass(w.db, a.restaurantId, pass.token)).toMatchObject({
      progressTarget: 2,
      stampCount: 2,
      points: 0,
    });
    await confirmPurchase(w.db, actor, await input(pass.token));
    let web = await app.inject(`/card/${pass.token}`);
    expect(web.body).toContain('1 of 2 purchases to Silver');
    expect(web.body).toContain('Qualifying purchases: 1');
    await confirmPurchase(w.db, actor, await input(pass.token));
    web = await app.inject(`/card/${pass.token}`);
    expect(web.body).toContain('0 of 2 purchases to Gold');
    expect(web.body).toContain('Qualifying purchases: 2');
    expect(web.body).not.toContain('0 / 8 Tier progress');
  });
  it('04–06 records QAR40→34 first and second purchases, QAR100→80 third, then Gold from the fifth', async () => {
    const pass = await fresh();
    const results = [];
    for (let n = 1; n <= 5; n++) {
      const basket =
        n === 3
          ? [
              { menuItemId: coffee().id, quantity: 2 },
              { menuItemId: large().id, quantity: 1 },
              { menuItemId: tea().id, quantity: 2 },
            ]
          : undefined;
      const request = await input(pass.token, basket);
      const response = await post('/api/staff/confirm-purchase', request);
      expect(response.statusCode).toBe(200);
      results.push(response.json());
    }
    expect(results[0]).toMatchObject({
      subtotalMinor: 4000,
      discountMinor: 600,
      totalMinor: 3400,
      points: 1,
      appliedDiscountPct: 15,
      rank: 'Starter',
    });
    expect(results[1]).toMatchObject({
      totalMinor: 3400,
      points: 2,
      appliedDiscountPct: 15,
      rank: 'Silver',
      rankUp: true,
    });
    expect(results[2]).toMatchObject({
      subtotalMinor: 10000,
      totalMinor: 8000,
      quantity: 5,
      points: 3,
      appliedDiscountPct: 20,
    });
    expect(results[3]).toMatchObject({
      points: 4,
      appliedDiscountPct: 20,
      rank: 'Gold',
      discountPct: 25,
    });
    expect(results[4]).toMatchObject({
      points: 5,
      appliedDiscountPct: 25,
      totalMinor: 3000,
      topTier: true,
    });
    const card = (await loadCard(w.db, pass.token, w.cacheDir))!;
    const google = googlePayload(card, '1234', 'https://wallet.example.test');
    expect(google.loyaltyObject.loyaltyPoints?.balance?.int).toBe(5);
    expect(
      google.loyaltyObject.textModulesData?.find((module) => module.id === 'discount')?.body,
    ).toBe('25%');
    const signer = createAppleSigner(
      testCertificates().credentials,
      'https://wallet.example.test',
      w.cacheDir,
    );
    const archive = unzipSync(
      await signer.sign(card, {
        serial: pass.appleSerial,
        authenticationToken: pass.appleAuthToken,
      }),
    );
    const apple = JSON.parse(Buffer.from(archive['pass.json']!).toString());
    expect(
      apple.storeCard.secondaryFields.find((field: { key: string }) => field.key === 'discount')
        .value,
    ).toBe('25%');
    expect(
      apple.storeCard.auxiliaryFields.find((field: { key: string }) => field.key === 'points')
        .value,
    ).toBe(5);
    const web = await app.inject(`/card/${pass.token}`);
    expect(web.body).toContain('25%');
    expect((await lookupPass(w.db, a.restaurantId, pass.token)).points).toBe(5);
  });
  it('07 retries, simultaneous duplicates and lost-response replay return one saved result; changed input conflicts', async () => {
    const pass = await fresh(),
      request = await input(pass.token);
    const responses = await Promise.all(
      [1, 2, 3].map(() => post('/api/staff/confirm-purchase', request)),
    );
    expect(responses.every((r) => r.statusCode === 200)).toBe(true);
    expect(responses[0]!.json()).toEqual(responses[1]!.json());
    expect((await post('/api/staff/confirm-purchase', request)).json()).toEqual(
      responses[0]!.json(),
    );
    expect(
      (
        await post('/api/staff/confirm-purchase', {
          ...request,
          items: [{ menuItemId: large().id, quantity: 2 }],
        })
      ).statusCode,
    ).toBe(409);
    expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(1);
    expect((await lookupPass(w.db, a.restaurantId, pass.token)).points).toBe(1);
  });
  it('08 concurrent different keys serialize; menu/program/pass revision checks reject stale quotes', async () => {
    const pass = await fresh(),
      request = await input(pass.token);
    const results = await Promise.all([
      post('/api/staff/confirm-purchase', request),
      post('/api/staff/confirm-purchase', { ...request, idempotencyKey: randomUUID() }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const stale = await input(pass.token);
    expect(
      (
        await post('/api/staff/confirm-purchase', {
          ...stale,
          expectedMenuRevision: stale.expectedMenuRevision + 1,
        })
      ).json().error,
    ).toBe('MENU_CHANGED');
    expect(
      (
        await post('/api/staff/confirm-purchase', {
          ...stale,
          expectedRevision: stale.expectedRevision + 1,
        })
      ).json().error,
    ).toBe('QUOTE_CHANGED');
    expect(
      (await post('/api/staff/confirm-purchase', { ...stale, expectedPassVersion: '0' })).json()
        .error,
    ).toBe('QUOTE_CHANGED');
  });
  it('08 rolls purchase, event, progress, revision and outbox back on persistence or outbox failure', async () => {
    for (const operation of ['purchase.create', 'pass.update', 'walletDelivery.update']) {
      const pass = await fresh(),
        request = await input(pass.token);
      const before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
      const jobs = await w.db.walletDelivery.findMany({
        where: { passId: pass.id },
        orderBy: { id: 'asc' },
      });
      failNextMongoOperationForTests(operation);
      await expect(confirmPurchase(w.db, actor, request)).rejects.toThrow();
      expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(0);
      expect(await w.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
      expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(before);
      expect(
        await w.db.walletDelivery.findMany({ where: { passId: pass.id }, orderBy: { id: 'asc' } }),
      ).toEqual(jobs);
      expect((await confirmPurchase(w.db, actor, request)).points).toBe(1);
    }
  });
  it('09 partial and full refunds preserve prices, reverse once, downgrade, reject excess and repeated new requests', async () => {
    const pass = await fresh();
    await confirmPurchase(w.db, actor, await input(pass.token));
    const purchase = await confirmPurchase(
      w.db,
      actor,
      await input(pass.token, [{ menuItemId: coffee().id, quantity: 2 }]),
    );
    const line = await w.db.purchaseLine.findFirstOrThrow({
      where: { purchaseId: purchase.purchaseId },
    });
    const original = await w.db.purchase.findUniqueOrThrow({ where: { id: purchase.purchaseId } });
    for (const [index, expectedProgress] of [2, 1].entries()) {
      const lines = [{ purchaseLineId: line.id, quantity: 1 }];
      const quote = await quoteRefund(w.db, a.restaurantId, purchase.purchaseId, { lines });
      const payload = {
        lines,
        reason: 'Acceptance refund',
        expectedRefundCount: quote.expectedRefundCount,
        idempotencyKey: randomUUID(),
      };
      const result = await refundPurchase(w.db, actor, purchase.purchaseId, payload);
      expect(result).toMatchObject({
        qualifyingPurchases: expectedProgress,
        fullRefund: index === 1,
        qualifyingProgressReversed: index,
      });
      expect(await refundPurchase(w.db, actor, purchase.purchaseId, payload)).toEqual(result);
      expect((await lookupPass(w.db, a.restaurantId, pass.token)).discountPct).toBe(
        index === 0 ? 20 : 15,
      );
    }
    await expect(
      quoteRefund(w.db, a.restaurantId, purchase.purchaseId, {
        lines: [{ purchaseLineId: line.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_PURCHASE' });
    expect(await w.db.purchase.findUniqueOrThrow({ where: { id: purchase.purchaseId } })).toEqual(
      original,
    );
    expect((await readCardData(w.db, pass.token))?.points).toBe(1);
    const history = await app.inject({ url: '/staff/purchases', headers: admin });
    expect(history.body).toContain('Discount used');
    expect(history.body).toContain('Fully refunded');
  });
  it('10 rejects cross-merchant purchase/history/refund and operator admin access', async () => {
    const pass = await fresh(),
      request = await input(pass.token);
    expect((await post('/api/staff/confirm-purchase', request, other)).statusCode).toBe(404);
    const purchase = await confirmPurchase(w.db, actor, request);
    const line = await w.db.purchaseLine.findFirstOrThrow({
      where: { purchaseId: purchase.purchaseId },
    });
    expect(
      (await app.inject({ url: `/api/staff/purchases/${purchase.purchaseId}`, headers: other }))
        .statusCode,
    ).toBe(404);
    expect((await app.inject({ url: '/staff/purchases', headers: other })).body).not.toContain(
      purchase.purchaseId,
    );
    expect(
      (
        await post(
          `/api/staff/purchases/${purchase.purchaseId}/refund-quote`,
          { lines: [{ purchaseLineId: line.id, quantity: 1 }] },
          other,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await post(
          `/api/staff/purchases/${purchase.purchaseId}/refund`,
          {
            lines: [{ purchaseLineId: line.id, quantity: 1 }],
            reason: 'Wrong merchant',
            expectedRefundCount: 0,
            idempotencyKey: randomUUID(),
          },
          other,
        )
      ).statusCode,
    ).toBe(404);
    expect((await app.inject({ url: '/staff/purchases', headers: operator })).statusCode).toBe(403);
    expect((await app.inject({ url: '/staff/wallets', headers: operator })).statusCode).toBe(403);
  });
  it('11 reports safe wallet delivery status, retries durably after worker restart, and restricts admin actions', async () => {
    // This is a provider mock. It proves durable job behavior, not a real device refresh.
    const pass = await fresh();
    await w.db.walletDelivery.updateMany({ data: { status: 'SUCCEEDED' } });
    const job = await w.db.walletDelivery.findUniqueOrThrow({
      where: { passId_provider: { passId: pass.id, provider: 'GOOGLE' } },
    });
    await w.db.walletDelivery.update({
      where: { id: job.id },
      data: { status: 'FAILED', attempts: 5, lastErrorCode: 'TRANSIENT_PROVIDER_FAILURE' },
    });
    const status = await app.inject({ url: '/staff/wallets', headers: admin });
    expect(status.body).toContain('Retry failed update');
    expect(status.body).not.toContain(pass.token);
    expect(status.body).not.toContain(pass.appleAuthToken);
    expect((await post(`/api/staff/wallets/${job.id}/retry`, {}, other)).statusCode).toBe(404);
    expect((await post(`/api/staff/wallets/${job.id}/retry`, {}, operator)).statusCode).toBe(403);
    expect(
      (await post(`/api/staff/wallets/${job.id}/retry`, {}, { cookie: admin.cookie })).statusCode,
    ).toBe(403);
    expect((await post(`/api/staff/wallets/${job.id}/retry`, {})).statusCode).toBe(200);
    const first = new DeliveryWorker(
      w.db,
      {
        GOOGLE: {
          run: async () => {
            throw new Error('provider down');
          },
          retryable: () => true,
        },
      },
      pino({ enabled: false }),
      { baseDelayMs: 1 },
    );
    const claimed = await first.claim();
    expect(claimed?.id).toBe(job.id);
    await first.perform(claimed!);
    await first.close();
    expect((await w.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(
      'PENDING',
    );
    await w.db.walletDelivery.update({ where: { id: job.id }, data: { availableAt: new Date(0) } });
    let calls = 0;
    const restarted = new DeliveryWorker(
      w.db,
      {
        GOOGLE: {
          run: async () => {
            calls++;
          },
          retryable: () => true,
        },
      },
      pino({ enabled: false }),
    );
    try {
      expect(await restarted.drain({ maxJobs: 1 })).toBe(1);
    } finally {
      await restarted.close();
    }
    expect(calls).toBe(1);
    expect((await w.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } })).status).toBe(
      'SUCCEEDED',
    );
  });
  it('12 fixture reruns preserve identities and progress; dry-run reports unmatched events and backfill safely reruns', async () => {
    const history = fixtures.merchants[2]!;
    const counts = {
      merchants: await w.db.restaurant.count(),
      purchases: await w.db.purchase.count(),
      events: await w.db.drinkEvent.count(),
    };
    const rerun = await createTierAcceptanceFixtures(w.db);
    expect(rerun).toEqual(fixtures);
    expect({
      merchants: await w.db.restaurant.count(),
      purchases: await w.db.purchase.count(),
      events: await w.db.drinkEvent.count(),
    }).toEqual(counts);
    const pass = await w.db.pass.findUniqueOrThrow({ where: { token: history.token } });
    const dry = await backfillTierProgress(w.db, { restaurantId: history.restaurantId });
    expect(dry.reports[0]!.cards).toHaveLength(1);
    expect(dry.reports[0]!.cards[0]).toMatchObject({
      qualifyingPurchases: 2,
      preservedRewardBalanceMilli: '10000',
    });
    expect(dry.reports[0]!.cards[0]!.legacyEventIds).toHaveLength(1);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(pass);
    await backfillTierProgress(w.db, { apply: true, restaurantId: history.restaurantId });
    expect((await readCardData(w.db, history.token))?.points).toBe(2);
    expect(
      (await backfillTierProgress(w.db, { apply: true, restaurantId: history.restaurantId }))
        .reports[0]!.cards,
    ).toHaveLength(0);
    const converted = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    expect(converted).toMatchObject({
      token: pass.token,
      appleSerial: pass.appleSerial,
      googleObjectId: pass.googleObjectId,
      rewardBalanceMilli: 10000n,
    });
    await createTierAcceptanceFixtures(w.db);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(converted);
    const cli = await promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'scripts/seed-tier-acceptance.ts'],
      {
        env: {
          ...process.env,
          NODE_ENV: 'test',
          TIER_FIXTURE_URI: w.url,
          MONGODB_URI: 'mongodb://127.0.0.1/live_app',
        },
        timeout: 30000,
      },
    );
    expect(JSON.parse(cli.stdout).merchants).toEqual(fixtures.merchants);
    await expect(
      promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', 'scripts/seed-tier-acceptance.ts'],
        {
          env: { ...process.env, NODE_ENV: 'production', TIER_FIXTURE_URI: w.url },
          timeout: 10000,
        },
      ),
    ).rejects.toThrow();
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(converted);
  });
});
