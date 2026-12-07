import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/application.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { readCardData, renderCardData } from '../../src/render/card.js';
import { googlePayload } from '../../src/wallet/payload.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';

type Auth = Awaited<ReturnType<typeof staffLogin>>;
describe('versioned rewards and immutable refunds', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let restaurantId: string;
  let admin: Auth;
  let operator: Auth;
  let token: string;
  let passId: string;
  let coffee: string;
  let tea: string;
  let sequence = 0;
  const password = 'rewards-test-password';
  const post = (url: string, payload: object, headers = admin) =>
    app.inject({ method: 'POST', url, payload, headers });
  const get = (url: string, headers = admin) => app.inject({ url, headers });
  beforeAll(async () => {
    workspace = await isolatedDatabase();
  });
  beforeEach(async () => {
    restaurantId = (
      await seedRestaurant(workspace.db, {
        slug: `reward-${++sequence}`,
        name: 'Rewards Café',
        cooldownSeconds: 0,
        staff: [
          {
            name: 'Admin',
            email: `admin-${sequence}@example.com`,
            password,
            role: 'MERCHANT',
          },
          { name: 'Operator', email: `operator-${sequence}@example.com`, password },
        ],
      })
    ).id;
    app = await buildApp({
      db: workspace.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: workspace.url,
        STRIP_CACHE_DIR: workspace.cacheDir,
        LOG_LEVEL: 'silent',
        SESSION_SECRET: 'rewards-test-secret-at-least-32-characters',
      }),
    });
    admin = await staffLogin(app, `admin-${sequence}@example.com`, password);
    operator = await staffLogin(app, `operator-${sequence}@example.com`, password);
    expect(
      (
        await post('/api/staff/menu', {
          revision: 0,
          currency: 'QAR',
          items: [
            { name: 'Coffee', category: 'Drinks', variant: '', price: '10.00' },
            { name: 'Tea', category: 'Drinks', variant: '', price: '5.00' },
          ],
        })
      ).statusCode,
    ).toBe(200);
    const menu = (await get('/api/staff/catalogue', operator)).json();
    coffee = menu.items.find((i: { name: string }) => i.name === 'Coffee').id;
    tea = menu.items.find((i: { name: string }) => i.name === 'Tea').id;
    const pass = await enroll(workspace.db, restaurantId, 'Reward Guest', '+97455123456');
    token = pass.token;
    passId = pass.id;
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });
  async function publish(overrides: object = {}) {
    const state = (await get('/api/staff/loyalty')).json();
    return post('/api/staff/loyalty', {
      revision: state.revision,
      mode: 'SPEND',
      pointsPerCurrency: 1,
      rewardCost: 10,
      rewardValue: '5.00',
      rewardItemId: null,
      acknowledge: true,
      ...overrides,
    });
  }
  async function quote(items = [{ menuItemId: coffee, quantity: 1 }], redeem = false) {
    const response = await post('/api/staff/quote-purchase', { token, items, redeem }, operator);
    expect(response.statusCode, response.body).toBe(200);
    const q = response.json();
    return {
      token,
      items,
      redeem,
      expectedRevision: q.expectedRevision,
      expectedMenuRevision: q.expectedMenuRevision,
      expectedPoints: q.expectedPoints,
      expectedPassVersion: q.expectedPassVersion,
      idempotencyKey: randomUUID(),
    };
  }
  async function buy(items = [{ menuItemId: coffee, quantity: 1 }], redeem = false) {
    const response = await post(
      '/api/staff/confirm-purchase',
      await quote(items, redeem),
      operator,
    );
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }
  async function refundInput(purchaseId: string, quantity?: number) {
    const purchase = await workspace.db.purchase.findUniqueOrThrow({
      where: { id: purchaseId },
      include: { lines: true },
    });
    const lines = purchase.lines.map((l) => ({
      purchaseLineId: l.id,
      quantity: quantity ?? l.quantity,
    }));
    const q = await post(`/api/staff/purchases/${purchaseId}/refund-quote`, { lines });
    expect(q.statusCode, q.body).toBe(200);
    return {
      lines,
      reason: 'Customer returned purchase',
      idempotencyKey: randomUUID(),
      expectedRefundCount: q.json().expectedRefundCount,
    };
  }
  async function assertLedger() {
    const [pass, entries] = await Promise.all([
      workspace.db.pass.findUniqueOrThrow({ where: { id: passId } }),
      workspace.db.loyaltyEntry.aggregate({ where: { passId }, _sum: { amountMilli: true } }),
    ]);
    expect(pass.rewardBalanceMilli).toBe(entries._sum.amountMilli ?? 0n);
  }

  it('requires admin/CSRF and explicit acknowledgement, preserving legacy history at activation', async () => {
    const legacy = await buy();
    expect(legacy.points).toBe(1);
    expect((await get('/staff/loyalty', operator)).statusCode).toBe(403);
    expect((await get('/staff/purchases', operator)).statusCode).toBe(403);
    expect((await post('/api/staff/loyalty', {}, operator)).statusCode).toBe(403);
    expect((await publish({ acknowledge: false })).statusCode).toBe(400);
    expect((await publish()).statusCode).toBe(200);
    const card = await readCardData(workspace.db, token);
    expect(card).toMatchObject({ points: 0, loyalty: { mode: 'SPEND' } });
    expect(await workspace.db.drinkEvent.count({ where: { passId } })).toBe(1);
    expect(
      (
        await post('/api/staff/confirm-purchase', await quote(), {
          ...operator,
          'x-csrf-token': '',
        })
      ).statusCode,
    ).toBe(403);
  });

  it('earns by net spend, redeems once under concurrency and updates customer and wallet balances', async () => {
    await publish();
    expect((await buy()).points).toBe(10);
    const input = await quote(undefined, true);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => post('/api/staff/confirm-purchase', input, operator)),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    responses.forEach((r) => expect(r.json()).toEqual(responses[0]!.json()));
    expect(responses[0]!.json()).toMatchObject({
      totalMinor: 500,
      earnedPoints: 5,
      redeemedPoints: 10,
      points: 5,
    });
    expect(
      (
        await post(
          '/api/staff/quote-purchase',
          { token, items: input.items, redeem: true },
          operator,
        )
      ).json().error,
    ).toBe('INSUFFICIENT_POINTS');
    const card = (await readCardData(workspace.db, token))!;
    expect(card.points).toBe(5);
    const wallet = googlePayload(
      await renderCardData(card, workspace.cacheDir),
      '123',
      'https://example.com',
    );
    expect(wallet.loyaltyObject.loyaltyPoints?.balance).toMatchObject({ double: 5, int: null });
    expect((await app.inject(`/card/${token}`)).body).toContain('Redeem 10 points');
    await assertLedger();
  });

  it('prevents two distinct requests from spending the same balance', async () => {
    await publish();
    await buy();
    const input = await quote(undefined, true);
    const responses = await Promise.all([
      post('/api/staff/confirm-purchase', input, operator),
      post('/api/staff/confirm-purchase', { ...input, idempotencyKey: randomUUID() }, operator),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await workspace.db.loyaltyEntry.count({ where: { passId, kind: 'REDEEM' } })).toBe(1);
    await assertLedger();
  });

  it('versions future terms, preserves saved accrual/refunds and locks units after use', async () => {
    await publish();
    const first = await buy();
    const stale = await quote();
    expect((await publish({ pointsPerCurrency: 2 })).statusCode).toBe(200);
    expect((await post('/api/staff/confirm-purchase', stale, operator)).json().error).toBe(
      'QUOTE_CHANGED',
    );
    expect((await buy()).earnedPoints).toBe(20);
    expect((await publish({ mode: 'STAMPS', rewardItemId: coffee })).json().error).toBe(
      'LOYALTY_MODE_LOCKED',
    );
    const refund = await post(
      `/api/staff/purchases/${first.purchaseId}/refund`,
      await refundInput(first.purchaseId),
    );
    expect(refund.json()).toMatchObject({ pointsReversed: 10, rewardBalance: 20 });
    expect(await workspace.db.loyaltyProgram.count({ where: { restaurantId } })).toBe(2);
    await assertLedger();
  });

  it('retains a negative balance when previously earned points have been spent', async () => {
    await publish();
    const earned = await buy();
    await buy(undefined, true);
    const input = await refundInput(earned.purchaseId);
    const responses = await Promise.all(
      Array.from({ length: 3 }, () =>
        post(`/api/staff/purchases/${earned.purchaseId}/refund`, input),
      ),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(responses[0]!.json()).toMatchObject({ pointsReversed: 10, rewardBalance: -5 });
    expect((await readCardData(workspace.db, token))?.points).toBe(-5);
    expect((await app.inject(`/card/${token}`)).body).toContain('deficit');
    expect((await buy()).points).toBe(5);
    await assertLedger();
  });

  it('conserves refund money and earned points across partial refunds, restoring redemption only at completion', async () => {
    await publish({ rewardCost: 2, rewardValue: '1.00' });
    await buy();
    const catalogue = (await get('/api/staff/catalogue')).json();
    expect(
      (
        await post('/api/staff/menu', {
          revision: catalogue.revision,
          currency: 'QAR',
          items: [{ id: coffee, name: 'Coffee', category: 'Drinks', variant: '', price: '3.33' }],
        })
      ).statusCode,
    ).toBe(200);
    const purchase = await buy([{ menuItemId: coffee, quantity: 3 }], true);
    expect(purchase).toMatchObject({ totalMinor: 899, earnedPoints: 8.99 });
    const money: number[] = [];
    const restored: number[] = [];
    const reversed: number[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await post(
        `/api/staff/purchases/${purchase.purchaseId}/refund`,
        await refundInput(purchase.purchaseId, 1),
      );
      expect(response.statusCode, response.body).toBe(200);
      money.push(response.json().totalMinor);
      restored.push(response.json().pointsRestored);
      reversed.push(response.json().pointsReversed);
    }
    expect(money).toEqual([299, 300, 300]);
    expect(restored).toEqual([0, 0, 2]);
    expect(reversed).toEqual([2.99, 3, 3]);
    expect((await readCardData(workspace.db, token))?.points).toBe(10);
    await assertLedger();
  });

  it('supports buy-X rewards without earning on the free item and restores stamps on a full refund', async () => {
    await publish({ mode: 'STAMPS', rewardCost: 2, rewardValue: '10.00', rewardItemId: coffee });
    expect(
      (
        await post('/api/staff/menu', {
          revision: 1,
          currency: 'QAR',
          items: [{ id: tea, name: 'Tea', category: 'Drinks', variant: '', price: '5.00' }],
        })
      ).json().error,
    ).toBe('REWARD_ITEM_REQUIRED');
    expect((await buy([{ menuItemId: tea, quantity: 2 }])).points).toBe(2);
    expect(
      (
        await post(
          '/api/staff/quote-purchase',
          { token, items: [{ menuItemId: tea, quantity: 1 }], redeem: true },
          operator,
        )
      ).json().error,
    ).toBe('REWARD_ITEM_REQUIRED');
    const free = await buy(undefined, true);
    expect(free).toMatchObject({ totalMinor: 0, earnedPoints: 0, redeemedPoints: 2, points: 0 });
    const refund = await post(
      `/api/staff/purchases/${free.purchaseId}/refund`,
      await refundInput(free.purchaseId),
    );
    expect(refund.json()).toMatchObject({
      totalMinor: 0,
      pointsReversed: 0,
      pointsRestored: 2,
      rewardBalance: 2,
    });
    await assertLedger();
  });

  it('isolates refunds, prevents over-refunds and protects immutable history', async () => {
    await publish();
    const purchase = await buy();
    const input = await refundInput(purchase.purchaseId);
    expect(
      (await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, input, operator))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, {
          ...input,
          lines: [{ purchaseLineId: randomUUID(), quantity: 1 }],
        })
      ).statusCode,
    ).toBe(404);
    const response = await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, input);
    expect(response.statusCode).toBe(200);
    expect(
      (
        await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, {
          ...input,
          idempotencyKey: randomUUID(),
        })
      ).json().error,
    ).toBe('REFUND_EXCEEDS_PURCHASE');
    expect(
      (
        await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, {
          ...input,
          reason: 'Changed payload',
        })
      ).json().error,
    ).toBe('IDEMPOTENCY_CONFLICT');
    const entry = await workspace.db.loyaltyEntry.findFirstOrThrow({ where: { passId } });
    await expect(
      workspace.db.loyaltyEntry.update({ where: { id: entry.id }, data: { amountMilli: 1n } }),
    ).rejects.toThrow();
    await expect(
      workspace.db.purchaseRefund.delete({ where: { id: response.json().refundId } }),
    ).rejects.toThrow();
    expect(await workspace.db.drinkEvent.count({ where: { passId } })).toBe(1);
    await assertLedger();
  });

  it('rolls back purchase and refund ledgers when updating the pass fails', async () => {
    await publish();
    const purchase = await buy();
    const buyInput = await quote();
    const returnInput = await refundInput(purchase.purchaseId);
    failNextMongoOperationForTests('pass.update');
    expect((await post('/api/staff/confirm-purchase', buyInput, operator)).statusCode).toBe(500);
    expect(await workspace.db.purchase.count({ where: { restaurantId } })).toBe(1);
    expect(
      await workspace.db.purchaseRefund.count({ where: { purchaseId: purchase.purchaseId } }),
    ).toBe(0);
    await assertLedger();
    failNextMongoOperationForTests('pass.update');
    expect(
      (await post(`/api/staff/purchases/${purchase.purchaseId}/refund`, returnInput)).statusCode,
    ).toBe(500);
    expect(
      await workspace.db.purchaseRefund.count({ where: { purchaseId: purchase.purchaseId } }),
    ).toBe(0);
    await assertLedger();
  });

  it('refunds legacy purchases without rewriting drink history or converting to spend points', async () => {
    const purchase = await buy([{ menuItemId: coffee, quantity: 2 }]);
    expect(purchase.points).toBe(2);
    expect(
      (
        await post(
          `/api/staff/purchases/${purchase.purchaseId}/refund`,
          await refundInput(purchase.purchaseId, 1),
        )
      ).statusCode,
    ).toBe(200);
    expect((await readCardData(workspace.db, token))?.points).toBe(1);
    expect((await buy()).points).toBe(2);
    expect(await workspace.db.drinkEvent.count({ where: { passId } })).toBe(3);
  });
});
