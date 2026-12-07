import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from 'bcryptjs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../../seed/onboard.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { staffLogin } from '../helpers/staff-login.js';
import { billingStore } from '../../src/billing/store.js';
import {
  assignPlan,
  savePlan,
  previewPayment,
  recordPayment,
  entitlement,
  grantAccess,
  scheduleCancellation,
  reversePayment,
  rolloutReport,
  applyRollout,
} from '../../src/billing/service.js';
import { enroll } from '../../src/db/enroll.js';
import { publishMenu } from '../../src/db/menu.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { refundPurchase, quoteRefund } from '../../src/db/refunds.js';
import { readCardData } from '../../src/render/card.js';
import { settingsFromRestaurant } from '../../src/db/cardDesign.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';

describe('manual merchant subscriptions on MongoDB transactions', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>,
    app: Awaited<ReturnType<typeof buildApp>>,
    superId: string,
    planId: string,
    sequence = 0;
  const password = 'billing-test-password';
  beforeAll(async () => {
    w = await isolatedDatabase();
    const user = await w.db.staffUser.create({
      data: {
        name: 'Billing Super',
        email: 'super@billing.test',
        passwordHash: await hash(password, 12),
        role: 'MASTER_ADMIN',
      },
    });
    superId = user.id;
    planId = (
      await savePlan(w.db, superId, {
        name: 'TEST DATA — managed loyalty',
        currency: 'QAR',
        monthly: '100.00',
        annual: '1000.00',
        status: 'ACTIVE',
        idempotencyKey: randomUUID(),
      })
    )._id;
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
  }, 60000);
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  async function merchant() {
    const n = ++sequence;
    const row = await seedRestaurant(w.db, {
      slug: `billing-${n}`,
      name: `Billing Merchant ${n}`,
      cooldownSeconds: 0,
      staff: [
        { name: 'Owner', email: `owner-${n}@billing.test`, password, role: 'MERCHANT' },
        { name: 'Cashier', email: `cashier-${n}@billing.test`, password, role: 'MERCHANT' },
      ],
    });
    return { ...row, email: `owner-${n}@billing.test`, cashier: `cashier-${n}@billing.test` };
  }
  const agreement = (id: string) => billingStore(w.db).agreements.findOne({ _id: id });
  async function assign(id: string) {
    return assignPlan(w.db, superId, id, {
      planId,
      interval: 'MONTHLY',
      reason: 'Test agreed contract',
      applyRollout: true,
      expectedRevision: (await agreement(id))?.revision ?? 0,
    });
  }
  async function request(id: string, start?: Date) {
    const row = (await agreement(id))!;
    return {
      idempotencyKey: randomUUID(),
      amount: '100.00',
      currency: 'QAR',
      receivedAt: new Date().toISOString(),
      coverageStart: (start ?? new Date()).toISOString(),
      method: 'BANK_TRANSFER' as const,
      externalReference: randomUUID(),
      notes: 'Test external receipt',
      expectedRevision: row.revision,
    };
  }
  async function paid() {
    const row = await merchant();
    await assign(row.id);
    const payment = await recordPayment(w.db, superId, row.id, await request(row.id));
    return { row, payment };
  }
  it('starts new merchants unpaid and enforces direct enrollment and confirmation services', async () => {
    const row = await merchant();
    expect(row.billingPolicy).toBe('ENFORCED');
    expect(await entitlement(w.db, row.id)).toMatchObject({ available: false, status: 'UNPAID' });
    await expect(enroll(w.db, row.id, 'New Member', '+97455008001')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    expect((await app.inject(`/join/${row.slug}`)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/join/${row.slug}`,
          payload: { name: 'Blocked public enrollment', phone: '55008007', countryCode: '+974' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      'ACTIVE',
    );
  });
  it('previews and atomically records activation, duplicate submissions and renewals without overlaps', async () => {
    const row = await merchant();
    await assign(row.id);
    const input = await request(row.id);
    const preview = await previewPayment(w.db, superId, row.id, input);
    expect(preview.amountMinor).toBe(10000);
    expect((await entitlement(w.db, row.id)).available).toBe(false);
    const payments = await Promise.all(
      [1, 2, 3].map(() => recordPayment(w.db, superId, row.id, input)),
    );
    expect(payments[0]).toEqual(payments[1]);
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: row.id })).toBe(1);
    expect((await entitlement(w.db, row.id)).status).toBe('PAID');
    await expect(
      recordPayment(w.db, superId, row.id, { ...input, notes: 'Different input' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(
      recordPayment(w.db, superId, row.id, {
        ...(await request(row.id)),
        coverageStart: input.coverageStart,
      }),
    ).rejects.toMatchObject({ code: 'COVERAGE_OVERLAP' });
    const renewal = await request(row.id, payments[0]!.coverageEnd);
    const next = await recordPayment(w.db, superId, row.id, renewal);
    expect((await entitlement(w.db, row.id)).paidThrough).toEqual(next.coverageEnd);
    const changed = await billingStore(w.db).plans.findOne({ _id: planId });
    await savePlan(w.db, superId, {
      id: planId,
      revision: changed!.revision,
      name: changed!.name,
      currency: 'QAR',
      monthly: '120.00',
      annual: '1000.00',
      status: 'ACTIVE',
    });
    expect(
      (await billingStore(w.db).payments.findOne({ _id: payments[0]!._id }))?.agreement.priceMinor,
    ).toBe(10000);
    // Restore the listed fixture price; historical agreement snapshots are untouched.
    const revision = (await billingStore(w.db).plans.findOne({ _id: planId }))!.revision;
    await savePlan(w.db, superId, {
      id: planId,
      revision,
      name: changed!.name,
      currency: 'QAR',
      monthly: '100.00',
      annual: '1000.00',
      status: 'ACTIVE',
    });
  });
  it('enforces grace, cancellation, and complimentary expiry exactly at time boundaries', async () => {
    const { row, payment } = await paid();
    expect((await entitlement(w.db, row.id, payment.coverageEnd)).status).toBe('GRACE');
    const boundary = new Date(payment.coverageEnd.getTime() + 7 * 86400000);
    expect((await entitlement(w.db, row.id, new Date(boundary.getTime() - 1))).available).toBe(
      true,
    );
    expect((await entitlement(w.db, row.id, boundary)).available).toBe(false);
    await scheduleCancellation(w.db, superId, row.id, {
      expectedRevision: (await agreement(row.id))!.revision,
      reason: 'Merchant requested cancellation',
    });
    expect(
      (await entitlement(w.db, row.id, new Date(payment.coverageEnd.getTime() - 1))).available,
    ).toBe(true);
    expect(await entitlement(w.db, row.id, payment.coverageEnd)).toMatchObject({
      available: false,
      status: 'CANCELED',
      graceDeadline: null,
    });
    const demo = await merchant(),
      now = new Date(),
      end = new Date(now.getTime() + 86400000);
    const grant = await grantAccess(
      w.db,
      superId,
      demo.id,
      {
        kind: 'COMPLIMENTARY',
        expiresAt: end.toISOString(),
        reason: 'Time-limited test demo',
        applyRollout: true,
        idempotencyKey: randomUUID(),
      },
      now,
    );
    expect((await entitlement(w.db, demo.id, now)).status).toBe('COMPLIMENTARY');
    expect((await entitlement(w.db, demo.id, end)).available).toBe(false);
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: demo.id })).toBe(0);
    expect(
      await w.db.auditEvent.count({
        where: {
          restaurantId: demo.id,
          action: 'COMPLIMENTARY_ACCESS_GRANTED',
          subjectId: grant._id,
        },
      }),
    ).toBe(1);
  });
  it('blocks direct API confirmation after expiry and preserves cards, progress, history and authorized refunds on reactivation', async () => {
    const { row, payment } = await paid();
    const owner = await w.db.staffUser.findUniqueOrThrow({ where: { email: row.email } });
    await publishMenu(w.db, owner.id, row.id, {
      revision: 0,
      currency: 'QAR',
      items: [{ name: 'Coffee', category: 'Drinks', variant: '', price: '40.00' }],
    });
    const pass = await enroll(w.db, row.id, 'Preserved Customer', '+97455008002'),
      item = await w.db.menuItem.findFirstOrThrow({ where: { restaurantId: row.id } });
    const quote = await quotePurchase(w.db, row.id, {
      token: pass.token,
      items: [{ menuItemId: item.id, quantity: 1 }],
    });
    const input = {
      token: pass.token,
      items: quote.items,
      idempotencyKey: randomUUID(),
      expectedRevision: quote.expectedRevision,
      expectedMenuRevision: quote.expectedMenuRevision,
      expectedPoints: quote.expectedPoints,
      expectedPassVersion: quote.expectedPassVersion,
    };
    const purchase = await confirmPurchase(
      w.db,
      owner as { id: string; restaurantId: string },
      input,
    );
    expect(purchase.points).toBe(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(payment.coverageEnd.getTime() + 8 * 86400000));
    const auth = await staffLogin(app, row.cashier, password),
      admin = await staffLogin(app, row.email, password);
    const denied = await app.inject({
      method: 'POST',
      url: '/api/staff/confirm-purchase',
      headers: auth,
      payload: { ...input, idempotencyKey: randomUUID() },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe('SERVICE_UNAVAILABLE');
    expect((await app.inject({ url: '/staff/billing', headers: admin })).statusCode).toBe(200);
    expect((await app.inject({ url: '/staff/customers', headers: admin })).statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/staff/customers/export', headers: admin })).statusCode,
    ).toBe(200);
    const web = await app.inject(`/card/${pass.token}`);
    expect(web.statusCode).toBe(200);
    expect(web.body).toContain('service-unavailable');
    expect(web.body).toContain('Qualifying purchases: 1');
    const line = await w.db.purchaseLine.findFirstOrThrow({
        where: { purchaseId: purchase.purchaseId },
      }),
      lines = [{ purchaseLineId: line.id, quantity: 1 }];
    const refund = await quoteRefund(w.db, row.id, purchase.purchaseId, { lines });
    expect(
      await refundPurchase(
        w.db,
        owner as { id: string; restaurantId: string },
        purchase.purchaseId,
        {
          lines,
          reason: 'Authorized external refund',
          expectedRefundCount: refund.expectedRefundCount,
          idempotencyKey: randomUUID(),
        },
      ),
    ).toMatchObject({ fullRefund: true, qualifyingPurchases: 0 });
    await recordPayment(w.db, superId, row.id, await request(row.id));
    expect((await entitlement(w.db, row.id)).available).toBe(true);
    expect((await readCardData(w.db, pass.token))?.points).toBe(0);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
      token: pass.token,
      appleSerial: pass.appleSerial,
      googleObjectId: pass.googleObjectId,
    });
    expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(1);
  });
  it('preserves payment history with audited reversals/corrections and rolls back outbox failures', async () => {
    const { row, payment } = await paid();
    const pass = await enroll(w.db, row.id, 'Correction Customer', '+97455008003');
    const input = { idempotencyKey: randomUUID(), reason: 'Wrong coverage date entered' };
    const replacement = await request(row.id, new Date(payment.coverageStart.getTime() - 86400000));
    failNextMongoOperationForTests('walletDelivery.update');
    await expect(
      reversePayment(w.db, superId, row.id, payment._id, input, replacement),
    ).rejects.toThrow();
    expect(await billingStore(w.db).reversals.countDocuments({ merchantId: row.id })).toBe(0);
    expect((await entitlement(w.db, row.id)).available).toBe(true);
    const reversal = await reversePayment(w.db, superId, row.id, payment._id, input, replacement);
    expect(await reversePayment(w.db, superId, row.id, payment._id, input, replacement)).toEqual(
      reversal,
    );
    expect(await billingStore(w.db).payments.findOne({ _id: payment._id })).toEqual(payment);
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: row.id })).toBe(2);
    expect(
      await w.db.auditEvent.count({
        where: { restaurantId: row.id, action: 'BILLING_PAYMENT_CORRECTED' },
      }),
    ).toBe(1);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
      token: pass.token,
      qualifyingPurchaseCount: 0,
    });
  });
  it('rejects restaurant-admin billing/rule mutations and cross-merchant access while allowing own branding', async () => {
    const row = await merchant(),
      other = await merchant();
    await assign(row.id);
    const owner = await staffLogin(app, row.email, password),
      cashier = await staffLogin(app, row.cashier, password);
    const attempt = await app.inject({
      method: 'POST',
      url: `/api/platform/billing/merchants/${row.id}/payments`,
      headers: owner,
      payload: await request(row.id),
    });
    expect(attempt.statusCode).toBe(403);
    for (const suffix of ['assign', 'grants', 'cancel'])
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/platform/billing/merchants/${row.id}/${suffix}`,
            headers: owner,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/platform/billing/plans',
          headers: owner,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: `/api/staff/billing/${other.id}`, headers: owner })).statusCode,
    ).toBe(404);
    expect((await app.inject({ url: '/staff/billing', headers: cashier })).statusCode).toBe(403);
    const detail = await app.inject({ url: '/api/staff/billing', headers: owner });
    expect(detail.json().restaurant.id).toBe(row.id);
    expect(detail.body).not.toContain(other.id);
    const merchantWithTiers = await w.db.restaurant.findUniqueOrThrow({
      where: { id: row.id },
      include: { tiers: true },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers: owner,
          payload: settingsFromRestaurant(merchantWithTiers),
        })
      ).statusCode,
    ).toBe(200);
    const readOnly = await app.inject({ url: '/staff/loyalty', headers: owner });
    expect(readOnly.statusCode).toBe(200);
    expect(readOnly.body).not.toContain('id="tier-form"');
    const superAuth = await staffLogin(app, 'super@billing.test', password);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/platform/billing/merchants/${row.id}/payments`,
          headers: { ...superAuth, 'x-csrf-token': '' },
          payload: await request(row.id),
        })
      ).statusCode,
    ).toBe(403);
  });
  it('dry-runs existing merchants, applies controlled complimentary rollout and safely reruns', async () => {
    const row = await merchant();
    await w.db.restaurant.update({ where: { id: row.id }, data: { billingPolicy: null } });
    const before = await w.db.restaurant.findUniqueOrThrow({ where: { id: row.id } });
    const report = (await rolloutReport(w.db)).find((item) => item.id === row.id)!;
    expect(report).toMatchObject({
      enforced: false,
      hasSubscription: false,
      available: true,
      status: 'LEGACY',
    });
    expect(await w.db.restaurant.findUniqueOrThrow({ where: { id: row.id } })).toEqual(before);
    const grant = {
      kind: 'COMPLIMENTARY',
      reason: 'Reviewed legacy rollout demo',
      applyRollout: true,
      idempotencyKey: randomUUID(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    };
    expect(await applyRollout(w.db, superId, row.id, { grant })).toEqual({ changed: true });
    expect(await applyRollout(w.db, superId, row.id, { grant })).toEqual({ changed: false });
    expect(await billingStore(w.db).grants.countDocuments({ merchantId: row.id })).toBe(1);
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: row.id })).toBe(0);
    expect((await entitlement(w.db, row.id)).status).toBe('COMPLIMENTARY');
  });
  it('applies paid legacy rollout atomically and preserves progress across billing suspension/reactivation', async () => {
    const row = await merchant();
    await w.db.restaurant.update({ where: { id: row.id }, data: { billingPolicy: null } });
    const pass = await enroll(w.db, row.id, 'Legacy preserved member', '+97455008004');
    const assignment = {
      planId,
      interval: 'MONTHLY',
      reason: 'Reviewed paid legacy rollout',
      applyRollout: true,
      expectedRevision: 0,
    };
    const payment = {
      idempotencyKey: randomUUID(),
      amount: '100.00',
      currency: 'QAR',
      receivedAt: new Date().toISOString(),
      coverageStart: new Date().toISOString(),
      method: 'OTHER',
      expectedRevision: 1,
    };
    failNextMongoOperationForTests('walletDelivery.update');
    await expect(applyRollout(w.db, superId, row.id, { assignment, payment })).rejects.toThrow();
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: row.id } })).billingPolicy,
    ).toBeNull();
    expect(await agreement(row.id)).toBeNull();
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: row.id })).toBe(0);
    expect(await applyRollout(w.db, superId, row.id, { assignment, payment })).toEqual({
      changed: true,
    });
    expect(await applyRollout(w.db, superId, row.id, { assignment, payment })).toEqual({
      changed: false,
    });
    const saved = (await billingStore(w.db).payments.findOne({ merchantId: row.id }))!;
    await reversePayment(w.db, superId, row.id, saved._id, {
      idempotencyKey: randomUUID(),
      reason: 'Test support correction without deletion',
    });
    expect((await entitlement(w.db, row.id)).available).toBe(false);
    await recordPayment(w.db, superId, row.id, await request(row.id));
    expect((await entitlement(w.db, row.id)).available).toBe(true);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
      token: pass.token,
      qualifyingPurchaseCount: 0,
      googleObjectId: pass.googleObjectId,
    });
    const another = await merchant();
    await grantAccess(w.db, superId, another.id, {
      idempotencyKey: randomUUID(),
      kind: 'OVERRIDE',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      reason: 'Audited temporary support override',
      applyRollout: true,
    });
    expect((await entitlement(w.db, another.id)).status).toBe('OVERRIDE');
    expect(await billingStore(w.db).payments.countDocuments({ merchantId: another.id })).toBe(0);
  });
  it('executes safe fixture and rollout CLIs with dry-run reporting, confirmations, production refusal and reruns', async () => {
    const row = await merchant();
    await w.db.restaurant.update({ where: { id: row.id }, data: { billingPolicy: null } });
    const env = { ...process.env, NODE_ENV: 'test', MONGODB_URI: w.url };
    const run = (script: string, args: string[] = []) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', script, ...args], {
        env,
        timeout: 30000,
      });
    const before = await billingStore(w.db).payments.countDocuments({});
    const dry = JSON.parse((await run('scripts/billing-rollout.ts', ['--dry-run'])).stdout);
    expect(dry.merchants.find((merchant: { id: string }) => merchant.id === row.id)).toMatchObject({
      enforced: false,
      hasSubscription: false,
    });
    expect(await billingStore(w.db).payments.countDocuments({})).toBe(before);
    const file = join(w.cacheDir, 'reviewed-billing-rollout.json');
    await writeFile(
      file,
      JSON.stringify({
        actorId: superId,
        merchantId: row.id,
        grant: {
          idempotencyKey: randomUUID(),
          kind: 'COMPLIMENTARY',
          reason: 'Reviewed CLI test rollout',
          applyRollout: true,
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      }),
    );
    await expect(
      run('scripts/billing-rollout.ts', ['--apply', `--file=${file}`, '--confirm-database=wrong']),
    ).rejects.toThrow();
    const args = [
      '--apply',
      `--file=${file}`,
      `--confirm-database=${new URL(w.url).pathname.slice(1)}`,
    ];
    expect(JSON.parse((await run('scripts/billing-rollout.ts', args)).stdout).changed).toBe(true);
    expect(JSON.parse((await run('scripts/billing-rollout.ts', args)).stdout).changed).toBe(false);
    const fixtureEnv = {
      ...env,
      TIER_FIXTURE_URI: w.url,
      MONGODB_URI: 'mongodb://127.0.0.1/different_application',
    };
    const fixture = async (mode: string) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/seed-billing.ts'], {
        env: { ...fixtureEnv, NODE_ENV: mode },
        timeout: 30000,
      });
    const first = JSON.parse((await fixture('test')).stdout),
      second = JSON.parse((await fixture('test')).stdout);
    expect(second).toEqual(first);
    await expect(fixture('production')).rejects.toThrow();
  }, 60000);
});
