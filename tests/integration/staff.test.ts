import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import type { FastifyInstance } from 'fastify';
import { beforeAll, beforeEach, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';

type Login = { cookie: string; csrf: string };
const password = 'staff-test-password';
const secret = 'test-session-secret-at-least-thirty-two-characters';

describe('Phase 2 staff sessions and drink ledger', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let restaurantId: string;
  let otherRestaurantId: string;
  let staffId: string;
  let user: Login;
  let phoneCounter = 0;
  let logs = '';
  beforeAll(async () => {
    workspace = await isolatedDatabase();
    const base = {
      name: 'Staff Test Café',
      tiers: [
        { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
        { name: 'Bronze', minPoints: 2, discountPct: 5, color: '#8D6E63' },
      ],
    };
    restaurantId = (
      await seedRestaurant(workspace.db, {
        ...base,
        slug: 'staff-cafe',
        staff: [
          { email: 'staff@example.com', name: 'Staff One', password },
          { email: 'coworker@example.com', name: 'Staff Two', password },
        ],
      })
    ).id;
    otherRestaurantId = (
      await seedRestaurant(workspace.db, {
        ...base,
        slug: 'other-staff-cafe',
        staff: [{ email: 'other@example.com', name: 'Other Staff', password }],
      })
    ).id;
    staffId = (
      await workspace.db.staffUser.findUniqueOrThrow({ where: { email: 'staff@example.com' } })
    ).id;
  });
  beforeEach(async () => {
    logs = '';
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 120 },
    });
    app = await buildApp({
      db: workspace.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: workspace.url,
        SESSION_SECRET: secret,
        STRIP_CACHE_DIR: workspace.cacheDir,
      }),
      logger: pino(
        new Writable({
          write(chunk, _encoding, done) {
            logs += String(chunk);
            done();
          },
        }),
      ),
    });
    user = await login();
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });

  async function login(email = 'staff@example.com', target = app): Promise<Login> {
    const form = await target.inject('/staff/login');
    const csrfToken = form.body.match(/name="csrfToken" value="([^"]+)"/)![1]!;
    const cookie = form.cookies.find((entry) => entry.name === 'fidelity_login_csrf')!;
    const response = await target.inject({
      method: 'POST',
      url: '/staff/login',
      headers: {
        cookie: `${cookie.name}=${cookie.value}`,
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'null',
        'sec-fetch-site': 'same-origin',
      },
      payload: new URLSearchParams({ email, password, csrfToken }).toString(),
    });
    expect(response.statusCode).toBe(303);
    const session = response.cookies.find((entry) => entry.name === 'fidelity_staff')!;
    const sessionCookie = `${session.name}=${session.value}`;
    const scan = await target.inject({ url: '/staff/scan', headers: { cookie: sessionCookie } });
    expect(scan.statusCode).toBe(200);
    return {
      cookie: sessionCookie,
      csrf: scan.body.match(/name="csrfToken" value="([^"]+)"/)![1]!,
    };
  }
  async function newPass(points = 0, restaurant = restaurantId) {
    const pass = await enroll(
      workspace.db,
      restaurant,
      'Loyal Guest',
      `+97455${String(++phoneCounter).padStart(6, '0')}`,
    );
    if (points)
      await workspace.db.drinkEvent.createMany({
        data: Array.from({ length: points }, () => ({
          passId: pass.id,
          staffUserId: staffId,
          idempotencyKey: randomUUID(),
          createdAt: new Date(Date.now() - 3600000),
        })),
      });
    return pass;
  }
  const post = (path: string, payload: object, identity = user, target = app) =>
    target.inject({
      method: 'POST',
      url: `/api/staff/${path}`,
      headers: { cookie: identity.cookie, 'x-csrf-token': identity.csrf },
      payload,
    });
  const confirm = (token: string, key = randomUUID(), identity = user) =>
    post('confirm-drink', { token, idempotencyKey: key }, identity);

  it('requires a session for every staff operation, including malformed input', async () => {
    expect((await app.inject('/')).body).toContain('Fidelity — merchant loyalty cards');
    expect((await app.inject('/?lang=ar')).body).toContain('Fidelity — بطاقات ولاء التجار');
    expect((await app.inject('/staff')).headers.location).toBe('/staff/login?lang=en');
    expect((await app.inject('/staff/scan')).headers.location).toBe('/staff/login?lang=en');
    for (const path of ['lookup', 'confirm-drink']) {
      const result = await app.inject({ method: 'POST', url: `/api/staff/${path}`, payload: {} });
      expect(result.statusCode).toBe(401);
      expect(result.json().error).toBe('UNAUTHENTICATED');
    }
    const tampered = await post(
      'lookup',
      { token: 'A'.repeat(22) },
      { ...user, cookie: `${user.cookie}tampered` },
    );
    expect(tampered.statusCode).toBe(401);
  });

  it('stores only hashed tokens and uses HttpOnly, SameSite=Lax cookies', async () => {
    const sessions = await workspace.db.staffSession.findMany({ where: { staffUserId: staffId } });
    expect(sessions.length).toBeGreaterThan(0);
    for (const session of sessions) {
      expect(session.tokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(user.cookie).not.toContain(session.tokenHash);
    }
    const form = await app.inject('/staff/login');
    expect(String(form.headers['set-cookie'])).toContain('HttpOnly');
    expect(String(form.headers['set-cookie'])).toContain('SameSite=Lax');
    expect(String(form.headers['set-cookie'])).not.toContain('Secure');
  });

  it('sets secure cookies in production and rejects a missing production secret', async () => {
    expect(() => loadConfig({ MONGODB_URI: workspace.url, NODE_ENV: 'production' })).toThrow();
    const secureApp = await buildApp({
      db: workspace.db,
      config: loadConfig({
        MONGODB_URI: workspace.url,
        NODE_ENV: 'production',
        SESSION_SECRET: secret,
        BASE_URL: 'https://loyalty.example',
        LOG_LEVEL: 'silent',
      }),
    });
    try {
      expect(String((await secureApp.inject('/staff/login')).headers['set-cookie'])).toContain(
        'Secure',
      );
    } finally {
      await secureApp.close();
    }
  });

  it('rejects bad credentials without revealing account existence', async () => {
    const failures = [];
    for (const email of ['staff@example.com', 'nobody@example.com']) {
      const form = await app.inject('/staff/login');
      const csrfToken = form.body.match(/name="csrfToken" value="([^"]+)"/)![1]!;
      const cookie = form.cookies[0]!;
      const result = await app.inject({
        method: 'POST',
        url: '/staff/login',
        headers: { cookie: `${cookie.name}=${cookie.value}` },
        payload: { email, password: 'wrong', csrfToken },
      });
      expect(result.statusCode).toBe(401);
      expect(result.cookies.some((entry) => entry.name === 'fidelity_staff')).toBe(false);
      failures.push(result.body.replace(/value="[^"]+"/, 'value="csrf"'));
    }
    expect(failures[0]).toBe(failures[1]);
  });

  it('renders login infrastructure failures inline instead of redirecting away', async () => {
    const form = await app.inject('/staff/login?lang=en');
    const csrfToken = form.body.match(/name="csrfToken" value="([^"]+)"/)![1]!;
    const cookie = form.cookies.find((entry) => entry.name === 'fidelity_login_csrf')!;
    const databaseError = Object.assign(new Error('missing StaffUser column'), { code: 'P2022' });
    const findUnique = vi
      .spyOn(workspace.db.staffUser, 'findUnique')
      .mockRejectedValue(databaseError);

    try {
      const result = await app.inject({
        method: 'POST',
        url: '/staff/login?lang=en',
        headers: { cookie: `${cookie.name}=${cookie.value}` },
        payload: { email: 'staff@example.com', password, csrfToken },
      });

      expect(result.statusCode).toBe(500);
      expect(result.headers.location).toBeUndefined();
      expect(result.body).toContain('name="password"');
      expect(result.body).toContain('We couldn’t sign you in right now. Please try again shortly.');
      expect(result.body).not.toContain('missing StaffUser column');
    } finally {
      findUnique.mockRestore();
    }
  });

  it('rejects login CSRF, missing session CSRF, and cross-site requests', async () => {
    const loginResult = await app.inject({
      method: 'POST',
      url: '/staff/login',
      payload: { email: 'staff@example.com', password, csrfToken: 'made-up' },
    });
    expect(loginResult.statusCode).toBe(403);
    const pass = await newPass();
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink',
      headers: { cookie: user.cookie },
      payload: { token: pass.token, idempotencyKey: randomUUID() },
    });
    expect(noCsrf.statusCode).toBe(403);
    const crossSite = await app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink',
      headers: {
        cookie: user.cookie,
        'x-csrf-token': user.csrf,
        origin: 'https://attacker.example',
      },
      payload: { token: pass.token, idempotencyKey: randomUUID() },
    });
    expect(crossSite.statusCode).toBe(403);
    const nullCrossSite = await app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink',
      headers: {
        cookie: user.cookie,
        'x-csrf-token': user.csrf,
        origin: 'null',
        'sec-fetch-site': 'cross-site',
      },
      payload: { token: pass.token, idempotencyKey: randomUUID() },
    });
    expect(nullCrossSite.statusCode).toBe(403);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
  });

  it('expires and revokes database sessions, including replay after logout', async () => {
    const result = await app.inject({
      method: 'POST',
      url: '/staff/logout',
      headers: { cookie: user.cookie },
      payload: { csrfToken: user.csrf },
    });
    expect(result.statusCode).toBe(303);
    expect((await post('lookup', { token: 'A'.repeat(22) })).statusCode).toBe(401);
    user = await login();
    await workspace.db.staffSession.updateMany({
      where: { staffUserId: staffId },
      data: { expiresAt: new Date(0) },
    });
    expect((await post('lookup', { token: 'A'.repeat(22) })).statusCode).toBe(401);
  });

  it('uses restaurant-scoped lookup with no phone or wallet secrets', async () => {
    const pass = await newPass(1);
    const result = await post('lookup', { token: pass.token });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({
      programRevision: 0,
      customerName: 'Loyal Guest',
      rank: 'Red',
      discountPct: 0,
      points: 1,
      iconsFilled: 1,
      stampCount: 8,
      cooldownRemainingSeconds: 0,
    });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).not.toContain(pass.appleAuthToken);
    expect(result.body).not.toContain('+974');
  });

  it('rejects cross-restaurant lookup and confirmation without leaking card existence', async () => {
    const pass = await newPass(0, otherRestaurantId);
    const lookup = await post('lookup', { token: pass.token });
    const attempt = await confirm(pass.token);
    expect(lookup.statusCode).toBe(404);
    expect(attempt.statusCode).toBe(404);
    expect((await confirm('A'.repeat(22))).body).toBe(attempt.body);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
  });

  it('applies the pre-drink discount at rank-up and updates the preview version atomically', async () => {
    const pass = await newPass(1);
    const before = (await app.inject(`/api/card/${pass.token}/state`)).json();
    const response = await confirm(pass.token);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      points: 2,
      rank: 'Bronze',
      iconsFilled: 2,
      discountPct: 5,
      appliedDiscountPct: 0,
      rankUp: true,
      cooldownRemainingSeconds: 120,
    });
    const stored = await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    expect(stored.updateTag).toBeGreaterThan(pass.updateTag);
    expect(stored.lastUpdated.getTime()).toBeGreaterThanOrEqual(
      Date.parse(response.json().confirmedAt),
    );
    const state = await app.inject(`/api/card/${pass.token}/state`);
    expect(Object.keys(state.json())).toEqual(['version']);
    expect(state.json().version).not.toBe(before.version);
    const card = await app.inject(`/card/${pass.token}`);
    expect(card.body).toContain('2 / 8 stamps collected');
    expect(card.body).toContain('background:#8D6E63');
  });

  it('returns one identical result for concurrent retries with the same key', async () => {
    const pass = await newPass(1);
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 8 }, () => confirm(pass.token, key)));
    expect(responses.map((result) => result.statusCode)).toEqual(Array(8).fill(200));
    expect(new Set(responses.map((result) => result.body)).size).toBe(1);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(2);
    const tag = (await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag;
    expect((await confirm(pass.token, key)).body).toBe(responses[0]!.body);
    expect((await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag).toBe(
      tag,
    );
  });

  it('serializes competing different keys so cooldown permits only one event', async () => {
    const pass = await newPass();
    const responses = await Promise.all(Array.from({ length: 6 }, () => confirm(pass.token)));
    expect(responses.filter((result) => result.statusCode === 200)).toHaveLength(1);
    expect(responses.filter((result) => result.statusCode === 409)).toHaveLength(5);
    for (const response of responses.filter((result) => result.statusCode === 409)) {
      expect(response.json().error).toBe('COOLDOWN');
      expect(response.json().cooldownRemainingSeconds).toBeGreaterThan(0);
    }
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
  });

  it('rejects a global idempotency key reused across passes or staff users', async () => {
    const first = await newPass();
    const second = await newPass();
    const key = randomUUID();
    const responses = await Promise.all([confirm(first.token, key), confirm(second.token, key)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect(await workspace.db.drinkEvent.count({ where: { idempotencyKey: key } })).toBe(1);
    const winner = responses[0]!.statusCode === 200 ? first : second;
    const coworker = await login('coworker@example.com');
    const replay = await confirm(winner.token, key, coworker);
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('keeps the original purchase result after later visits', async () => {
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 0 },
    });
    const pass = await newPass(1);
    const key = randomUUID();
    const original = await confirm(pass.token, key);
    expect((await confirm(pass.token)).json().appliedDiscountPct).toBe(5);
    const replay = await confirm(pass.token, key);
    expect(replay.body).toBe(original.body);
    expect(replay.json().appliedDiscountPct).toBe(0);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(3);
  });

  it('allows all distinct requests with zero cooldown and does not lose points', async () => {
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 0 },
    });
    const pass = await newPass();
    const responses = await Promise.all(Array.from({ length: 9 }, () => confirm(pass.token)));
    expect(responses.every((response) => response.statusCode === 200)).toBe(true);
    const points = responses
      .map((response) => response.json().points)
      .sort((a: number, b: number) => a - b);
    expect(points).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(responses.find((response) => response.json().points === 8)!.json().iconsFilled).toBe(8);
    expect((await post('lookup', { token: pass.token })).json().iconsFilled).toBe(1);
  });

  it('enforces configured cooldown and allows confirmation after expiry', async () => {
    const pass = await newPass();
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 30 },
    });
    await workspace.db.drinkEvent.create({
      data: {
        passId: pass.id,
        staffUserId: staffId,
        idempotencyKey: randomUUID(),
        createdAt: new Date(Date.now() - 10000),
      },
    });
    const response = await confirm(pass.token);
    expect(response.statusCode).toBe(409);
    expect(response.json().cooldownRemainingSeconds).toBeGreaterThanOrEqual(18);
    expect(response.json().cooldownRemainingSeconds).toBeLessThanOrEqual(20);
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 5 },
    });
    expect((await confirm(pass.token)).statusCode).toBe(200);
  });

  it('rolls back the ledger if the version update fails', async () => {
    const pass = await newPass();
    failNextMongoOperationForTests('pass.update');
    const response = await confirm(pass.token);
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toBe('INTERNAL_ERROR');
    expect(response.body).not.toContain('MONGO_TEST_FAILPOINT');
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
    expect((await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag).toBe(
      pass.updateTag,
    );
  });

  it('validates requests and translates API errors without logging secrets', async () => {
    const pass = await newPass();
    expect(
      (await post('confirm-drink', { token: pass.token, idempotencyKey: 'bad' })).statusCode,
    ).toBe(400);
    expect(
      (await post('lookup', { token: pass.token, restaurantId: otherRestaurantId })).statusCode,
    ).toBe(400);
    expect((await post('lookup', { token: ['bad'] })).statusCode).toBe(400);
    await confirm(pass.token);
    const arabic = await app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink?lang=ar',
      headers: { cookie: user.cookie, 'x-csrf-token': user.csrf },
      payload: { token: pass.token, idempotencyKey: randomUUID() },
    });
    expect(arabic.statusCode).toBe(409);
    expect(arabic.json().message).toContain('يرجى الانتظار');
    for (const value of [
      pass.token,
      pass.appleAuthToken,
      'Loyal Guest',
      password,
      user.cookie,
      user.csrf,
    ])
      expect(logs).not.toContain(value);
  });

  it('rate-limits API calls per staff user rather than per IP', async () => {
    const pass = await newPass();
    for (let i = 0; i < 120; i++)
      expect((await post('lookup', { token: pass.token })).statusCode).toBe(200);
    const limited = await post('lookup', { token: pass.token });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('RATE_LIMITED');
    const coworker = await login('coworker@example.com');
    expect((await post('lookup', { token: pass.token }, coworker)).statusCode).toBe(200);
  });

  it('serves a localized installable PWA with local scanner assets', async () => {
    const scan = await app.inject({ url: '/staff/scan?lang=ar', headers: { cookie: user.cookie } });
    expect(scan.body).toContain('dir="rtl"');
    expect(scan.body).toContain('تأكيد المشروب');
    expect(scan.headers['cache-control']).toBe('no-store');
    const manifest = await app.inject('/staff/manifest.webmanifest?lang=ar');
    expect(manifest.json()).toMatchObject({
      start_url: '/staff/stats?lang=ar',
      display: 'standalone',
      scope: '/staff/',
      dir: 'rtl',
    });
    expect((await app.inject('/assets/html5-qrcode.js')).statusCode).toBe(200);
    expect((await app.inject('/assets/staff-icon-192.png')).headers['content-type']).toBe(
      'image/png',
    );
    expect((await app.inject('/staff/sw.js')).headers['cache-control']).toBe('no-cache');
    expect((await app.inject('/staff/offline?lang=ar')).body).toContain('يحتاج الماسح إلى اتصال');
  });
});
