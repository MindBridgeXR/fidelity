import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { FakeApnsClient, testCertificates, testPassTypeId } from '../helpers/apple.js';
import { beginEnrollment, readPendingEnrollment } from '../../src/enrollment/service.js';
import { createEnrollmentVerification } from '../../src/enrollment/verification.js';
import { enrollmentStore } from '../../src/enrollment/store.js';
import { FakeVerificationProvider, syntheticCode } from '../helpers/verification.js';
import type { Config } from '../../src/config.js';

let w: Awaited<ReturnType<typeof isolatedDatabase>>;
let certificates: ReturnType<typeof testCertificates>;
const slug = 'billing-demo-paid',
  origin = 'https://wallet.fidelity-demo.com';
beforeAll(async () => {
  w = await isolatedDatabase();
  await seedCashierAcceptance(w.db);
  certificates = testCertificates();
}, 180000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await w?.cleanup();
});
const configuration = (extra: Record<string, string> = {}) =>
  loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: w.url,
    BASE_URL: origin,
    WALLET_MOCK: 'false',
    STRIP_CACHE_DIR: w.cacheDir,
    LOG_LEVEL: 'silent',
    TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA',
    ...extra,
  });
async function application(config: Config, verificationProvider?: FakeVerificationProvider) {
  return buildApp({
    db: w.db,
    config,
    verificationProvider,
    apple: {
      signer: createAppleSigner(certificates.credentials, config.BASE_URL, w.cacheDir),
      apns: new FakeApnsClient(),
    },
  });
}
async function challenge() {
  const handle = randomBytes(32).toString('base64url');
  const phone = `+97455${String(Math.floor(Math.random() * 1000000)).padStart(6, '0')}`;
  await beginEnrollment(w.db, slug, handle, {
    name: 'Private Wallet Test',
    phoneE164: phone,
    email: null,
  });
  return { handle, phone };
}
async function handoff(app: Awaited<ReturnType<typeof application>>, handle: string) {
  const base = `fidelity_enrollment=${handle}`;
  const response = await app.inject({ url: `/join/${slug}/pending`, headers: { cookie: base } });
  expect(response.statusCode).toBe(303);
  const grant = response.cookies.find((c) => c.name === 'fidelity_enrollment_handoff')!;
  return `${base}; ${grant.name}=${grant.value}`;
}

