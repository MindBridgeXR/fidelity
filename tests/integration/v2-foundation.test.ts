import { randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';

type Auth = Awaited<ReturnType<typeof staffLogin>>;
const password = 'v2-test-password';

describe('V2 roles, onboarding, menus and recorded purchases', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let restaurantId: string;
  let operatorId: string;
  let admin: Auth;
  let operator: Auth;
  let superId: string;
  let sequence = 0;
  beforeAll(async () => {
    workspace = await isolatedDatabase();
    superId = (
      await workspace.db.staffUser.create({
        data: {
          name: 'Platform Owner',
          email: 'platform@example.com',
          passwordHash: await hash(password, 12),
          role: 'MASTER_ADMIN',
        },
      })
    ).id;
  });
  beforeEach(async () => {
    const merchant = await seedRestaurant(workspace.db, {
      slug: `v2-${++sequence}`,
      name: 'V2 Café',
      cooldownSeconds: 0,
      tiers: [
        { name: 'Bronze', minPoints: 0, discountPct: 0, color: '#284638' },
        { name: 'Gold', minPoints: 2, discountPct: 10, color: '#AA8800' },
      ],
      staff: [
        {
          name: 'Owner',
          email: `owner-${sequence}@example.com`,
          password,
          role: 'MERCHANT',
        },
        { name: 'Operator', email: `operator-${sequence}@example.com`, password },
      ],
    });
    restaurantId = merchant.id;
    operatorId = (
      await workspace.db.staffUser.findUniqueOrThrow({
        where: { email: `operator-${sequence}@example.com` },
      })
    ).id;
    app = await buildApp({
      db: workspace.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: workspace.url,
        SESSION_SECRET: 'v2-test-session-secret-long-enough-for-use',
        STRIP_CACHE_DIR: workspace.cacheDir,
        LOG_LEVEL: 'silent',
      }),
    });
    admin = await staffLogin(app, `owner-${sequence}@example.com`, password);
    operator = await staffLogin(app, `operator-${sequence}@example.com`, password);
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });
  const post = (url: string, payload: object, headers = admin) =>
    app.inject({ method: 'POST', url, payload, headers });
  const get = (url: string, headers = admin) => app.inject({ url, headers });
  const menuPayload = (revision = 0) => ({
    revision,
    currency: 'TND',
    items: [{ name: 'Coffee <strong>', category: 'Coffee', variant: 'Large', price: '8.505' }],
  });
  async function menu() {
    expect((await post('/api/staff/menu', menuPayload())).statusCode).toBe(200);
    return (await get('/api/staff/catalogue', operator)).json();
  }
  async function purchaseInput(quantity = 2) {
    const catalogue = await menu();
    const pass = await enroll(workspace.db, restaurantId, 'Guest', '+97455123456');
    const items = [{ menuItemId: catalogue.items[0].id, quantity }];
    const response = await post(
      '/api/staff/quote-purchase',
      { token: pass.token, items },
      operator,
    );
    expect(response.statusCode).toBe(200);
    const quote = response.json();
    return {
      pass,
      catalogue,
      quote,
      input: {
        token: pass.token,
        items,
        idempotencyKey: randomUUID(),
        expectedRevision: quote.expectedRevision,
        expectedMenuRevision: quote.expectedMenuRevision,
        expectedPoints: quote.expectedPoints,
      },
    };
  }

  it('defaults staff to scanner-only and denies every administration route server-side', async () => {
    expect(
      (await workspace.db.staffUser.findUniqueOrThrow({ where: { id: operatorId } })).role,
    ).toBe('MERCHANT');
    const scan = await get('/staff/scan', operator);
    expect(scan.statusCode).toBe(200);
    expect(scan.body).not.toContain('href="/staff/stats');
    expect(scan.body).not.toContain('href="/staff/design');
    expect(scan.body).not.toContain('href="/join/');
    for (const path of [
      '/staff/stats',
      '/staff/design',
      '/staff/menu',
      '/staff/team',
      '/api/staff/stats',
      '/api/staff/card-designer',
      '/platform',
    ])
      expect((await get(path, operator)).statusCode, path).toBe(403);
    for (const path of [
      '/api/staff/card-designer',
      '/api/staff/card-designer/preview',
      '/api/staff/card-designer/logo',
      '/api/staff/menu',
      '/api/staff/invitations',
      '/api/platform/merchants',
    ])
      expect((await post(path, {}, operator)).statusCode, path).toBe(403);
    expect((await get('/staff/stats')).statusCode).toBe(200);
    expect((await get('/platform')).statusCode).toBe(403);
    expect(
      (await post('/api/staff/menu', menuPayload(), { ...admin, 'x-csrf-token': '' })).statusCode,
    ).toBe(403);
  });

  it('creates draft merchants and requires explicit context, complete onboarding and fresh context CSRF', async () => {
    let platform = await staffLogin(app, 'platform@example.com', password);
    expect((await get('/staff/menu', platform)).statusCode).toBe(403);
    expect((await get('/platform', platform)).body).toContain('V2 Café');
    const input = {
      name: '<script>Merchant</script>',
      slug: `new-v2-${sequence}`,
      defaultCountry: 'TN',
      currency: 'TND',
      timeZone: 'Africa/Tunis',
    };
    const created = await post('/api/platform/merchants', input, platform);
    expect(created.statusCode).toBe(201);
    const merchant = await workspace.db.restaurant.findUniqueOrThrow({
      where: { slug: input.slug },
    });
    expect(merchant.status).toBe('DRAFT');
    expect((await app.inject(`/join/${merchant.slug}`)).statusCode).toBe(404);
    expect((await get('/staff/menu', platform)).body).toContain(
      '&lt;script&gt;Merchant&lt;/script&gt;',
    );
    expect((await post('/api/staff/menu', menuPayload(), platform)).statusCode).toBe(403);
    const contextPage = await get('/staff/menu', platform);
    platform = {
      ...platform,
      'x-csrf-token': contextPage.body.match(/name="csrfToken" value="([^"]+)"/)![1]!,
    };
    expect(
      (await post(`/api/platform/merchants/${merchant.id}/activate`, {}, platform)).json().error,
    ).toBe('ONBOARDING_INCOMPLETE');
    expect((await post('/api/staff/menu', menuPayload(), platform)).statusCode).toBe(200);
    const invited = await post(
      '/api/staff/invitations',
      { name: 'New Owner', email: `new-owner-${sequence}@example.com`, role: 'MERCHANT' },
      platform,
    );
    const invitationPath = invited.json().invitationPath;
    const form = await app.inject(invitationPath);
    expect(form.headers['referrer-policy']).toBe('no-referrer');
    expect(form.headers['cache-control']).toBe('no-store');
    const token = new URL(invitationPath, 'http://localhost').searchParams.get('token')!;
    const csrfCookie = form.cookies.find((c) => c.name === 'fidelity_login_csrf')!;
    const accepted = await app.inject({
      method: 'POST',
      url: '/staff/accept',
      headers: { cookie: `${csrfCookie.name}=${csrfCookie.value}` },
      payload: {
        token,
        csrfToken: form.body.match(/name="csrfToken" value="([^"]+)"/)![1],
        password,
      },
    });
    expect(accepted.statusCode).toBe(303);
    expect((await app.inject(invitationPath)).statusCode).toBe(410);
    expect(
      (await post(`/api/platform/merchants/${merchant.id}/activate`, {}, platform)).statusCode,
    ).toBe(200);
    expect((await app.inject(`/join/${merchant.slug}`)).statusCode).toBe(200);
    expect(
      await workspace.db.auditEvent.count({ where: { restaurantId: merchant.id } }),
    ).toBeGreaterThanOrEqual(5);
    expect(
      (await workspace.db.staffUser.findUniqueOrThrow({ where: { id: superId } })).restaurantId,
    ).toBeNull();
  });

  it('stores invitation hashes, revokes prior invites and rejects expired invites and role escalation', async () => {
    const input = { name: 'Invited', email: `invite-${sequence}@example.com`, role: 'MERCHANT' };
    expect(
      (await post('/api/staff/invitations', { ...input, role: 'MASTER_ADMIN' })).statusCode,
    ).toBe(400);
    const first = await post('/api/staff/invitations', input);
    const invitation = await workspace.db.staffInvitation.findFirstOrThrow({
      where: { restaurantId },
    });
    expect(first.body).not.toContain(invitation.tokenHash);
    expect(invitation.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    await post('/api/staff/invitations', input);
    expect((await app.inject(first.json().invitationPath)).statusCode).toBe(410);
    const current = await workspace.db.staffInvitation.findFirstOrThrow({
      where: { restaurantId, revokedAt: null },
    });
    expect((await post(`/api/staff/invitations/${current.id}/revoke`, {})).statusCode).toBe(200);
    const expired = await post('/api/staff/invitations', {
      ...input,
      email: `expired-${sequence}@example.com`,
    });
    await workspace.db.staffInvitation.updateMany({
      where: { restaurantId, revokedAt: null },
      data: { expiresAt: new Date(0) },
    });
    expect((await app.inject(expired.json().invitationPath)).statusCode).toBe(410);
  });

  it('revokes sessions on role changes and disabling; protects the last admin', async () => {
    const owner = await workspace.db.staffUser.findUniqueOrThrow({
      where: { email: `owner-${sequence}@example.com` },
    });
    expect(
      (await post(`/api/staff/team/${owner.id}`, { role: 'MERCHANT', disabled: false })).json()
        .error,
    ).toBe('LAST_ADMIN');
    expect(
      (await post(`/api/staff/team/${operatorId}`, { role: 'MERCHANT', disabled: false }))
        .statusCode,
    ).toBe(200);
    expect((await get('/api/staff/catalogue', operator)).statusCode).toBe(401);
    operator = await staffLogin(app, `operator-${sequence}@example.com`, password);
    expect((await get('/staff/stats', operator)).statusCode).toBe(200);
    expect(
      (await post(`/api/staff/team/${operatorId}`, { role: 'MERCHANT', disabled: true }))
        .statusCode,
    ).toBe(200);
    expect((await get('/api/staff/catalogue', operator)).statusCode).toBe(401);
  });

  it('publishes precise prices, locks currency, prevents stale writes and foreign item edits', async () => {
    expect(
      (await post('/api/staff/menu', { ...menuPayload(), currency: 'QAR' })).json().error,
    ).toBe('INVALID_PRICE');
    const catalogue = await menu();
    expect(catalogue.items[0].priceMinor).toBe(8505);
    expect((await post('/api/staff/menu', menuPayload())).json().error).toBe('MENU_CHANGED');
    expect(
      (
        await post('/api/staff/menu', {
          ...menuPayload(1),
          currency: 'QAR',
          items: [{ ...menuPayload().items[0], price: '8.50' }],
        })
      ).json().error,
    ).toBe('CURRENCY_LOCKED');
    expect(
      (
        await post('/api/staff/menu', {
          ...menuPayload(1),
          items: [{ ...menuPayload().items[0], id: randomUUID() }],
        })
      ).statusCode,
    ).toBe(404);
    expect((await get('/api/staff/catalogue')).json().revision).toBe(1);
  });

  it('confirms a multi-drink purchase exactly once and preserves card/wallet point counts', async () => {
    const { input, pass, quote } = await purchaseInput();
    expect(quote).toMatchObject({ totalMinor: 17010, pointsToEarn: 2, expectedPoints: 0 });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post('/api/staff/confirm-purchase', input, operator)),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    for (const r of responses) expect(r.json()).toEqual(responses[0]!.json());
    expect(responses[0]!.json()).toMatchObject({
      points: 2,
      rank: 'Gold',
      appliedDiscountPct: 0,
      totalMinor: 17010,
    });
    expect(await workspace.db.purchase.count({ where: { restaurantId } })).toBe(1);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(2);
    expect((await post('/api/staff/lookup', { token: pass.token }, operator)).json()).toMatchObject(
      { points: 2, purchaseMode: true },
    );
    expect(await workspace.db.walletDelivery.count({ where: { passId: pass.id } })).toBe(2);
    expect((await get('/staff/menu')).body).toContain('Coffee &lt;strong&gt;');
    expect(
      (
        await post(
          '/api/staff/confirm-purchase',
          { ...input, items: [{ ...input.items[0], quantity: 1 }] },
          operator,
        )
      ).json().error,
    ).toBe('IDEMPOTENCY_CONFLICT');
    expect(
      (
        await post(
          '/api/staff/confirm-drink',
          { token: pass.token, idempotencyKey: randomUUID() },
          operator,
        )
      ).json().error,
    ).toBe('PURCHASE_REQUIRED');
  });

  it('replays an old purchase after menu changes while rejecting stale quotes and retaining price snapshots', async () => {
    const { input, catalogue } = await purchaseInput(1);
    const first = await post('/api/staff/confirm-purchase', input, operator);
    expect(first.statusCode).toBe(200);
    expect(
      (
        await post('/api/staff/menu', {
          ...menuPayload(1),
          items: [
            {
              ...menuPayload().items[0],
              id: catalogue.items[0].id,
              name: 'New name',
              price: '9.000',
            },
          ],
        })
      ).statusCode,
    ).toBe(200);
    expect((await post('/api/staff/confirm-purchase', input, operator)).json()).toEqual(
      first.json(),
    );
    expect(
      (
        await post(
          '/api/staff/confirm-purchase',
          { ...input, idempotencyKey: randomUUID() },
          operator,
        )
      ).json().error,
    ).toBe('MENU_CHANGED');
    const saved = await workspace.db.purchase.findFirstOrThrow({
      where: { restaurantId },
      include: { lines: true },
    });
    expect(saved.lines[0]).toMatchObject({ unitPriceMinor: 8505, name: 'Coffee <strong>' });
    await expect(
      workspace.db.purchase.update({ where: { id: saved.id }, data: { totalMinor: 1 } }),
    ).rejects.toThrow();
    await expect(
      workspace.db.purchaseLine.delete({ where: { id: saved.lines[0]!.id } }),
    ).rejects.toThrow();
  });

  it('rejects a quote after balance changes and applies the pre-purchase tier with exact rounding', async () => {
    const { input } = await purchaseInput(2);
    expect((await post('/api/staff/confirm-purchase', input, operator)).statusCode).toBe(200);
    expect(
      (
        await post(
          '/api/staff/confirm-purchase',
          { ...input, idempotencyKey: randomUUID() },
          operator,
        )
      ).json().error,
    ).toBe('QUOTE_CHANGED');
    const next = (
      await post(
        '/api/staff/quote-purchase',
        { token: input.token, items: [{ ...input.items[0], quantity: 1 }] },
        operator,
      )
    ).json();
    expect(next).toMatchObject({
      subtotalMinor: 8505,
      discountMinor: 851,
      totalMinor: 7654,
      appliedDiscountPct: 10,
    });
  });

  it('rejects foreign customers, menu items and staff updates and requires CSRF', async () => {
    const { input } = await purchaseInput();
    const other = await seedRestaurant(workspace.db, {
      slug: `foreign-${sequence}`,
      name: 'Foreign',
    });
    const foreignPass = await enroll(workspace.db, other.id, 'Foreign Guest', '+97455123456');
    const foreignItem = await workspace.db.menuItem.create({
      data: { restaurantId: other.id, name: 'Tea', category: 'Tea', variant: '', priceMinor: 100 },
    });
    expect(
      (
        await post(
          '/api/staff/quote-purchase',
          { token: input.token, items: [{ menuItemId: foreignItem.id, quantity: 1 }] },
          operator,
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (await post('/api/staff/confirm-purchase', { ...input, token: foreignPass.token }, operator))
        .statusCode,
    ).toBe(404);
    expect(
      (await post(`/api/staff/team/${superId}`, { role: 'MERCHANT', disabled: true })).statusCode,
    ).toBe(404);
    expect(
      (await post('/api/staff/confirm-purchase', input, { ...operator, 'x-csrf-token': '' }))
        .statusCode,
    ).toBe(403);
    expect(await workspace.db.purchase.count({ where: { restaurantId } })).toBe(0);
  });
});
