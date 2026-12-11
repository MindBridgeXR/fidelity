import { beforeAll, afterAll, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { loadConfig } from '../../src/config.js';
import { beginEnrollment, readPendingEnrollment } from '../../src/enrollment/service.js';
import {
  createEnrollmentVerification,
  verificationHash,
} from '../../src/enrollment/verification.js';
import { verificationStore } from '../../src/enrollment/verificationStore.js';
import { enrollmentStore } from '../../src/enrollment/store.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { FakeVerificationProvider, syntheticCode } from '../helpers/verification.js';
import { buildApp } from '../../src/app.js';
import type { VerificationDiagnostic } from '../../src/enrollment/diagnostics.js';
let w: Awaited<ReturnType<typeof isolatedDatabase>>,
  f: Awaited<ReturnType<typeof seedCashierAcceptance>>;
const slug = 'billing-demo-paid';
let sequence = 1000;
beforeAll(async () => {
  w = await isolatedDatabase();
  f = await seedCashierAcceptance(w.db);
}, 180000);
afterAll(async () => {
  await w?.cleanup();
});
function config(extra: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: w.url,
    LOG_LEVEL: 'silent',
    WALLET_MOCK: 'true',
    STRIP_CACHE_DIR: w.cacheDir,
    TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA,TN,DZ',
    ...extra,
  });
}
it('diagnoses Tunisia local restrictions and reused failures without a second provider invocation', async () => {
  const p = await pending('+21620123456'),
    provider = new FakeVerificationProvider(),
    events: VerificationDiagnostic[] = [];
  const denied = createEnrollmentVerification(
    w.db,
    config({ TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA' }),
    provider,
    (e) => events.push(e),
  );
  await expect(denied.send(slug, p.handle, p.ip, 'en', true)).rejects.toMatchObject({
    problem: 'COUNTRY',
  });
  expect(provider.sends).toBe(0);
  expect(events.at(-1)).toMatchObject({
    stage: 'local_rejected',
    category: 'COUNTRY',
    country: 'TN',
    destination: '+216 •••• 56',
  });
  provider.sendError = 'ACCOUNT_RESTRICTION';
  const allowed = createEnrollmentVerification(
    w.db,
    config({ TWILIO_VERIFY_ALLOWED_COUNTRIES: 'TN' }),
    provider,
    (e) => events.push(e),
  );
  await expect(allowed.send(slug, p.handle, p.ip, 'en', true)).rejects.toMatchObject({
    problem: 'ACCOUNT_RESTRICTION',
    diagnostic: { correlationId: expect.any(String) },
  });
  expect(provider.sends).toBe(1);
  await allowed.send(slug, p.handle, p.ip, 'en', true);
  expect(provider.sends).toBe(1);
  expect(events.at(-1)).toMatchObject({
    stage: 'local_skipped',
    category: 'EXISTING_CHALLENGE',
    country: 'TN',
  });
  expect((await allowed.state(slug, p.handle)).problem).toBe('ACCOUNT_RESTRICTION');
  expect(events.some((e) => e.stage === 'provider_request_started')).toBe(false);
  expect(events.some((e) => e.stage === 'mock_provider_invoked')).toBe(true);
  expect(JSON.stringify(events).includes(p.phone)).toBe(false);
});
async function pending(phone = `+97455${String(++sequence).padStart(6, '0')}`, target = slug) {
  const handle = randomBytes(32).toString('base64url');
  await beginEnrollment(w.db, target, handle, {
    name: 'SMS Test Member',
    email: 'test@example.com',
    phoneE164: phone,
  });
  return { handle, phone, target, ip: `198.51.100.${sequence}` };
}
async function allowResend(handle: string) {
  const p = await readPendingEnrollment(w.db, slug, handle),
    s = verificationStore(w.db);
  await s.challenges.updateOne(
    { pendingId: p._id, generation: p.generation },
    { $set: { resendAt: new Date(Date.now() - 1) } },
  );
  await s.limits.updateOne(
    { _id: `phone:${verificationHash(p.phoneE164)}` },
    { $set: { send: [new Date(Date.now() - 61000)] } },
  );
}
it('activates only after approved, persists evidence, starts at zero progress, and makes duplicates idempotent', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider),
    before = await w.db.customer.count();
  await v.send(slug, p.handle, p.ip, 'ar', true);
  expect(provider.lastLocale).toBe('ar');
  expect(await w.db.customer.count()).toBe(before);
  await v.check(slug, p.handle, p.ip, syntheticCode());
  await v.check(slug, p.handle, p.ip, syntheticCode());
  expect(provider.checks).toBe(1);
  expect(await w.db.customer.count()).toBe(before + 1);
  const member = await w.db.customer.findUniqueOrThrow({
    where: { restaurantId_phoneE164: { restaurantId: f.merchantId, phoneE164: p.phone } },
    include: { pass: true },
  });
  expect(member.mobileVerifiedAt).toBeInstanceOf(Date);
  expect(member.pass!.qualifyingPurchaseCount).toBe(0);
  const state = await readPendingEnrollment(w.db, slug, p.handle);
  expect(state.status).toBe('COMPLETED');
  expect(await verificationStore(w.db).approvals.findOne({ pendingId: state._id })).toMatchObject({
    generation: state.generation,
    merchantId: f.merchantId,
    consumedAt: expect.any(Date),
  });
});
it('caps incorrect checks at five and never creates membership for failed or expired codes', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  provider.outcome = 'incorrect';
  await v.send(slug, p.handle, p.ip, 'en');
  for (let i = 0; i < 5; i++)
    await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({
      problem: 'INCORRECT',
    });
  await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({
    problem: 'ATTEMPTS',
  });
  expect(provider.checks).toBe(5);
  await allowResend(p.handle);
  provider.sameSid = true;
  const sameChallenge = await pending(p.phone, 'billing-demo-legacy');
  await v.send(sameChallenge.target, sameChallenge.handle, sameChallenge.ip, 'en');
  await expect(
    v.check(sameChallenge.target, sameChallenge.handle, sameChallenge.ip, syntheticCode()),
  ).rejects.toMatchObject({ problem: 'ATTEMPTS' });
  expect(provider.checks).toBe(5);
  expect(
    await w.db.customer.count({ where: { restaurantId: f.merchantId, phoneE164: p.phone } }),
  ).toBe(0);
  const expired = await pending(),
    e = createEnrollmentVerification(w.db, config(), new FakeVerificationProvider());
  await e.send(slug, expired.handle, expired.ip, 'en');
  const ep = await readPendingEnrollment(w.db, slug, expired.handle);
  await verificationStore(w.db).challenges.updateOne(
    { pendingId: ep._id },
    { $set: { providerExpiresAt: new Date(Date.now() - 1) } },
  );
  await expect(e.check(slug, expired.handle, expired.ip, syntheticCode())).rejects.toMatchObject({
    problem: 'EXPIRED',
  });
  await enrollmentStore(w.db).pending.updateOne(
    { _id: ep._id },
    { $set: { expiresAt: new Date(Date.now() - 1) } },
  );
  await expect(e.check(slug, expired.handle, expired.ip, syntheticCode())).rejects.toMatchObject({
    code: 'ENROLLMENT_EXPIRED',
  });
});
it('serializes concurrent sends/checks without duplicate provider calls or memberships', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  const sends = await Promise.allSettled(
    Array.from({ length: 4 }, () => v.send(slug, p.handle, p.ip, 'en', true)),
  );
  expect(sends.some((r) => r.status === 'fulfilled')).toBe(true);
  expect(provider.sends).toBe(1);
  const checks = await Promise.allSettled(
    Array.from({ length: 4 }, () => v.check(slug, p.handle, p.ip, syntheticCode())),
  );
  expect(checks.some((r) => r.status === 'fulfilled')).toBe(true);
  expect(provider.checks).toBe(1);
  expect(
    await w.db.customer.count({ where: { restaurantId: f.merchantId, phoneE164: p.phone } }),
  ).toBe(1);
});
it('enforces resend cooldown and three sends including ambiguous attempts, without automatic retries', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  provider.sendError = 'UNKNOWN';
  await expect(v.send(slug, p.handle, p.ip, 'en', true)).rejects.toMatchObject({
    problem: 'UNKNOWN',
  });
  await v.send(slug, p.handle, p.ip, 'en', true);
  expect(provider.sends).toBe(1);
  await expect(v.send(slug, p.handle, p.ip, 'en')).rejects.toMatchObject({ problem: 'THROTTLED' });
  for (let i = 0; i < 2; i++) {
    await allowResend(p.handle);
    await expect(v.send(slug, p.handle, p.ip, 'en')).rejects.toMatchObject({ problem: 'UNKNOWN' });
  }
  await allowResend(p.handle);
  await expect(v.send(slug, p.handle, p.ip, 'en')).rejects.toMatchObject({ problem: 'SEND_LIMIT' });
  expect(provider.sends).toBe(3);
});
it('persists phone and IP limits across sessions, merchants and service restarts', async () => {
  const provider = new FakeVerificationProvider(),
    cfg = config({ VERIFY_PHONE_SEND_LIMIT: '1', VERIFY_IP_SEND_LIMIT: '1' }),
    p = await pending(),
    v = createEnrollmentVerification(w.db, cfg, provider);
  await v.send(slug, p.handle, p.ip, 'en');
  const restart = createEnrollmentVerification(w.db, cfg, provider),
    same = await pending(p.phone, 'billing-demo-legacy');
  await expect(restart.send(same.target, same.handle, '203.0.113.200', 'en')).rejects.toMatchObject(
    { problem: 'THROTTLED' },
  );
  const different = await pending();
  await expect(restart.send(slug, different.handle, p.ip, 'en')).rejects.toMatchObject({
    problem: 'THROTTLED',
  });
  expect(provider.sends).toBe(1);
});
it('invalidates old challenges on change number and keeps send budget and pending expiry', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  await v.send(slug, p.handle, p.ip, 'en');
  const original = await readPendingEnrollment(w.db, slug, p.handle);
  await v.changeNumber(slug, p.handle);
  await beginEnrollment(w.db, slug, p.handle, {
    name: 'Changed',
    email: null,
    phoneE164: `+97455${String(++sequence).padStart(6, '0')}`,
  });
  const current = await readPendingEnrollment(w.db, slug, p.handle);
  expect(current.generation).not.toBe(original.generation);
  expect(current.expiresAt).toEqual(original.expiresAt);
  expect(current.sendAttempts).toBe(1);
  await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({
    problem: 'EXPIRED',
  });
  expect(provider.checks).toBe(0);
});
it('reuses durable approval after finalization rollback instead of rechecking a consumed OTP', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  await v.send(slug, p.handle, p.ip, 'en');
  failNextMongoOperationForTests('walletDelivery.create');
  await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toThrow();
  expect((await v.state(slug, p.handle)).canResume).toBe(true);
  expect(
    await w.db.customer.count({ where: { restaurantId: f.merchantId, phoneE164: p.phone } }),
  ).toBe(0);
  await v.check(slug, p.handle, p.ip, '');
  expect(provider.checks).toBe(1);
  expect(
    await w.db.customer.count({ where: { restaurantId: f.merchantId, phoneE164: p.phone } }),
  ).toBe(1);
});
it('persists approval while eligibility changes, then completes safely without another provider check', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  await v.send(slug, p.handle, p.ip, 'en');
  provider.delayCheck = async () => {
    await w.db.restaurant.update({ where: { id: f.merchantId }, data: { status: 'DRAFT' } });
  };
  try {
    await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({
      code: 'ENROLLMENT_UNAVAILABLE',
    });
  } finally {
    await w.db.restaurant.update({ where: { id: f.merchantId }, data: { status: 'ACTIVE' } });
  }
  expect((await v.state(slug, p.handle)).canResume).toBe(true);
  const approved = await readPendingEnrollment(w.db, slug, p.handle);
  await beginEnrollment(w.db, slug, p.handle, {
    name: 'Edited retry',
    email: null,
    phoneE164: p.phone,
  });
  expect((await readPendingEnrollment(w.db, slug, p.handle)).generation).toBe(approved.generation);
  expect(approved.expiresAt.getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
  // Simulate returning well after the old fifteen-minute window, without consuming another OTP.
  await verificationStore(w.db).approvals.updateOne(
    { pendingId: approved._id, generation: approved.generation },
    { $set: { verifiedAt: new Date(Date.now() - 60 * 60 * 1000) } },
  );
  const restarted = createEnrollmentVerification(w.db, config(), provider);
  await restarted.check(slug, p.handle, p.ip, '');
  expect((await readPendingEnrollment(w.db, slug, p.handle)).status).toBe('COMPLETED');
  expect(provider.checks).toBe(1);
});
it('does not carry verified recovery lifetime into a changed, unverified phone challenge', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider();
  const v = createEnrollmentVerification(w.db, config(), provider);
  const record = await readPendingEnrollment(w.db, slug, p.handle);
  await enrollmentStore(w.db).pending.updateOne(
    { _id: record._id },
    { $set: { expiresAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000) } },
  );
  await v.changeNumber(slug, p.handle);
  const changed = await readPendingEnrollment(w.db, slug, p.handle);
  expect(changed.generation).not.toBe(record.generation);
  expect(changed.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
  expect(changed.status).toBe('PENDING');
  expect(provider.sends).toBe(0);
});
it('never reuses one provider approval for another pending enrollment or merchant', async () => {
  const p = await pending(),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  provider.sameSid = true;
  await v.send(slug, p.handle, p.ip, 'en');
  await v.check(slug, p.handle, p.ip, syntheticCode());
  await allowResend(p.handle);
  const other = await pending(p.phone, 'billing-demo-legacy');
  await v.send(other.target, other.handle, other.ip, 'en');
  await expect(
    v.check(other.target, other.handle, other.ip, syntheticCode()),
  ).rejects.toMatchObject({ problem: 'EXPIRED' });
  expect(provider.checks).toBe(1);
});
it('preserves existing profiles, progress and wallet identities and isolates merchant recovery', async () => {
  const pass = await w.db.pass.update({
      where: { token: f.unverifiedToken },
      data: { qualifyingPurchaseCount: 3 },
    }),
    member = await w.db.customer.findUniqueOrThrow({ where: { id: pass.customerId } }),
    p = await pending(member.phoneE164),
    provider = new FakeVerificationProvider(),
    v = createEnrollmentVerification(w.db, config(), provider);
  await v.send(slug, p.handle, p.ip, 'en');
  await v.check(slug, p.handle, p.ip, syntheticCode());
  expect(await w.db.customer.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
    name: member.name,
    email: member.email,
    mobileVerifiedAt: expect.any(Date),
  });
  expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
    token: pass.token,
    appleSerial: pass.appleSerial,
    appleAuthToken: pass.appleAuthToken,
    googleObjectId: pass.googleObjectId,
    qualifyingPurchaseCount: pass.qualifyingPurchaseCount,
  });
  const other = await pending(member.phoneE164, 'billing-demo-legacy');
  await expect(
    v.check(other.target, other.handle, other.ip, syntheticCode()),
  ).rejects.toMatchObject({ problem: 'EXPIRED' });
  const wrong = await pending();
  await expect(
    v.check('billing-demo-legacy', wrong.handle, wrong.ip, syntheticCode()),
  ).rejects.toMatchObject({ code: 'ENROLLMENT_EXPIRED' });
});
it('handles provider expiration, trial/country blocks, outages and uncertain checks without approval', async () => {
  for (const problem of ['EXPIRED', 'TRIAL', 'COUNTRY', 'UNAVAILABLE', 'UNKNOWN'] as const) {
    const p = await pending(),
      provider = new FakeVerificationProvider(),
      v = createEnrollmentVerification(w.db, config(), provider);
    await v.send(slug, p.handle, p.ip, 'en');
    provider.checkError = problem;
    await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({ problem });
    expect(
      await w.db.customer.count({ where: { restaurantId: f.merchantId, phoneE164: p.phone } }),
    ).toBe(0);
    if (problem === 'UNKNOWN')
      await expect(v.check(slug, p.handle, p.ip, syntheticCode())).rejects.toMatchObject({
        problem: 'UNKNOWN',
      });
  }
  const p = await pending(),
    noCountries = createEnrollmentVerification(
      w.db,
      config({ TWILIO_VERIFY_ALLOWED_COUNTRIES: '' }),
      new FakeVerificationProvider(),
    );
  await expect(noCountries.send(slug, p.handle, p.ip, 'en')).rejects.toMatchObject({
    problem: 'COUNTRY',
  });
});
it('uses CSRF/session-bound routes, ignores replacement identities and protects the post-verification handoff', async () => {
  const provider = new FakeVerificationProvider(),
    app = await buildApp({ db: w.db, config: config(), verificationProvider: provider });
  try {
    const form = await app.inject(`/join/${slug}`),
      cookie = form.cookies.find((c) => c.name === 'fidelity_enrollment')!,
      csrf = form.body.match(/name="csrfToken" value="([^"]+)"/)![1]!,
      headers = {
        cookie: `${cookie.name}=${cookie.value}`,
        'content-type': 'application/x-www-form-urlencoded',
      };
    const phone = `55${String(++sequence).padStart(6, '0')}`;
    const submit = await app.inject({
      method: 'POST',
      url: `/join/${slug}`,
      headers,
      payload: new URLSearchParams({
        name: 'Route Member',
        phone,
        countryCode: '+974',
        csrfToken: csrf,
      }).toString(),
    });
    expect(submit.statusCode).toBe(303);
    expect(provider.sends).toBe(1);
    const page = await app.inject({ url: `/join/${slug}/pending`, headers });
    expect(page.body).toContain('autocomplete="one-time-code"');
    expect(page.body).not.toContain(`+974${phone}`);
    const injectedNotice = await app.inject({ url: `/join/${slug}/pending?notice=TRIAL`, headers });
    expect(injectedNotice.body).not.toContain('provider restricted');
    expect(injectedNotice.body).not.toContain('trial account');
    const unsignedNotice = await app.inject({
      url: `/join/${slug}/pending`,
      headers: {
        cookie: `${headers.cookie}; fidelity_verification_notice=${encodeURIComponent(JSON.stringify({ problem: 'TRIAL' }))}`,
      },
    });
    expect(unsignedNotice.body).not.toContain('provider restricted');
    provider.outcome = 'incorrect';
    const incorrect = await app.inject({
      method: 'POST',
      url: `/join/${slug}/verify`,
      headers,
      payload: new URLSearchParams({ csrfToken: csrf, code: syntheticCode() }).toString(),
    });
    expect(incorrect.headers.location).toBe(`/join/${slug}/pending?lang=en`);
    const errorNotice = incorrect.cookies.find(
      (c) => c.name === 'fidelity_verification_notice' && c.value,
    )!;
    expect(errorNotice.httpOnly).toBe(true);
    const trustedNotice = await app.inject({
      url: `/join/${slug}/pending?notice=TRIAL`,
      headers: {
        cookie: `${headers.cookie}; ${errorNotice.name}=${errorNotice.value}`,
      },
    });
    expect(trustedNotice.body).toContain('The code is incorrect');
    expect(trustedNotice.body).toContain('Support reference');
    expect(trustedNotice.body).not.toContain('provider restricted');
    provider.outcome = 'approved';
    const forged = await app.inject({
      method: 'POST',
      url: `/join/${slug}/verify`,
      headers,
      payload: new URLSearchParams({
        csrfToken: csrf,
        code: syntheticCode(),
        phone: '+97455555555',
        approved: 'true',
      }).toString(),
    });
    expect(forged.statusCode).toBe(403);
    expect(provider.checks).toBe(1);
    const success = await app.inject({
      method: 'POST',
      url: `/join/${slug}/verify`,
      headers,
      payload: new URLSearchParams({ csrfToken: csrf, code: syntheticCode() }).toString(),
    });
    expect(success.statusCode).toBe(303);
    expect(success.headers.location).toBe(`/join/${slug}/wallet?lang=en`);
    const handoff = success.cookies.find((c) => c.name === 'fidelity_enrollment_handoff')!;
    expect(handoff.httpOnly).toBe(true);
    const absent = await app.inject({ url: `/join/${slug}/wallet`, headers });
    // Only the browser with the completed server-side enrollment can renew its short handoff.
    expect(absent.statusCode).toBe(303);
    expect(absent.headers.location).toBe(`/join/${slug}/wallet?lang=en`);
    expect((await app.inject({ url: `/join/${slug}/apple.pkpass`, headers })).statusCode).toBe(403);
    expect((await app.inject(`/join/${slug}/wallet`)).statusCode).toBe(410);
    const authorized = await app.inject({
      url: `/join/${slug}/wallet`,
      headers: { cookie: `${headers.cookie}; ${handoff.name}=${handoff.value}` },
    });
    expect(authorized.statusCode).toBe(200);
    expect(authorized.body).toContain('Apple Wallet issuance is currently unavailable');
  } finally {
    await app.close();
  }
});
