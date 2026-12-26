import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { beginEnrollment, readPendingEnrollment } from '../../src/enrollment/service.js';
import { createEnrollmentVerification } from '../../src/enrollment/verification.js';
import { enrollmentStore } from '../../src/enrollment/store.js';
import { FakeVerificationProvider, syntheticCode } from '../helpers/verification.js';
import { FakeGoogleClient } from '../helpers/google.js';
import { GoogleRequestError } from '../../src/wallet/google.js';
import { googleProvisioning } from '../../src/wallet/googleProvisioning.js';
import { verificationStore } from '../../src/enrollment/verificationStore.js';
import {
  scanMembership,
  confirmLoyaltyVisit,
  voidLoyaltyVisit,
} from '../../src/cashier/service.js';
import { requestWalletDelivery } from '../../src/db/walletDelivery.js';
import { mongoContext } from '../../src/db/mongo.js';
import { readCardData } from '../../src/render/card.js';

// Every record lives in a disposable Atlas database. Google and SMS transports are simulated.
describe('protected Google enrollment and durable updates', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>,
    f: Awaited<ReturnType<typeof seedCashierAcceptance>>;
  let app: FastifyInstance, client: FakeGoogleClient, logs: string;
  let config: ReturnType<typeof loadConfig>;
  const slug = 'billing-demo-paid',
    origin = 'https://wallet.fidelity-demo.com';
  beforeAll(async () => {
    w = await isolatedDatabase();
    f = await seedCashierAcceptance(w.db);
  }, 180000);
  afterAll(async () => {
    await w?.cleanup();
  });
  beforeEach(async () => {
    logs = '';
    client = new FakeGoogleClient();
    // Each test starts with a fresh simulated Google account. Its durable
    // provisioning metadata must be isolated as well; keep recovery within a test.
    await googleProvisioning(w.db).deleteMany({});
    await verificationStore(w.db).limits.deleteMany({});
    await w.db.walletDelivery.updateMany({
      data: { status: 'SUCCEEDED', lockedUntil: null, leaseToken: null },
    });
    config = loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: w.url,
      BASE_URL: origin,
      WALLET_MOCK: 'false',
      GOOGLE_WALLET_ENABLED: 'true',
      STRIP_CACHE_DIR: w.cacheDir,
      LOG_LEVEL: 'silent',
      TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
      TWILIO_AUTH_TOKEN: randomUUID(),
      TWILIO_VERIFY_SERVICE_SID: `VA${'b'.repeat(32)}`,
      TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA',
      SESSION_SECRET: 'google-wallet-isolated-test-session-secret',
    });
    app = await buildApp({
      db: w.db,
      config,
      googleClient: client,
      walletRetry: { baseDelayMs: 20, pollIntervalMs: 20 },
      logger: pino(
        new Writable({
          write(chunk, _encoding, done) {
            logs += String(chunk);
            done();
          },
        }),
      ),
    });
  });
  afterEach(async () => {
    await app?.close();
    vi.unstubAllGlobals();
  });

  async function membership(targetSlug = slug, mock = false, existingPhone?: string) {
    const handle = randomBytes(32).toString('base64url'),
      phone =
        existingPhone ?? `+97455${String(Math.floor(Math.random() * 1000000)).padStart(6, '0')}`,
      sid = `VE${randomBytes(16).toString('hex')}`;
    await beginEnrollment(w.db, targetSlug, handle, {
      name: existingPhone ? 'Do not overwrite existing profile' : 'Private Google Member',
      phoneE164: phone,
      email: null,
    });
    // Exercise the production Twilio adapter's approved-response boundary without a network send.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        expect(String(url).startsWith('https://verify.twilio.com/')).toBe(true);
        return new Response(
          JSON.stringify(
            init.method === 'GET'
              ? {
                  sid: config.TWILIO_VERIFY_SERVICE_SID,
                  account_sid: config.TWILIO_ACCOUNT_SID,
                  code_length: 6,
                }
              : {
                  sid,
                  service_sid: config.TWILIO_VERIFY_SERVICE_SID,
                  account_sid: config.TWILIO_ACCOUNT_SID,
                  to: phone,
                  channel: 'sms',
                  status: String(url).endsWith('/VerificationCheck') ? 'approved' : 'pending',
                  date_created: new Date().toISOString(),
                },
          ),
        );
      }),
    );
    const verifier = createEnrollmentVerification(
      w.db,
      { ...config, NODE_ENV: mock ? 'test' : 'development' },
      mock ? new FakeVerificationProvider() : undefined,
    );
    await verifier.send(targetSlug, handle, '198.51.100.20', 'en', true);
    await verifier.check(targetSlug, handle, '198.51.100.20', syntheticCode());
    const pending = await readPendingEnrollment(w.db, targetSlug, handle);
    const completed = await app.inject({
      url: `/join/${targetSlug}/pending`,
      headers: { cookie: `fidelity_enrollment=${handle}` },
    });
    expect(completed.statusCode).toBe(303);
    const grant = completed.cookies.find((c) => c.name === 'fidelity_enrollment_handoff')!;
    const cookie = `fidelity_enrollment=${handle}; ${grant.name}=${grant.value}`;
    const page = await app.inject({
      url: `/join/${targetSlug}/wallet`,
      headers: { cookie, 'user-agent': 'Android' },
    });
    expect(page.statusCode).toBe(200);
    const csrf = page.body.match(/name="csrfToken" value="([^"]+)"/)?.[1];
    const pass = await w.db.pass.findFirstOrThrow({ where: { customerId: pending.customerId } });
    return {
      handle,
      cookie,
      csrf,
      pass,
      pending,
      phone,
      page,
      targetSlug,
      objectId: `${client.issuerId}.${pass.googleObjectId}`,
    };
  }
  type Member = Awaited<ReturnType<typeof membership>>;
  async function save(m: Member, target = m.targetSlug) {
    const request = () =>
      app.inject({
        method: 'POST',
        url: `/join/${target}/google`,
        headers: { cookie: m.cookie, accept: 'application/json' },
        payload: { csrfToken: m.csrf },
      });
    const response = await request();
    if (response.statusCode !== 503) return response;
    // Simulate the documented user retry after slow durable provisioning, never another OTP.
    try {
      await vi.waitFor(() => expect(client.objects.has(m.objectId)).toBe(true), { timeout: 30000 });
    } catch {
      const marker = await googleProvisioning(w.db).findOne({ _id: m.pass.id });
      const job = await w.db.walletDelivery.findUnique({
        where: { passId_provider: { passId: m.pass.id, provider: 'GOOGLE' } },
      });
      const failures = logs.split('\n').flatMap((line) => {
        try {
          const r = JSON.parse(line);
          return ['GOOGLE_SYNC_FAILED', 'GOOGLE_SAVE_FAILED'].includes(r.code)
            ? [{ code: r.code, category: r.category, httpStatus: r.httpStatus }]
            : [];
        } catch {
          return [];
        }
      });
      throw new Error(
        JSON.stringify({
          markerPresent: Boolean(marker),
          jobStatus: job?.status,
          attempts: job?.attempts,
          lastError: job?.lastErrorCode,
          providerMethods: client.calls.map((c) => c.method),
          failures,
        }),
      );
    }
    return request();
  }
  const waitPoints = (m: Member, points: number) =>
    vi.waitFor(
      () => expect(client.objects.get(m.objectId)?.loyaltyPoints?.balance?.int).toBe(points),
      { timeout: 30000, interval: 50 },
    );

  it('issues only after real-adapter approval, keeps one identity on concurrent retries, and exposes no personal artwork', async () => {
    const m = await membership();
    expect(m.page.body).toContain('/assets/add-to-google-wallet-en.svg');
    expect(m.page.body).toContain('Opening the link does not confirm');
    expect(m.page.headers['cache-control']).toContain('no-store');
    expect(m.page.headers['content-security-policy']).toContain("form-action 'self'");
    expect(m.page.headers['content-security-policy']).not.toContain('pay.google.com');
    const arabic = await app.inject({
      url: `/join/${slug}/wallet?lang=ar`,
      headers: { cookie: m.cookie, 'user-agent': 'Android' },
    });
    expect(arabic.body).toContain('dir="rtl"');
    expect(arabic.body).toContain('/assets/add-to-google-wallet-ar.svg');
    const before = await w.db.customer.count();
    client.classInsertRace = true;
    client.objectInsertRace = true;
    const responses = await Promise.all([save(m), save(m), save(m)]);
    for (const r of responses) {
      expect(r.statusCode).toBe(200);
      expect(r.json().saveUrl).toContain('/gp/v/save/');
      expect(r.headers['cache-control']).toContain('no-store');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
    }
    expect(client.objects.size).toBe(1);
    expect(
      client.calls.filter((c) => c.method === 'insertObject' && c.id === m.objectId),
    ).toHaveLength(1);
    expect(await w.db.customer.count()).toBe(before);
    const object = client.objects.get(m.objectId)!;
    expect(object.barcode?.value).toBe(m.pass.token);
    expect(object.textModulesData?.find((x) => x.id === 'discount')?.body).toBe('15%');
    expect(object.textModulesData?.find((x) => x.id === 'platform')?.body).toContain('Fidelity');
    expect((await save(m)).json().saveUrl).toBe(responses[0]!.json().saveUrl);
    const recovered = await membership(slug, false, m.phone);
    expect(recovered.pass.id).toBe(m.pass.id);
    expect(recovered.pass.googleObjectId).toBe(m.pass.googleObjectId);
    expect(recovered.pass.token).toBe(m.pass.token);
    expect((await save(recovered)).json().saveUrl).toBe(responses[0]!.json().saveUrl);
    expect(client.objects.get(m.objectId)?.accountName).toBe('Private Google Member');
    expect(await w.db.customer.count()).toBe(before);
    for (const uri of [
      object.heroImage?.sourceUri?.uri,
      [...client.classes.values()][0]!.programLogo?.sourceUri?.uri,
    ]) {
      expect(uri).toMatch(/^https:\/\/wallet.fidelity-demo.com\/assets\/google\/merchants\//);
      expect(uri).not.toContain(m.pass.token);
      const asset = await app.inject(new URL(uri!).pathname);
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).toBe('image/png');
      expect(asset.rawPayload.includes(Buffer.from('Private Google Member'))).toBe(false);
    }
    for (const lang of ['en', 'ar'])
      expect((await app.inject(`/assets/add-to-google-wallet-${lang}.svg`)).statusCode).toBe(200);
    expect((await app.inject(`/card/${m.pass.token}/google`)).statusCode).toBe(403);
    for (const privateValue of [m.phone, m.pass.token, 'Private Google Member', '/gp/v/save/'])
      expect(logs).not.toContain(privateValue);
  });

  it('rejects missing, pending, expired, mock-approved, bad-CSRF and cross-merchant handoffs', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/join/${slug}/google`,
          payload: { csrfToken: 'x' },
        })
      ).statusCode,
    ).toBe(403);
    const pending = randomBytes(32).toString('base64url');
    await beginEnrollment(w.db, slug, pending, {
      name: 'Pending',
      phoneE164: '+97455118822',
      email: null,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/join/${slug}/google`,
          headers: { cookie: `fidelity_enrollment=${pending}` },
          payload: { csrfToken: 'x' },
        })
      ).statusCode,
    ).toBe(403);
    const m = await membership();
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/join/${slug}/google`,
          headers: { cookie: m.cookie, accept: 'application/json' },
          payload: { csrfToken: 'wrong' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await save(m, 'billing-demo-legacy')).statusCode).toBe(403);
    await enrollmentStore(w.db).pending.updateOne(
      { _id: m.pending._id },
      { $set: { handoffExpiresAt: new Date(0) } },
    );
    expect((await save(m)).statusCode).toBe(403);
    const mocked = await membership(slug, true);
    expect(mocked.csrf).toBeUndefined();
    // Even a correctly bound CSRF cannot turn MOCK approval into real issuance.
    const { createHmac } = await import('node:crypto');
    mocked.csrf = createHmac('sha256', config.SESSION_SECRET!)
      .update(`enrollment:${slug}:${mocked.handle}`)
      .digest('base64url');
    expect((await save(mocked)).statusCode).toBe(403);
    expect(client.objects.size).toBe(0);
    expect(await googleProvisioning(w.db).findOne({ _id: mocked.pass.id })).toBeNull();
  });

  it('keeps shared-program merchants isolated and scanner confirmations update the existing object exactly once', async () => {
    const merchant = await w.db.restaurant.findUniqueOrThrow({ where: { id: f.merchantId } });
    const other = await w.db.restaurant.findUniqueOrThrow({
      where: { slug: 'billing-demo-legacy' },
    });
    await w.db.restaurant.update({
      where: { id: other.id },
      data: {
        activeTierProgramId: merchant.activeTierProgramId,
        activeTierProgramRevision: merchant.activeTierProgramRevision,
      },
    });
    await w.db.restaurant.update({ where: { id: f.merchantId }, data: { cooldownSeconds: 0 } });
    const a = await membership(),
      b = await membership('billing-demo-legacy');
    await Promise.all([save(a), save(b)]);
    expect(client.objects.get(a.objectId)?.classId).not.toBe(
      client.objects.get(b.objectId)?.classId,
    );
    const staff = await w.db.staffUser.findUniqueOrThrow({ where: { email: f.merchantEmail } }),
      actor = { id: staff.id, restaurantId: f.merchantId };
    const before = await w.db.pass.findUniqueOrThrow({ where: { id: a.pass.id } });
    const scan = await scanMembership(w.db, actor, {
      token: client.objects.get(a.objectId)!.barcode!.value,
    });
    expect(scan).toMatchObject({ discountPct: 15, qualifyingPurchases: 0 });
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: a.pass.id } })).qualifyingPurchaseCount,
    ).toBe(before.qualifyingPurchaseCount);
    const input = { scanSession: scan.scanSession!, idempotencyKey: randomUUID() };
    const result = await confirmLoyaltyVisit(w.db, actor, input);
    expect(result.kind).toBe('confirmed');
    await confirmLoyaltyVisit(w.db, actor, input);
    await waitPoints(a, 1);
    expect(client.objects.get(b.objectId)?.loyaltyPoints?.balance?.int).toBe(0);
    const card = await readCardData(w.db, a.pass.token);
    expect(card?.points).toBe(1);
    if (result.kind === 'confirmed')
      await voidLoyaltyVisit(w.db, actor, result.result.confirmationId, {
        idempotencyKey: randomUUID(),
        reason: 'Test reversal',
      });
    await waitPoints(a, 0);
    const foreignStaff = await w.db.staffUser.findUniqueOrThrow({
      where: { email: 'billing-legacy@example.test' },
    });
    await expect(
      scanMembership(
        w.db,
        { id: foreignStaff.id, restaurantId: other.id },
        { token: a.pass.token },
      ),
    ).rejects.toMatchObject({ code: 'CARD_NOT_FOUND' });
    await w.db.$transaction(async (tx) => {
      await tx.customer.update({
        where: { id: a.pass.customerId },
        data: { mobileVerifiedAt: null },
      });
      await requestWalletDelivery(tx, a.pass.id);
    });
    await vi.waitFor(() => expect(client.objects.get(a.objectId)?.state).toBe('INACTIVE'), {
      timeout: 15000,
    });
  }, 300000);

  it('retries provider failures and rereads current state after an in-flight revision changes', async () => {
    const m = await membership();
    let failures = 1;
    client.beforePatch = async () => {
      if (failures-- > 0) throw new GoogleRequestError(503);
    };
    expect((await save(m)).statusCode).toBe(200);
    expect(logs).toContain('PENDING');
    let release!: () => void,
      started = false;
    const barrier = new Promise<void>((r) => {
      release = r;
    });
    client.beforePatch = async () => {
      client.beforePatch = undefined;
      started = true;
      await barrier;
    };
    await w.db.$transaction(async (tx) => {
      await tx.pass.update({ where: { id: m.pass.id }, data: { qualifyingPurchaseCount: 1 } });
      await requestWalletDelivery(tx, m.pass.id);
    });
    try {
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 30000 });
      await w.db.$transaction(async (tx) => {
        await tx.pass.update({ where: { id: m.pass.id }, data: { qualifyingPurchaseCount: 2 } });
        await requestWalletDelivery(tx, m.pass.id);
      });
    } finally {
      release();
    }
    await waitPoints(m, 2);
    expect(
      client.objects.get(m.objectId)?.textModulesData?.find((x) => x.id === 'discount')?.body,
    ).toBe('20%');
  });

  it('leaves Google completely idle when disabled, and does not provision unsolicited memberships', async () => {
    await app.ready();
    await app.drainWalletDeliveries({ maxJobs: 100 });
    expect(client.objects.size).toBe(0);
    const disabled = await buildApp({
      db: w.db,
      config: {
        ...config,
        GOOGLE_WALLET_ENABLED: false,
        GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/missing/private.json',
      },
      googleClient: client,
    });
    try {
      expect((await disabled.inject('/healthz')).statusCode).toBe(200);
      expect(client.calls).toHaveLength(0);
    } finally {
      await disabled.close();
    }
    expect(mongoContext(w.db).database.databaseName).toMatch(/_test$/);
  });
});
