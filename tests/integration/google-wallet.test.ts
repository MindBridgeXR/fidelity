import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { GoogleRequestError } from '../../src/wallet/google.js';
import { isolatedDatabase } from '../helpers/database.js';
import { FakeGoogleClient } from '../helpers/google.js';
import { staffLogin } from '../helpers/staff-login.js';

describe('Google Wallet enrollment and updates', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let client: FakeGoogleClient;
  let restaurantId: string;
  let staffId: string;
  let headers: Awaited<ReturnType<typeof staffLogin>>;
  let logs = '';
  let sequence = 0;
  const secret = 'google-integration-test-session-secret-32-characters';
  const logger = pino(
    new Writable({
      write(chunk, _encoding, done) {
        logs += String(chunk);
        done();
      },
    }),
  );
  const config = () =>
    loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: workspace.url,
      BASE_URL: 'https://loyalty.example',
      SESSION_SECRET: secret,
      STRIP_CACHE_DIR: workspace.cacheDir,
      WALLET_MOCK: 'false',
    });
  beforeAll(async () => {
    workspace = await isolatedDatabase();
    restaurantId = (
      await seedRestaurant(workspace.db, {
        slug: 'wallet-cafe',
        name: 'Wallet Café',
        cooldownSeconds: 120,
        tiers: [
          { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
          { name: 'Bronze', minPoints: 2, discountPct: 5, color: '#8D6E63' },
        ],
        staff: [{ email: 'wallet@example.com', name: 'Sara', password: 'wallet-test-password' }],
      })
    ).id;
    staffId = (
      await workspace.db.staffUser.findUniqueOrThrow({ where: { email: 'wallet@example.com' } })
    ).id;
  });
  beforeEach(async () => {
    logs = '';
    await workspace.db.walletDelivery.updateMany({
      data: { status: 'SUCCEEDED', leaseToken: null, lockedUntil: null },
    });
    client = new FakeGoogleClient();
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 120 },
    });
    app = await buildApp({
      db: workspace.db,
      config: config(),
      googleClient: client,
      walletRetry: { baseDelayMs: 20, maxAttempts: 3, pollIntervalMs: 10 },
      logger,
    });
    headers = await staffLogin(app, 'wallet@example.com', 'wallet-test-password');
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });

  async function signup(phone = `55${String(++sequence).padStart(6, '0')}`, target = app) {
    const response = await target.inject({
      method: 'POST',
      url: '/join/wallet-cafe',
      payload: { name: 'Private Guest', phone },
    });
    expect(response.statusCode).toBe(303);
    const token = response.headers.location!.split('/')[2]!.split('?')[0]!;
    const pass = await workspace.db.pass.findUniqueOrThrow({ where: { token } });
    return { ...pass, objectId: `${client.issuerId}.${pass.googleObjectId}`, phone };
  }
  const waitObject = (id: string, points: number) =>
    vi.waitFor(
      () => {
        expect(client.objects.get(id)?.loyaltyPoints?.balance?.int).toBe(points);
      },
      { timeout: 5000, interval: 10 },
    );
  const confirm = (token: string, key = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink',
      headers,
      payload: { token, idempotencyKey: key },
    });

  it('provisions after sign-up commits and serves the exact public hero image and default logo', async () => {
    let observedCommit = false;
    client.beforePatch = async (id) => {
      const pass = await workspace.db.pass.findUnique({
        where: { googleObjectId: id.split('.')[1]! },
      });
      observedCommit = Boolean(pass);
    };
    const pass = await signup();
    await waitObject(pass.objectId, 0);
    expect(observedCommit).toBe(true);
    expect(client.classes.size).toBe(1);
    expect(client.objects.get(pass.objectId)?.barcode?.value).toBe(pass.token);
    const card = await app.inject(`/card/${pass.token}`);
    expect(card.body).toContain('Download my QR code');
    expect(card.body).not.toContain('id="google-wallet"');
    const uri = client.objects.get(pass.objectId)!.heroImage!.sourceUri!.uri!;
    const imagePath = new URL(uri).pathname;
    expect(card.body).toContain(imagePath);
    const png = await app.inject(imagePath);
    expect(png.statusCode).toBe(200);
    expect(png.headers['cache-control']).toContain('immutable');
    expect(png.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(await sharp(png.rawPayload).metadata()).toMatchObject({
      format: 'png',
      width: 1125,
      height: 432,
    });
    const logo = await app.inject('/assets/wallet-logo.png');
    expect(logo.headers['content-type']).toBe('image/png');
    expect(await sharp(logo.rawPayload).metadata()).toMatchObject({ width: 660, height: 660 });
  });

  it('keeps one object for duplicate sign-up and concurrent saves', async () => {
    const pass = await signup();
    await waitObject(pass.objectId, 0);
    const duplicate = await signup(pass.phone);
    expect(duplicate.token).toBe(pass.token);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => app.inject(`/card/${pass.token}/google`)),
    );
    for (const result of results) {
      expect(result.statusCode).toBe(303);
      expect(result.headers.location).toBe(
        `https://pay.google.com/gp/v/save/test-${pass.objectId}`,
      );
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['referrer-policy']).toBe('no-referrer');
    }
    expect(client.objects.size).toBe(1);
    expect(client.calls.filter((call) => call.method === 'insertObject')).toHaveLength(1);
    expect(client.calls.filter((call) => call.method === 'insertClass')).toHaveLength(1);
    expect(
      (await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).googleObjectId,
    ).toBe(pass.googleObjectId);
  });

  it('recovers class/object insert races and repairs a missing object before signing', async () => {
    const local = await enroll(
      workspace.db,
      restaurantId,
      'Race Guest',
      `+97455${String(++sequence).padStart(6, '0')}`,
    );
    client.classInsertRace = true;
    client.objectInsertRace = true;
    const response = await app.inject(`/card/${local.token}/google`);
    expect(response.statusCode).toBe(303);
    expect(client.calls.some((call) => call.method === 'patchClass')).toBe(true);
    // The durable worker may also reconcile the enrollment while the foreground
    // save runs. Both paths must recover the insert race and keep one object.
    expect(
      client.calls.filter((call) => call.method === 'patchObject').length,
    ).toBeGreaterThanOrEqual(2);
    expect(client.objects.size).toBe(1);
    expect(client.calls.filter((call) => call.method === 'insertObject')).toHaveLength(1);
    expect(client.objects.get(`${client.issuerId}.${local.googleObjectId}`)?.accountName).toBe(
      'Race Guest',
    );
  });

  it('patches rank, hero image and class color after a drink without changing another customer', async () => {
    const pass = await signup();
    const other = await signup();
    await waitObject(pass.objectId, 0);
    await waitObject(other.objectId, 0);
    const oldClassId = client.objects.get(pass.objectId)!.classId!;
    const oldHero = client.objects.get(pass.objectId)!.heroImage!.sourceUri!.uri;
    await workspace.db.drinkEvent.create({
      data: {
        passId: pass.id,
        staffUserId: staffId,
        idempotencyKey: randomUUID(),
        createdAt: new Date(Date.now() - 3600000),
      },
    });
    const result = await confirm(pass.token);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ appliedDiscountPct: 0, discountPct: 5, rankUp: true });
    await waitObject(pass.objectId, 2);
    const object = client.objects.get(pass.objectId)!;
    expect(object.classId).not.toBe(oldClassId);
    expect(client.classes.get(object.classId!)?.hexBackgroundColor).toBe('#8D6E63');
    expect(object.textModulesData?.find((field) => field.id === 'discount')?.body).toBe('5%');
    expect(object.heroImage!.sourceUri!.uri).not.toBe(oldHero);
    expect(client.objects.get(other.objectId)?.classId).toBe(oldClassId);
    expect(client.classes.get(oldClassId)?.hexBackgroundColor).toBe('#C62828');
  });

  it('does not block confirmation on an in-flight Google call and retries a transient failure', async () => {
    const pass = await signup();
    await waitObject(pass.objectId, 0);
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    let started = false;
    client.beforePatch = async () => {
      client.beforePatch = undefined;
      expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
      started = true;
      await pending;
    };
    try {
      const result = await confirm(pass.token);
      expect(result.statusCode).toBe(200);
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 3000 });
      expect(client.objects.get(pass.objectId)?.loyaltyPoints?.balance?.int).toBe(0);
    } finally {
      fail(new GoogleRequestError(503));
    }
    await waitObject(pass.objectId, 1);
    expect(logs).toContain('WALLET_DELIVERY_RESULT');
    expect(logs).toContain('PENDING');
    expect(logs).not.toContain(pass.token);
    expect(logs).not.toContain('Private Guest');
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
  });

  it('serializes foreground saves with background updates and re-reads current points on retry', async () => {
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 0 },
    });
    const pass = await signup();
    await waitObject(pass.objectId, 0);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const versions: number[] = [];
    let active = 0;
    let maximumActive = 0;
    client.beforePatch = async (_id, object) => {
      active++;
      maximumActive = Math.max(maximumActive, active);
      versions.push(object.loyaltyPoints!.balance!.int!);
      if (versions.length === 1) await pending;
      active--;
    };
    try {
      expect((await confirm(pass.token)).statusCode).toBe(200);
      await vi.waitFor(() => expect(versions).toEqual([1]));
      expect((await confirm(pass.token)).statusCode).toBe(200);
      const saving = app.inject(`/card/${pass.token}/google`);
      release();
      expect((await saving).statusCode).toBe(303);
      await waitObject(pass.objectId, 2);
      await vi.waitFor(() => expect(versions.length).toBeGreaterThanOrEqual(2));
      expect(maximumActive).toBe(1);
      expect(versions).toEqual([...versions].sort());
    } finally {
      release();
    }
  });

  it('does not schedule extra writes on rejected confirmations or successful idempotent replays', async () => {
    const pass = await signup();
    await waitObject(pass.objectId, 0);
    const key = randomUUID();
    const first = await confirm(pass.token, key);
    await waitObject(pass.objectId, 1);
    const callCount = client.calls.length;
    expect((await confirm(pass.token)).statusCode).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.calls.length).toBe(callCount);
    const replay = await confirm(pass.token, key);
    expect(replay.body).toBe(first.body);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.calls.length).toBe(callCount);
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
  });

  it('keeps enrollment available during a provider failure and returns sanitized 503 save errors', async () => {
    client.failure = new Error('Bearer secret; Private Guest; private_key=do-not-log');
    const pass = await signup();
    const result = await app.inject(`/card/${pass.token}/google?lang=ar`);
    expect(result.statusCode).toBe(503);
    expect(result.body).toContain('غير متاح مؤقتاً');
    expect((await app.inject(`/card/${pass.token}`)).statusCode).toBe(200);
    expect(result.body).not.toContain('do-not-log');
    expect(logs).not.toContain('do-not-log');
    expect(logs).not.toContain(pass.token);
    expect(logs).not.toContain('Private Guest');
  });

  it('makes no Google calls in mock mode even with a supplied client', async () => {
    // A live worker sharing this database would intentionally pick up durable
    // intents created by any instance. Stop it to test the mock instance alone.
    await app.close();
    const mock = await buildApp({
      db: workspace.db,
      config: { ...config(), WALLET_MOCK: true },
      googleClient: client,
      logger,
    });
    try {
      const pass = await signup(undefined, mock);
      const preview = await mock.inject(`/card/${pass.token}/google?lang=ar`);
      expect(preview.statusCode).toBe(200);
      expect(preview.body).toContain('معاينة Google Wallet');
      expect(preview.body).toContain('لا تُحفظ البطاقة');
      expect(preview.body).toContain('dir="rtl"');
      expect(client.calls).toHaveLength(0);
    } finally {
      await mock.close();
    }
  });

  it('starts without credentials and handles invalid service-account files with a clear 503', async () => {
    const pass = await enroll(
      workspace.db,
      restaurantId,
      'Local Guest',
      `+97455${String(++sequence).padStart(6, '0')}`,
    );
    const invalidFile = join(workspace.cacheDir, 'invalid-account.json');
    await writeFile(invalidFile, JSON.stringify({ private_key: 'PRIVATE-CREDENTIAL-MARKER' }));
    for (const extra of [
      {},
      { GOOGLE_ISSUER_ID: '123', GOOGLE_SERVICE_ACCOUNT_JSON_PATH: invalidFile },
    ]) {
      const unavailable = await buildApp({
        db: workspace.db,
        config: { ...config(), ...extra },
        logger,
      });
      try {
        expect((await unavailable.inject('/healthz')).statusCode).toBe(200);
        const result = await unavailable.inject(`/card/${pass.token}/google`);
        expect(result.statusCode).toBe(503);
        expect(result.body).toContain('Google Wallet is not configured');
        expect(result.body).not.toContain('PRIVATE-CREDENTIAL-MARKER');
        expect(logs).not.toContain('PRIVATE-CREDENTIAL-MARKER');
      } finally {
        await unavailable.close();
      }
    }
  });
});
