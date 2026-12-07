import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { unzipSync } from 'fflate';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { nextPassUpdateTag } from '../../src/db/passUpdates.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { ApnsError } from '../../src/wallet/apns.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';
import { FakeApnsClient, testCertificates, testPassTypeId, testTeamId } from '../helpers/apple.js';
import { staffLogin } from '../helpers/staff-login.js';
import { opensslExecutable } from '../helpers/openssl.js';

describe('Apple Wallet PassKit protocol', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let apns: FakeApnsClient;
  let certificates: ReturnType<typeof testCertificates>;
  let restaurantId: string;
  let otherRestaurantId: string;
  let staff: Awaited<ReturnType<typeof staffLogin>>;
  let logs = '';
  let sequence = 0;
  const secret = 'apple-integration-session-secret-more-than-32-characters';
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
      SESSION_SECRET: secret,
      BASE_URL: 'https://loyalty.example',
      STRIP_CACHE_DIR: workspace.cacheDir,
      WALLET_MOCK: 'false',
    });
  beforeAll(async () => {
    certificates = testCertificates();
    workspace = await isolatedDatabase();
    const base = {
      name: 'Apple Café',
      tiers: [
        { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
        { name: 'Bronze', minPoints: 2, discountPct: 5, color: '#8D6E63' },
      ],
    };
    restaurantId = (
      await seedRestaurant(workspace.db, {
        ...base,
        slug: 'apple-cafe',
        staff: [{ email: 'apple@example.com', name: 'Sara', password: 'apple-test-password' }],
      })
    ).id;
    otherRestaurantId = (await seedRestaurant(workspace.db, { ...base, slug: 'other-apple-cafe' }))
      .id;
  });
  beforeEach(async () => {
    logs = '';
    await workspace.db.walletDelivery.updateMany({
      data: { status: 'SUCCEEDED', leaseToken: null, lockedUntil: null },
    });
    apns = new FakeApnsClient();
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 120 },
    });
    app = await buildApp({
      db: workspace.db,
      config: config(),
      logger,
      walletRetry: { baseDelayMs: 20, maxAttempts: 3, pollIntervalMs: 10 },
      apple: {
        signer: createAppleSigner(certificates.credentials, config().BASE_URL, workspace.cacheDir),
        apns,
      },
    });
    staff = await staffLogin(app, 'apple@example.com', 'apple-test-password');
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });

  const newPass = (restaurant = restaurantId) =>
    enroll(workspace.db, restaurant, 'Apple Guest', `+97455${String(++sequence).padStart(6, '0')}`);
  type Pass = Awaited<ReturnType<typeof newPass>>;
  const auth = (pass: Pass) => ({ authorization: `ApplePass ${pass.appleAuthToken}` });
  const registrationUrl = (pass: Pass, deviceId: string) =>
    `/v1/devices/${deviceId}/registrations/${testPassTypeId}/${pass.appleSerial}`;
  const register = (pass: Pass, deviceId: string, pushToken = 'a'.repeat(64)) =>
    app.inject({
      method: 'POST',
      url: registrationUrl(pass, deviceId),
      headers: auth(pass),
      payload: { pushToken },
    });
  const list = (deviceId: string, since?: string) =>
    app.inject(
      `/v1/devices/${deviceId}/registrations/${testPassTypeId}${since === undefined ? '' : `?passesUpdatedSince=${since}`}`,
    );
  const download = (pass: Pass, headers = {}) =>
    app.inject({
      url: `/v1/passes/${testPassTypeId}/${pass.appleSerial}`,
      headers: { ...auth(pass), ...headers },
    });
  const confirm = (pass: Pass, key = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: '/api/staff/confirm-drink',
      headers: staff,
      payload: { token: pass.token, idempotencyKey: key },
    });
  async function initialPushes(count: number) {
    await vi.waitFor(() => expect(apns.calls.length).toBeGreaterThanOrEqual(count), {
      timeout: 3000,
      interval: 10,
    });
    await new Promise((resolve) => setImmediate(resolve));
    apns.calls = [];
  }

  it('serves a signed pkpass and independently verifies its PKCS#7 signature with OpenSSL', async () => {
    const pass = await newPass();
    const response = await download(pass);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/vnd.apple.pkpass');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toContain('loyalty.pkpass');
    const files = unzipSync(response.rawPayload);
    const data = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(data).toMatchObject({
      serialNumber: pass.appleSerial,
      authenticationToken: pass.appleAuthToken,
      webServiceURL: 'https://loyalty.example',
    });
    expect(data.barcodes[0].message).toBe(pass.token);
    const signaturePath = join(workspace.cacheDir, 'signature.der');
    const manifestPath = join(workspace.cacheDir, 'manifest.json');
    const rootPath = join(workspace.cacheDir, 'root.pem');
    await writeFile(signaturePath, files.signature!);
    await writeFile(manifestPath, files['manifest.json']!);
    await writeFile(rootPath, certificates.root);
    const verified = execFileSync(
      opensslExecutable(),
      [
        'cms',
        '-verify',
        '-binary',
        '-inform',
        'DER',
        '-in',
        signaturePath,
        '-content',
        manifestPath,
        '-CAfile',
        rootPath,
        '-purpose',
        'any',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 },
    );
    expect(verified.equals(Buffer.from(files['manifest.json']!))).toBe(true);
    const html = await app.inject({
      url: `/card/${pass.token}`,
      headers: { 'user-agent': 'iPhone' },
    });
    expect(html.body).toContain('Download my QR code');
    expect(html.body).not.toContain('id="apple-wallet"');
    expect(html.body).not.toContain('id="google-wallet"');
    expect(html.body).not.toContain(pass.appleAuthToken);
  });

  it('returns 201 for a new registration and 200 for concurrent duplicates', async () => {
    const pass = await newPass();
    const device = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, () => register(pass, device)));
    expect(results.filter((result) => result.statusCode === 201)).toHaveLength(1);
    expect(results.filter((result) => result.statusCode === 200)).toHaveLength(5);
    expect(await workspace.db.appleDevice.count({ where: { deviceLibraryId: device } })).toBe(1);
    const record = await workspace.db.appleDevice.findUniqueOrThrow({
      where: { deviceLibraryId: device },
    });
    expect(
      await workspace.db.appleRegistration.count({
        where: { passId: pass.id, deviceId: record.id },
      }),
    ).toBe(1);
    expect((await register(pass, device, 'b'.repeat(64))).statusCode).toBe(200);
    expect(
      (await workspace.db.appleDevice.findUniqueOrThrow({ where: { id: record.id } })).pushToken,
    ).toBe('b'.repeat(64));
  });

  it('rejects bad tokens, wrong serial/type and cross-pass secrets on all individual-pass endpoints', async () => {
    const pass = await newPass();
    const other = await newPass();
    const device = randomUUID();
    for (const headers of [
      {},
      { authorization: 'ApplePass invalid' },
      auth(other),
      { authorization: `Bearer ${pass.appleAuthToken}` },
    ]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: registrationUrl(pass, device),
            headers,
            payload: { pushToken: 'a'.repeat(64) },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ method: 'DELETE', url: registrationUrl(pass, device), headers }))
          .statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ url: `/v1/passes/${testPassTypeId}/${pass.appleSerial}`, headers }))
          .statusCode,
      ).toBe(401);
    }
    expect(
      (
        await app.inject({
          url: `/v1/passes/pass.com.other/${pass.appleSerial}`,
          headers: auth(pass),
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: `/v1/passes/${testPassTypeId}/${randomUUID()}`,
          headers: auth(pass),
        })
      ).statusCode,
    ).toBe(401);
    expect(await workspace.db.appleRegistration.count({ where: { passId: pass.id } })).toBe(0);
  });

  it('lists only registered passes using the device secret, and returns 204 when unchanged', async () => {
    const first = await newPass();
    const foreign = await newPass(otherRestaurantId);
    const device = randomUUID();
    const otherDevice = randomUUID();
    expect((await register(first, device)).statusCode).toBe(201);
    expect((await register(foreign, otherDevice, 'b'.repeat(64))).statusCode).toBe(201);
    const response = await list(device);
    expect(response.statusCode).toBe(200);
    expect(response.json().serialNumbers).toEqual([first.appleSerial]);
    expect((await list(device, '')).json().serialNumbers).toEqual([first.appleSerial]);
    expect(response.json().lastUpdated).toMatch(/^\d+$/);
    expect((await list(device, response.json().lastUpdated)).statusCode).toBe(204);
    expect((await list(randomUUID())).statusCode).toBe(204);
    expect(response.body).not.toContain(first.appleAuthToken);
    expect(response.body).not.toContain('Apple Guest');
    expect(
      (await app.inject(`/v1/devices/${device}/registrations/pass.com.other`)).statusCode,
    ).toBe(404);
  });

  it('includes an older pass newly registered after a previous watermark', async () => {
    const older = await newPass();
    const newer = await newPass();
    const device = randomUUID();
    await register(newer, device);
    const watermark = (await list(device)).json().lastUpdated;
    expect(older.updateTag).toBeLessThan(BigInt(watermark));
    await register(older, device);
    const delta = await list(device, watermark);
    expect(delta.json().serialNumbers).toEqual([older.appleSerial]);
    expect(BigInt(delta.json().lastUpdated)).toBeGreaterThan(BigInt(watermark));
  });

  it('deletes one registration at a time and removes orphan devices idempotently', async () => {
    const first = await newPass();
    const second = await newPass();
    const device = randomUUID();
    await register(first, device);
    await register(second, device);
    const remove = (pass: Pass) =>
      app.inject({ method: 'DELETE', url: registrationUrl(pass, device), headers: auth(pass) });
    expect((await remove(first)).statusCode).toBe(200);
    expect((await list(device)).json().serialNumbers).toEqual([second.appleSerial]);
    expect((await remove(first)).statusCode).toBe(200);
    expect((await remove(second)).statusCode).toBe(200);
    expect(
      await workspace.db.appleDevice.findUnique({ where: { deviceLibraryId: device } }),
    ).toBeNull();
    expect((await remove(second)).statusCode).toBe(200);
  });

  it('honors conditional downloads and never hides rapid subsequent updates', async () => {
    const pass = await newPass();
    await workspace.db.pass.update({
      where: { id: pass.id },
      data: { lastUpdated: new Date(Date.now() - 5000) },
    });
    const initial = await download(pass);
    expect(initial.statusCode).toBe(200);
    expect(initial.headers['last-modified']).toBeDefined();
    expect(
      (await download(pass, { 'if-modified-since': initial.headers['last-modified']! })).statusCode,
    ).toBe(304);
    expect((await download(pass, { 'if-none-match': initial.headers.etag! })).statusCode).toBe(304);
    expect((await download(pass, { 'if-modified-since': 'invalid' })).statusCode).toBe(200);
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 0 },
    });
    expect((await confirm(pass)).statusCode).toBe(200);
    const changed = await download(pass, {
      'if-modified-since': initial.headers['last-modified']!,
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(initial.headers.etag);
    expect((await confirm(pass)).json().rankUp).toBe(true);
    const changedAgain = await download(pass, { 'if-none-match': changed.headers.etag! });
    expect(changedAgain.statusCode).toBe(200);
    const data = JSON.parse(
      Buffer.from(unzipSync(changedAgain.rawPayload)['pass.json']!).toString(),
    );
    expect(data.storeCard.secondaryFields[1].value).toBe('5%');
    expect(data.backgroundColor).toBe('rgb(141, 110, 99)');
    expect(data.authenticationToken).toBe(pass.appleAuthToken);
    expect((await download(pass, { 'if-none-match': changedAgain.headers.etag! })).statusCode).toBe(
      304,
    );
  });

  it('notifies only registered devices after commit and skips unchanged confirmation replays', async () => {
    const pass = await newPass();
    const other = await newPass();
    await register(pass, randomUUID(), 'a'.repeat(64));
    await register(pass, randomUUID(), 'b'.repeat(64));
    await register(other, randomUUID(), 'c'.repeat(64));
    await vi.waitFor(() =>
      expect(new Set(apns.calls)).toEqual(
        new Set(['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    apns.calls = [];
    apns.behavior = async () => {
      expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
      return 'sent';
    };
    const key = randomUUID();
    expect((await confirm(pass, key)).statusCode).toBe(200);
    await vi.waitFor(() => expect(apns.calls.sort()).toEqual(['a'.repeat(64), 'b'.repeat(64)]));
    await new Promise((resolve) => setImmediate(resolve));
    expect((await confirm(pass, key)).statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(apns.calls).toHaveLength(2);
  });

  it('keeps confirmation successful while APNs is delayed and retries transient failures', async () => {
    const pass = await newPass();
    await register(pass, randomUUID());
    await initialPushes(1);
    let fail!: (error: Error) => void;
    const pending = new Promise<'sent'>((_resolve, reject) => {
      fail = reject;
    });
    apns.behavior = async () => {
      apns.behavior = undefined;
      return pending;
    };
    try {
      expect((await confirm(pass)).statusCode).toBe(200);
      await vi.waitFor(() => expect(apns.calls).toHaveLength(1));
    } finally {
      fail(new ApnsError(true, 503));
    }
    await vi.waitFor(() => expect(apns.calls).toHaveLength(2));
    expect(logs).toContain('WALLET_DELIVERY_RESULT');
    expect(logs).toContain('PENDING');
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(1);
  });

  it('removes invalid push tokens but preserves a token refreshed during an in-flight failure', async () => {
    const pass = await newPass();
    const device = randomUUID();
    await register(pass, device);
    await initialPushes(1);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    apns.behavior = async (token) => {
      if (token.startsWith('a')) {
        await pending;
        return 'invalid-token';
      }
      return 'sent';
    };
    try {
      expect((await confirm(pass)).statusCode).toBe(200);
      await vi.waitFor(() => expect(apns.calls).toContain('a'.repeat(64)));
      expect((await register(pass, device, 'b'.repeat(64))).statusCode).toBe(200);
    } finally {
      release();
    }
    await vi.waitFor(() => expect(apns.calls).toContain('b'.repeat(64)));
    expect(
      (await workspace.db.appleDevice.findUniqueOrThrow({ where: { deviceLibraryId: device } }))
        .pushToken,
    ).toBe('b'.repeat(64));
    await workspace.db.restaurant.update({
      where: { id: restaurantId },
      data: { cooldownSeconds: 0 },
    });
    apns.behavior = async () => 'invalid-token';
    await confirm(pass);
    await vi.waitFor(async () =>
      expect(
        await workspace.db.appleDevice.findUnique({ where: { deviceLibraryId: device } }),
      ).toBeNull(),
    );
  });

  it('keeps update watermarks commit-ordered across different passes', async () => {
    const first = await newPass();
    const second = await newPass();
    const device = randomUUID();
    await register(first, device);
    await register(second, device);
    const previous = (await list(device)).json().lastUpdated;
    let release!: () => void;
    let announce!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const allocated = new Promise<void>((resolve) => {
      announce = resolve;
    });
    const firstTx = workspace.db.$transaction(
      async (tx) => {
        const tag = await nextPassUpdateTag(tx);
        await tx.pass.update({ where: { id: first.id }, data: { updateTag: tag } });
        announce();
        await gate;
        return tag;
      },
      { timeout: 10000 },
    );
    await allocated;
    let secondAllocated = false;
    const secondTx = workspace.db.$transaction(
      async (tx) => {
        const tag = await nextPassUpdateTag(tx);
        secondAllocated = true;
        await tx.pass.update({ where: { id: second.id }, data: { updateTag: tag } });
        return tag;
      },
      { timeout: 10000 },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(secondAllocated).toBe(false);
      expect((await list(device, previous)).statusCode).toBe(204);
    } finally {
      release();
    }
    const [one, two] = await Promise.all([firstTx, secondTx]);
    expect(two).toBeGreaterThan(one);
    const delta = (await list(device, previous)).json();
    expect(delta.serialNumbers).toEqual([first.appleSerial, second.appleSerial]);
    expect(delta.lastUpdated).toBe(two.toString());
  });

  it('validates protocol input and records client log counts without sensitive contents', async () => {
    const pass = await newPass();
    const device = randomUUID();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: registrationUrl(pass, device),
          headers: auth(pass),
          payload: { pushToken: 'bad/token' },
        })
      ).statusCode,
    ).toBe(400);
    expect((await list(device, 'not-a-tag')).statusCode).toBe(400);
    expect((await list(device, '99999999999999999999')).statusCode).toBe(400);
    const marker = `Private phone +97455123456 auth ${pass.appleAuthToken} QR ${pass.token}`;
    expect(
      (await app.inject({ method: 'POST', url: '/v1/log', payload: { logs: [marker] } }))
        .statusCode,
    ).toBe(200);
    expect(logs).toContain('APPLE_CLIENT_LOG');
    for (const value of [pass.token, pass.appleAuthToken, device, '55123456', marker])
      expect(logs).not.toContain(value);
    expect(
      (await app.inject({ method: 'POST', url: '/v1/log', payload: { logs: [123] } })).statusCode,
    ).toBe(400);
  });

  it('preserves mock previews and clear unavailable responses without reading certificates', async () => {
    const pass = await newPass();
    for (const mock of [true, false]) {
      const other = await buildApp({
        db: workspace.db,
        config: {
          ...config(),
          WALLET_MOCK: mock,
          APPLE_PASS_TYPE_ID: testPassTypeId,
          APPLE_TEAM_ID: testTeamId,
          APPLE_SIGNER_CERT_PATH: join(workspace.cacheDir, 'missing-certificate.pem'),
          APPLE_SIGNER_KEY_PATH: join(workspace.cacheDir, 'missing-key.pem'),
          APPLE_WWDR_CERT_PATH: join(workspace.cacheDir, 'missing-wwdr.pem'),
        },
        logger,
      });
      try {
        const result = await other.inject(`/card/${pass.token}/apple.pkpass?lang=ar`);
        expect(result.statusCode).toBe(mock ? 200 : 403);
        expect(result.body).toContain(mock ? 'لا تُحفظ البطاقة' : 'التحقق');
        expect((await other.inject('/healthz')).statusCode).toBe(200);
        expect(
          (
            await other.inject({
              url: `/v1/passes/${testPassTypeId}/${pass.appleSerial}`,
              headers: auth(pass),
            })
          ).statusCode,
        ).toBe(503);
      } finally {
        await other.close();
      }
    }
  });
});
