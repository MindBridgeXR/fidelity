import { beforeAll, afterAll, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { staffLogin } from '../helpers/staff-login.js';
import { enrollmentStore } from '../../src/enrollment/store.js';
import {
  beginEnrollment,
  readPendingEnrollment,
  finalizeVerifiedEnrollment,
  type EnrollmentOtpVerifier,
} from '../../src/enrollment/service.js';
import { programStore, previewAssignment, assignProgram } from '../../src/programs/service.js';
const jsQR = createRequire(import.meta.url)('jsqr') as typeof import('jsqr').default;
let w: Awaited<ReturnType<typeof isolatedDatabase>>,
  f: Awaited<ReturnType<typeof seedCashierAcceptance>>,
  app: Awaited<ReturnType<typeof buildApp>>,
  merchant: Awaited<ReturnType<typeof w.db.restaurant.findUniqueOrThrow>>,
  other: typeof merchant;
const origin = 'https://enroll.fidelity.example',
  slug = 'billing-demo-paid';
let remote = 1;
beforeAll(async () => {
  w = await isolatedDatabase();
  f = await seedCashierAcceptance(w.db);
  merchant = await w.db.restaurant.findUniqueOrThrow({ where: { id: f.merchantId } });
  other = await w.db.restaurant.findUniqueOrThrow({ where: { slug: 'billing-demo-legacy' } });
  const admin = await w.db.staffUser.findUniqueOrThrow({ where: { email: f.masterEmail } });
  const preview = await previewAssignment(w.db, admin.id, {
    programId: merchant.activeTierProgramId,
    merchantIds: [other.id],
  });
  await assignProgram(w.db, admin.id, {
    programId: merchant.activeTierProgramId,
    merchantIds: [other.id],
    previewToken: preview.previewToken,
  });
  app = await buildApp({
    db: w.db,
    config: loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: w.url,
      BASE_URL: origin,
      WALLET_MOCK: 'true',
      LOG_LEVEL: 'silent',
      STRIP_CACHE_DIR: w.cacheDir,
    }),
  });
}, 180000);
afterAll(async () => {
  await app?.close();
  await w?.cleanup();
});
async function form(target = slug, lang = 'en') {
  const response = await app.inject(`/join/${target}?lang=${lang}`);
  expect(response.statusCode).toBe(200);
  const c = response.cookies.find((c) => c.name === 'fidelity_enrollment')!;
  return {
    response,
    cookie: `${c.name}=${c.value}`,
    handle: c.value,
    csrfToken: response.body.match(/name="csrfToken" value="([^"]+)"/)![1]!,
  };
}
async function submit(
  session: Awaited<ReturnType<typeof form>>,
  overrides: Record<string, string> = {},
  target = slug,
) {
  return app.inject({
    method: 'POST',
    url: `/join/${target}`,
    remoteAddress: `127.0.1.${++remote}`,
    headers: { cookie: session.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({
      name: 'New Member',
      phone: '55887766',
      countryCode: '+974',
      csrfToken: session.csrfToken,
      ...overrides,
    }).toString(),
  });
}
const verified: EnrollmentOtpVerifier = {
  verifyAndConsume: async () => ({ verifiedAt: new Date() }),
}; // Injected into internal service only; never an HTTP success path.

it('serves merchant branding and published rules, using its default country and actual starting benefit', async () => {
  const s = await form();
  expect(s.response.body).toContain(merchant.name);
  expect(s.response.body).toContain('Join and get 15% off all drinks');
  expect(s.response.body).toContain('Silver');
  expect(s.response.body).toContain('Email (optional)');
  expect(s.response.body).toContain('name="email"');
  expect(s.response.body).toContain('value="+974"');
  expect(s.response.headers['set-cookie']).toContain('HttpOnly');
  await w.db.restaurant.update({ where: { id: merchant.id }, data: { defaultCountry: 'TN' } });
  try {
    const tunisia = await form();
    expect(tunisia.response.body).toContain('data-example="20123456" selected');
  } finally {
    await w.db.restaurant.update({ where: { id: merchant.id }, data: { defaultCountry: 'QA' } });
  }
});
it('gives both staff roles QR downloads for the stable configured URL, unaffected by Host headers', async () => {
  const merchantAuth = await staffLogin(app, f.merchantEmail, f.password),
    masterAuth = await staffLogin(app, f.masterEmail, f.password);
  const dashboard = await app.inject({ url: '/staff/stats', headers: merchantAuth });
  expect(dashboard.body).toContain(`${origin}/join/${slug}`);
  expect(dashboard.body).toContain('/staff/enrollment-qr.png');
  const profile = await app.inject({
    url: `/platform/merchants/${merchant.id}`,
    headers: masterAuth,
  });
  expect(profile.body).toContain(`${origin}/join/${slug}`);
  for (const [url, auth] of [
    ['/staff/enrollment-qr.png', merchantAuth],
    [`/platform/merchants/${merchant.id}/enrollment-qr.png`, masterAuth],
  ] as const) {
    const qr = await app.inject({ url, headers: { ...auth, host: 'attacker.invalid' } });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers['content-disposition']).toContain('attachment');
    const image = await sharp(qr.rawPayload)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = jsQR(new Uint8ClampedArray(image.data), image.info.width, image.info.height);
    expect(decoded?.data).toBe(`${origin}/join/${slug}`);
  }
  expect(
    (
      await app.inject({
        url: `/platform/merchants/${other.id}/enrollment-qr.png`,
        headers: merchantAuth,
      })
    ).statusCode,
  ).toBe(403);
});
it('requires name/mobile, validates optional email and preserves escaped values when correcting errors', async () => {
  const s = await form(),
    before = await enrollmentStore(w.db).pending.countDocuments({});
  for (const fields of [
    { name: '' },
    { phone: '' },
    { email: 'invalid' },
    { phone: '123' },
    { countryCode: '+44' },
  ] as Record<string, string>[])
    expect((await submit(s, fields)).statusCode).toBe(400);
  const bad = await submit(s, { name: '<Aisha>', phone: '55887766', email: 'bad@email' });
  expect(bad.statusCode).toBe(400);
  expect(bad.body).toContain('value="&lt;Aisha&gt;"');
  expect(bad.body).toContain('value="55887766"');
  expect(bad.body).toContain('value="bad@email"');
  expect(bad.body).toContain('aria-invalid="true"');
  expect(await enrollmentStore(w.db).pending.countDocuments({})).toBe(before);
  expect((await submit(s, { csrfToken: 'wrong' })).statusCode).toBe(403);
  expect((await submit(s, { verified: 'true' })).statusCode).toBe(400);
});
it('normalizes phones and safely repeats pending submissions without customers, passes, points or outbox writes', async () => {
  const s = await form(),
    customers = await w.db.customer.count(),
    passes = await w.db.pass.count(),
    jobs = await w.db.walletDelivery.count();
  const first = await submit(s, { phone: '55 887 766', email: ' MEMBER@EXAMPLE.COM ' });
  expect(first.statusCode).toBe(303);
  expect(first.headers.location).toBe(`/join/${slug}/pending?lang=en`);
  const pending = await readPendingEnrollment(w.db, slug, s.handle);
  expect(pending).toMatchObject({
    phoneE164: '+97455887766',
    email: 'member@example.com',
    status: 'PENDING',
  });
  expect(pending._id).not.toBe(s.handle);
  const repeats = await Promise.all(
    Array.from({ length: 3 }, () =>
      submit(s, { phone: '+97455887766', email: 'member@example.com' }),
    ),
  );
  repeats.forEach((r) => expect(r.statusCode).toBe(303));
  expect(await readPendingEnrollment(w.db, slug, s.handle)).toEqual(pending);
  expect(await w.db.customer.count()).toBe(customers);
  expect(await w.db.pass.count()).toBe(passes);
  expect(await w.db.walletDelivery.count()).toBe(jobs);
  const state = await app.inject({
    url: first.headers.location as string,
    headers: { cookie: s.cookie },
  });
  expect(state.statusCode).toBe(200);
  expect(state.body).toContain('Mobile verification is not available yet');
  expect(state.body).not.toContain('/card/');
  await expect(finalizeVerifiedEnrollment(w.db, slug, s.handle, true)).rejects.toMatchObject({
    code: 'OTP_UNAVAILABLE',
  });
  expect(
    (await app.inject({ method: 'POST', url: `/join/${slug}/verify`, payload: { verified: true } }))
      .statusCode,
  ).toBe(410);
});
it('keeps existing member details and card/wallet identifiers private and unchanged until verification', async () => {
  const pass = await w.db.pass.findUniqueOrThrow({ where: { token: f.unverifiedToken } }),
    customer = await w.db.customer.findUniqueOrThrow({ where: { id: pass.customerId } }),
    s = await form();
  const response = await submit(s, {
    name: 'Impostor',
    email: 'impostor@example.com',
    phone: customer.phoneE164,
  });
  expect(response.statusCode).toBe(303);
  for (const url of [`/join/${slug}/pending`, `/join/${slug}/wallet`]) {
    const page = await app.inject({ url, headers: { cookie: s.cookie } });
    expect(page.body).not.toContain(customer.name);
    expect(page.body).not.toContain(pass.token);
    expect(page.body).not.toContain(pass.appleAuthToken);
    expect(page.body).not.toContain('Qualifying purchases');
    expect(page.body).not.toContain('/card/');
  }
  for (const suffix of ['apple.pkpass', 'google'])
    expect((await app.inject(`/card/${pass.token}/${suffix}`)).statusCode).toBe(403);
  expect(await w.db.customer.findUniqueOrThrow({ where: { id: customer.id } })).toEqual(customer);
  expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(pass);
  const foreign = await app.inject({
    url: `/join/${other.slug}/pending`,
    headers: { cookie: s.cookie },
  });
  expect(foreign.statusCode).toBe(410);
  await finalizeVerifiedEnrollment(w.db, slug, s.handle, 'trusted-provider-receipt', verified);
  const after = await w.db.customer.findUniqueOrThrow({ where: { id: customer.id } });
  expect(after.name).toBe(customer.name);
  expect(after.email).toBe(customer.email);
  expect(after.mobileVerifiedAt).toBeInstanceOf(Date);
  expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
    token: pass.token,
    appleSerial: pass.appleSerial,
    appleAuthToken: pass.appleAuthToken,
    googleObjectId: pass.googleObjectId,
    qualifyingPurchaseCount: pass.qualifyingPurchaseCount,
  });
});
it('enforces current operational, billing and published-program eligibility on GET and POST', async () => {
  const unpaid = await app.inject('/join/billing-demo-unpaid');
  expect(unpaid.statusCode).toBe(403);
  expect(unpaid.body).toContain('Enrollment is unavailable');
  const s = await form();
  for (const data of [
    { status: 'DRAFT' },
    { activeTierProgramId: null, activeTierProgramRevision: null },
  ] as const) {
    await w.db.restaurant.update({ where: { id: merchant.id }, data });
    try {
      expect((await app.inject(`/join/${slug}`)).statusCode).toBe(403);
      expect((await submit(s)).statusCode).toBe(403);
    } finally {
      await w.db.restaurant.update({
        where: { id: merchant.id },
        data: {
          status: 'ACTIVE',
          activeTierProgramId: merchant.activeTierProgramId,
          activeTierProgramRevision: merchant.activeTierProgramRevision,
        },
      });
    }
  }
  const store = programStore(w.db);
  await store.programs.updateOne(
    { _id: merchant.activeTierProgramId! },
    { $set: { status: 'ARCHIVED' } },
  );
  try {
    expect((await app.inject(`/join/${slug}`)).statusCode).toBe(403);
  } finally {
    await store.programs.updateOne(
      { _id: merchant.activeTierProgramId! },
      { $set: { status: 'PUBLISHED' } },
    );
  }
});
it('expires pending sessions, binds future OTP evidence to the current generation, and rechecks eligibility before activation', async () => {
  const handle = randomBytes(32).toString('base64url');
  await beginEnrollment(w.db, slug, handle, {
    name: 'Future member',
    email: null,
    phoneE164: '+97455776655',
  });
  const pending = await readPendingEnrollment(w.db, slug, handle);
  let binding: unknown;
  await expect(
    finalizeVerifiedEnrollment(w.db, slug, handle, 'bad', {
      verifyAndConsume: async (_tx, b) => {
        binding = b;
        return null;
      },
    }),
  ).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
  expect(binding).toEqual({
    pendingId: pending._id,
    generation: pending.generation,
    merchantId: merchant.id,
    phoneE164: pending.phoneE164,
  });
  await w.db.restaurant.update({ where: { id: merchant.id }, data: { status: 'DRAFT' } });
  try {
    await expect(
      finalizeVerifiedEnrollment(w.db, slug, handle, 'proof', verified),
    ).rejects.toMatchObject({ code: 'ENROLLMENT_UNAVAILABLE' });
  } finally {
    await w.db.restaurant.update({ where: { id: merchant.id }, data: { status: 'ACTIVE' } });
  }
  await enrollmentStore(w.db).pending.updateOne(
    { _id: pending._id },
    { $set: { expiresAt: new Date(Date.now() - 1) } },
  );
  await expect(
    finalizeVerifiedEnrollment(w.db, slug, handle, 'proof', verified),
  ).rejects.toMatchObject({ code: 'ENROLLMENT_EXPIRED' });
});
it('prepares atomic idempotent OTP completion with optional email and merchant-specific membership even under shared rules', async () => {
  const phoneE164 = '+97455664433',
    a = randomBytes(32).toString('base64url'),
    b = randomBytes(32).toString('base64url'),
    c = randomBytes(32).toString('base64url');
  await beginEnrollment(w.db, slug, a, {
    name: 'Original',
    email: 'member@example.com',
    phoneE164,
  });
  await beginEnrollment(w.db, slug, b, {
    name: 'Different submitted name',
    email: null,
    phoneE164,
  });
  await beginEnrollment(w.db, other.slug, c, { name: 'Other merchant', email: null, phoneE164 });
  await Promise.all([
    finalizeVerifiedEnrollment(w.db, slug, a, 'proof', verified),
    finalizeVerifiedEnrollment(w.db, slug, b, 'proof', verified),
  ]);
  await finalizeVerifiedEnrollment(w.db, slug, a, 'retry', verified);
  await finalizeVerifiedEnrollment(w.db, other.slug, c, 'proof', verified);
  expect(await w.db.customer.count({ where: { restaurantId: merchant.id, phoneE164 } })).toBe(1);
  const first = await w.db.customer.findUniqueOrThrow({
      where: { restaurantId_phoneE164: { restaurantId: merchant.id, phoneE164 } },
      include: { pass: true },
    }),
    second = await w.db.customer.findUniqueOrThrow({
      where: { restaurantId_phoneE164: { restaurantId: other.id, phoneE164 } },
      include: { pass: true },
    });
  expect(first.id).not.toBe(second.id);
  expect(first.pass!.token).not.toBe(second.pass!.token);
  expect(first.pass!.qualifyingPurchaseCount).toBe(0);
  expect(second.pass!.qualifyingPurchaseCount).toBe(0);
  expect(first.mobileVerifiedAt).toBeInstanceOf(Date);
  expect(second.email).toBeNull();
  const noHandoff = await app.inject({
    url: `/join/${slug}/wallet`,
    headers: { cookie: `fidelity_enrollment=${a}` },
  });
  expect(noHandoff.statusCode).toBe(303);
  expect(noHandoff.headers.location).toBe(`/join/${slug}/wallet?lang=en`);
  const grant = await app.inject({
    url: `/join/${slug}/pending`,
    headers: { cookie: `fidelity_enrollment=${a}` },
  });
  const handoffCookie = grant.cookies.find((c) => c.name === 'fidelity_enrollment_handoff')!;
  const mockHandoff = await app.inject({
    url: `/join/${slug}/wallet`,
    headers: { cookie: `fidelity_enrollment=${a}; ${handoffCookie.name}=${handoffCookie.value}` },
  });
  expect(mockHandoff.statusCode).toBe(200);
  expect(mockHandoff.body).toContain('Apple Wallet issuance is currently unavailable');
  expect(mockHandoff.body).toContain(`/card/${first.pass!.token}`);
});