it('uses the real adapter approved-response boundary, protected download, stable signed identity and Apple protocol callbacks', async () => {
  const { handle, phone } = await challenge();
  const account = `AC${'a'.repeat(32)}`,
    service = `VA${'b'.repeat(32)}`,
    sid = `VE${randomBytes(16).toString('hex')}`;
  let checks = 0;
  // HTTP is fully simulated, never a paid SMS. Production adapter and receipt path are exercised.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url.startsWith('https://verify.twilio.com/')).toBe(true);
      const check = url.endsWith('/VerificationCheck');
      if (check) checks++;
      return new Response(
        JSON.stringify(
          init.method === 'GET'
            ? { sid: service, account_sid: account, code_length: 6 }
            : {
                sid,
                service_sid: service,
                account_sid: account,
                to: phone,
                channel: 'sms',
                status: check ? 'approved' : 'pending',
                date_created: new Date().toISOString(),
              },
        ),
      );
    }),
  );
  const config = configuration({
    NODE_ENV: 'development',
    TWILIO_ACCOUNT_SID: account,
    TWILIO_AUTH_TOKEN: randomUUID(),
    TWILIO_VERIFY_SERVICE_SID: service,
  });
  const verification = createEnrollmentVerification(w.db, config);
  const app = await application(config);
  try {
    await verification.send(slug, handle, '198.51.100.20', 'en', true);
    expect((await app.inject(`/join/${slug}/apple.pkpass`)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          url: `/join/${slug}/apple.pkpass`,
          headers: { cookie: `fidelity_enrollment=${handle}` },
        })
      ).statusCode,
    ).toBe(403);
    await verification.check(slug, handle, '198.51.100.20', syntheticCode());
    const cookie = await handoff(app, handle);
    const member = await readPendingEnrollment(w.db, slug, handle);
    const pass = await w.db.pass.findFirstOrThrow({ where: { customerId: member.customerId } });
    for (const agent of ['iPhone', 'Desktop', 'Android']) {
      const page = await app.inject({
        url: `/join/${slug}/wallet`,
        headers: { cookie, 'user-agent': agent },
      });
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('Private Wallet Test');
      expect(page.body).toContain('15% off all drinks');
      expect(page.body).toContain('0 of 2 purchases to Silver');
      if (agent === 'Android') {
        expect(page.body).toContain('Google Wallet is not available yet');
        expect(page.body).not.toContain('apple-wallet-badge');
      } else expect(page.body).toContain(`/join/${slug}/apple.pkpass`);
    }
    const download = () => app.inject({ url: `/join/${slug}/apple.pkpass`, headers: { cookie } });
    const membershipCount = await w.db.customer.count();
    const first = await download(),
      again = await download();
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('application/vnd.apple.pkpass');
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.headers['content-disposition']).toContain('.pkpass');
    const files = unzipSync(first.rawPayload),
      second = unzipSync(again.rawPayload);
    const payload = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(payload).toMatchObject({
      serialNumber: pass.appleSerial,
      authenticationToken: pass.appleAuthToken,
      webServiceURL: origin,
      passTypeIdentifier: testPassTypeId,
    });
    expect(payload.barcodes[0].message).toBe(pass.token);
    expect(JSON.stringify(payload)).not.toContain(phone);
    expect(second['pass.json']).toEqual(files['pass.json']);
    const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString());
    for (const [key, hash] of Object.entries(manifest))
      expect(createHash('sha1').update(files[key]!).digest('hex')).toBe(hash);
    expect(files.signature!.length).toBeGreaterThan(100);
    expect((await app.inject(`/card/${pass.token}/apple.pkpass`)).statusCode).toBe(403);
    const callback = `/v1/passes/${testPassTypeId}/${pass.appleSerial}`;
    expect((await app.inject(callback)).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url: callback,
          headers: { authorization: `ApplePass ${pass.appleAuthToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: `/join/billing-demo-trial/apple.pkpass`, headers: { cookie } }))
        .statusCode,
    ).not.toBe(200);
    expect(await w.db.appleRegistration.count({ where: { passId: pass.id } })).toBe(0);
    const registration = `/v1/devices/private-test-device/registrations/${testPassTypeId}/${pass.appleSerial}`;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: registration,
          payload: { pushToken: 'ab'.repeat(32) },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: registration,
          headers: { authorization: `ApplePass ${pass.appleAuthToken}` },
          payload: { pushToken: 'ab'.repeat(32) },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: registration,
          headers: { authorization: `ApplePass ${pass.appleAuthToken}` },
        })
      ).statusCode,
    ).toBe(200);
    const arabic = await app.inject({
      url: `/join/${slug}/wallet?lang=ar`,
      headers: { cookie, 'user-agent': 'iPhone' },
    });
    expect(arabic.body).toContain('dir="rtl"');
    expect(arabic.body).toContain('اضغط «إضافة»');
    config.BASE_URL = 'https://wallet.example.test';
    expect((await download()).statusCode).toBe(503);
    config.BASE_URL = origin;
    await enrollmentStore(w.db).pending.updateOne(
      { _id: member._id },
      { $set: { handoffExpiresAt: new Date(0) } },
    );
    expect((await download()).statusCode).toBe(403);
    expect(checks).toBe(1);
    expect(await w.db.customer.count()).toBe(membershipCount);
  } finally {
    await app.close();
    vi.unstubAllGlobals();
  }
}, 180000);

it('never authorizes real issuance from mock approval, even when its provider key resembles Twilio', async () => {
  const { handle } = await challenge(),
    provider = new FakeVerificationProvider();
  Object.defineProperty(provider, 'key', {
    value: `twilio:AC${'a'.repeat(32)}:VA${'b'.repeat(32)}`,
  });
  const config = configuration(),
    verification = createEnrollmentVerification(w.db, config, provider);
  const app = await application(config, provider);
  try {
    await verification.send(slug, handle, '198.51.100.21', 'en');
    await verification.check(slug, handle, '198.51.100.21', syntheticCode());
    const cookie = await handoff(app, handle);
    const page = await app.inject({ url: `/join/${slug}/wallet`, headers: { cookie } });
    expect(page.body).not.toContain('apple-wallet-badge');
    expect(
      (await app.inject({ url: `/join/${slug}/apple.pkpass`, headers: { cookie } })).statusCode,
    ).toBe(403);
  } finally {
    await app.close();
  }
}, 180000);
