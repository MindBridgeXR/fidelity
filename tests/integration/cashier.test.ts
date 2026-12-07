import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { cashierStore } from '../../src/cashier/store.js';
import {
  scanMembership,
  confirmLoyaltyVisit,
  voidLoyaltyVisit,
  scanLifetimeMs,
} from '../../src/cashier/service.js';
import { enroll } from '../../src/db/enroll.js';
import { lookupPass } from '../../src/db/drinks.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import {
  programDetail,
  saveDraft,
  previewPublication,
  publishProgram,
  previewAssignment,
  assignProgram,
} from '../../src/programs/service.js';
import { companyOverview } from '../../src/platform/data.js';
import { restaurantStats } from '../../src/db/stats.js';
import { readCardData, loadCard } from '../../src/render/card.js';
import { googlePayload } from '../../src/wallet/payload.js';
import { backfillTierProgress } from '../../src/db/tierBackfill.js';

describe('verified scan and externally applied discount attestations', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>,
    f: Awaited<ReturnType<typeof seedCashierAcceptance>>,
    app: Awaited<ReturnType<typeof buildApp>>,
    auth: Awaited<ReturnType<typeof staffLogin>>,
    actor: { id: string; restaurantId: string },
    secondActor: typeof actor,
    masterId: string,
    b: string;
  let phone = 10000;
  beforeAll(async () => {
    w = await isolatedDatabase();
    f = await seedCashierAcceptance(w.db);
    actor = {
      id: (await w.db.staffUser.findUniqueOrThrow({ where: { email: f.merchantEmail } })).id,
      restaurantId: f.merchantId,
    };
    secondActor = {
      id: (
        await w.db.staffUser.findUniqueOrThrow({
          where: { email: 'billing-paid-cashier@example.test' },
        })
      ).id,
      restaurantId: f.merchantId,
    };
    masterId = (await w.db.staffUser.findUniqueOrThrow({ where: { email: f.masterEmail } })).id;
    b = (await w.db.restaurant.findUniqueOrThrow({ where: { slug: 'billing-demo-legacy' } })).id;
    const a = await w.db.restaurant.findUniqueOrThrow({ where: { id: f.merchantId } });
    const preview = await previewAssignment(w.db, masterId, {
      programId: a.activeTierProgramId,
      merchantIds: [b],
    });
    await assignProgram(w.db, masterId, {
      programId: a.activeTierProgramId,
      merchantIds: [b],
      previewToken: preview.previewToken,
    });
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        LOG_LEVEL: 'silent',
        STRIP_CACHE_DIR: w.cacheDir,
      }),
    });
    auth = await staffLogin(app, f.merchantEmail, f.password);
  }, 180000);
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  async function member(verified = true, merchantId = f.merchantId) {
    const p = await enroll(w.db, merchantId, 'Cashier test member', `+974555${++phone}`);
    if (verified)
      await w.db.customer.update({
        where: { id: p.customerId },
        data: { mobileVerifiedAt: new Date() },
      });
    return p;
  }
  const scan = (token: string, who = actor, now = new Date()) =>
    scanMembership(w.db, who, { token }, now);
  const input = (scanSession: string) => ({ scanSession, idempotencyKey: randomUUID() });
  it('never creates a confirmation session for an unverified customer', async () => {
    const pass = await member(false);
    expect(await scanMembership(w.db, actor, { token: pass.token })).toMatchObject({
      verified: false,
      confirmationAllowed: false,
      scanSession: null,
    });
    expect(
      (await w.db.customer.findUniqueOrThrow({ where: { id: pass.customerId } }))
        .mobileVerifiedAt ?? null,
    ).toBeNull();
    expect(await cashierStore(w.db).confirmations.countDocuments({ passId: pass.id })).toBe(0);
  });

  it('reports legacy progress migration separately from an unavailable published program without changing the card', async () => {
    const pass = await member();
    await w.db.pass.update({ where: { id: pass.id }, data: { tierProgressVersion: 0 } });
    const before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    for (const lang of ['en', 'ar']) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/staff/scan-session?lang=${lang}`,
        headers: auth,
        payload: { token: pass.token },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('TIER_MIGRATION_REQUIRED');
      expect(response.json().message).toContain(
        lang === 'en' ? 'qualifying purchase history needs migration' : 'ترحيل سجل المشتريات',
      );
      expect(response.json().message).not.toContain('published loyalty program is unavailable');
    }
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(before);
    expect(await cashierStore(w.db).confirmations.countDocuments({ passId: pass.id })).toBe(0);
    await backfillTierProgress(w.db, { apply: true, restaurantId: f.merchantId });
    const restored = await app.inject({
      method: 'POST',
      url: '/api/staff/scan-session',
      headers: auth,
      payload: { token: pass.token },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({
      verified: true,
      tier: 'Starter',
      discountPct: 15,
      qualifyingPurchases: 0,
    });
    const after = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    expect(after).toMatchObject({
      token: before.token,
      appleAuthToken: before.appleAuthToken,
      googleObjectId: before.googleObjectId,
      tierProgressVersion: 1,
    });
  });
  it('keeps verified fixtures repeatable, refuses production seeding, and preserves scoped master support', async () => {
    const before = await w.db.customer.findFirstOrThrow({
      where: { pass: { token: f.verifiedToken } },
    });
    const repeated = await seedCashierAcceptance(w.db);
    expect(repeated.verifiedToken).toBe(f.verifiedToken);
    expect(
      (await w.db.customer.findUniqueOrThrow({ where: { id: before.id } })).mobileVerifiedAt,
    ).toEqual(before.mobileVerifiedAt);
    const environment = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      await expect(seedCashierAcceptance(w.db)).rejects.toThrow(
        'CASHIER_FIXTURES_REQUIRE_ISOLATED_TEST_DATABASE',
      );
    } finally {
      process.env.NODE_ENV = environment;
    }
    const support = await staffLogin(app, f.masterEmail, f.password);
    const workspace = await app.inject({
      url: `/platform/merchants/${f.merchantId}/scan`,
      headers: support,
    });
    expect(workspace.statusCode).toBe(200);
    const config = JSON.parse(
      workspace.body
        .match(/id="staff-scanner"[^>]*data-config="([^"]+)"/)![1]!
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&amp;', '&'),
    );
    const response = await app.inject({
      method: 'POST',
      url: `/api/platform/merchants/${f.merchantId}/scan-session`,
      headers: { ...support, 'x-csrf-token': config.csrfToken },
      payload: { token: f.verifiedToken },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      verified: true,
      discountPct: 15,
      qualifyingPurchases: 0,
    });
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/platform/merchants/${f.merchantId}/scan-session`,
      headers: auth,
      payload: { token: f.verifiedToken },
    });
    expect(forbidden.statusCode).toBe(403);
  });
  async function commit(token: string) {
    const view = await scan(token),
      data = input(view.scanSession!);
    const result = await confirmLoyaltyVisit(w.db, actor, data);
    if (result.kind !== 'confirmed') throw Error('Unexpected refresh');
    return { result: result.result, data };
  }
  it('shows a trusted verified discount through a scoped scan without changing progress/cards or inventing financial records', async () => {
    const pass = await member(),
      before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } }),
      jobs = await w.db.walletDelivery.findMany({
        where: { passId: pass.id },
        orderBy: { id: 'asc' },
      });
    const response = await app.inject({
      method: 'POST',
      url: '/api/staff/scan-session',
      headers: auth,
      payload: { token: pass.token },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      verified: true,
      discountPct: 15,
      qualifyingPurchases: 0,
    });
    expect(response.json().scanSession).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(before);
    expect(
      await w.db.walletDelivery.findMany({ where: { passId: pass.id }, orderBy: { id: 'asc' } }),
    ).toEqual(jobs);
    expect(await cashierStore(w.db).confirmations.countDocuments({ passId: pass.id })).toBe(0);
    expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(0);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/loyalty-confirmations',
          headers: auth,
          payload: {
            ...input(response.json().scanSession),
            discountPct: 99,
            verified: true,
            merchantId: b,
          },
        })
      ).statusCode,
    ).toBe(400);
  });
  it('does not infer verification from a QR, rejects foreign memberships and prevents the old basket API from bypassing verification', async () => {
    const pass = await member(false),
      view = await scan(pass.token);
    expect(view).toMatchObject({ verified: false, scanSession: null, discountPct: 15 });
    await expect(scan(pass.token, { id: masterId, restaurantId: b })).rejects.toMatchObject({
      code: 'CARD_NOT_FOUND',
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/scan-session',
          headers: auth,
          payload: { token: 'invalid' },
        })
      ).statusCode,
    ).toBe(400);
    const item = await w.db.menuItem.findFirstOrThrow({
      where: { restaurantId: f.merchantId, active: true },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/quote-purchase',
          headers: auth,
          payload: { token: pass.token, items: [{ menuItemId: item.id, quantity: 1 }] },
        })
      ).statusCode,
    ).toBe(403);
    await w.db.customer.update({
      where: { id: pass.customerId },
      data: { mobileVerifiedAt: new Date() },
    });
    const session = await scan(pass.token);
    await w.db.customer.update({
      where: { id: pass.customerId },
      data: { mobileVerifiedAt: null },
    });
    await expect(
      confirmLoyaltyVisit(w.db, actor, input(session.scanSession!)),
    ).rejects.toMatchObject({ code: 'MOBILE_VERIFICATION_REQUIRED' });
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).qualifyingPurchaseCount,
    ).toBe(0);
  });
  it('awards one point per attestation, uses the displayed previous-tier discount at a threshold and isolates shared-program progress', async () => {
    const pass = await member(),
      foreign = await member(true, b);
    const first = await commit(pass.token);
    expect(first.result).toMatchObject({
      appliedDiscountPct: 15,
      qualifyingPurchases: 1,
      currentDiscountPct: 15,
    });
    const second = await commit(pass.token);
    expect(second.result).toMatchObject({
      appliedDiscountPct: 15,
      qualifyingPurchases: 2,
      currentTier: 'Silver',
      currentDiscountPct: 20,
      unlockedTier: true,
    });
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: foreign.id } })).qualifyingPurchaseCount,
    ).toBe(0);
    const record = await cashierStore(w.db).confirmations.findOne({
      _id: second.result.confirmationId,
    });
    expect(record).toMatchObject({
      merchantId: f.merchantId,
      passId: pass.id,
      staffUserId: actor.id,
      discountPct: 15,
      programRevision: 1,
    });
    for (const key of ['currency', 'totalMinor', 'amount', 'quantity', 'paymentStatus'])
      expect(record).not.toHaveProperty(key);
    expect(await w.db.purchase.count({ where: { passId: pass.id } })).toBe(0);
    expect(await w.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
    const card = await readCardData(w.db, pass.token);
    expect(card).toMatchObject({ points: 2, rank: { name: 'Silver', discountPct: 20 } });
    expect(
      JSON.stringify(
        googlePayload(
          (await loadCard(w.db, pass.token, w.cacheDir))!,
          '12345',
          'http://localhost:3000',
        ),
      ),
    ).toContain('20%');
    expect(await w.db.walletDelivery.count({ where: { passId: pass.id } })).toBe(2);
  });
  it('recovers duplicates, consumes each scan once, binds staff, and serializes competing staff with cooldown across new sessions and priced purchases', async () => {
    const pass = await member(),
      view = await scan(pass.token),
      data = input(view.scanSession!);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => confirmLoyaltyVisit(w.db, actor, data)),
    );
    for (const r of results) expect(r).toEqual(results[0]);
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).qualifyingPurchaseCount,
    ).toBe(1);
    await expect(confirmLoyaltyVisit(w.db, actor, input(view.scanSession!))).rejects.toMatchObject({
      code: 'SCAN_CONSUMED',
    });
    const fresh = await member(),
      a = await scan(fresh.token),
      other = await scan(fresh.token, secondActor);
    await expect(
      confirmLoyaltyVisit(w.db, secondActor, input(a.scanSession!)),
    ).rejects.toMatchObject({ code: 'SCAN_NOT_FOUND' });
    await w.db.restaurant.update({ where: { id: f.merchantId }, data: { cooldownSeconds: 60 } });
    try {
      const attempts = await Promise.all([
        confirmLoyaltyVisit(w.db, actor, input(a.scanSession!)),
        confirmLoyaltyVisit(w.db, secondActor, input(other.scanSession!)),
      ]);
      expect(attempts.filter((r) => r.kind === 'confirmed')).toHaveLength(1);
      expect(attempts.filter((r) => r.kind === 'refresh')).toHaveLength(1);
      expect(
        (await w.db.pass.findUniqueOrThrow({ where: { id: fresh.id } })).qualifyingPurchaseCount,
      ).toBe(1);
      const next = await scan(fresh.token);
      expect(next.cooldownRemainingSeconds).toBeGreaterThan(0);
      await expect(
        confirmLoyaltyVisit(w.db, actor, input(next.scanSession!)),
      ).rejects.toMatchObject({ code: 'COOLDOWN' });
      const item = await w.db.menuItem.findFirstOrThrow({
          where: { restaurantId: f.merchantId, active: true },
        }),
        q = await quotePurchase(w.db, f.merchantId, {
          token: fresh.token,
          items: [{ menuItemId: item.id, quantity: 1 }],
        });
      await expect(
        confirmPurchase(w.db, actor, {
          token: fresh.token,
          items: q.items,
          idempotencyKey: randomUUID(),
          expectedRevision: q.expectedRevision,
          expectedMenuRevision: q.expectedMenuRevision,
          expectedPoints: q.expectedPoints,
          expectedPassVersion: q.expectedPassVersion,
        }),
      ).rejects.toMatchObject({ code: 'COOLDOWN' });
      expect(
        (await lookupPass(w.db, f.merchantId, fresh.token)).cooldownRemainingSeconds,
      ).toBeGreaterThan(0);
    } finally {
      await w.db.restaurant.update({ where: { id: f.merchantId }, data: { cooldownSeconds: 0 } });
    }
  });
  it('refreshes expired/stale scans for a second explicit confirmation and enforces current published rules and subscription state', async () => {
    const pass = await member(),
      now = new Date(),
      view = await scan(pass.token, actor, now),
      expired = await confirmLoyaltyVisit(
        w.db,
        actor,
        input(view.scanSession!),
        new Date(now.getTime() + scanLifetimeMs + 1),
      );
    expect(expired.kind).toBe('refresh');
    if (expired.kind !== 'refresh') throw Error('Expected expired refresh');
    expect(expired.error).toBe('SCAN_EXPIRED');
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).qualifyingPurchaseCount,
    ).toBe(0);
    expect(expired.refreshed.scanSession).not.toBe(view.scanSession);
    const another = await member(),
      old = await scan(another.token),
      merchant = await w.db.restaurant.findUniqueOrThrow({ where: { id: f.merchantId } }),
      program = (await programDetail(w.db, merchant.activeTierProgramId!)).program;
    await saveDraft(w.db, masterId, program._id, {
      expectedDraftRevision: program.draftRevision,
      name: program.name,
      description: program.description,
      tiers: program.tiers.map((t, i) => (i ? { ...t, discountPct: t.discountPct + 1 } : t)),
    });
    const preview = await previewPublication(w.db, masterId, program._id, {
      expectedDraftRevision: program.draftRevision + 1,
      expectedPublishedRevision: program.publishedRevision,
    });
    await publishProgram(w.db, masterId, program._id, {
      expectedDraftRevision: program.draftRevision + 1,
      expectedPublishedRevision: program.publishedRevision,
      previewToken: preview.previewToken,
    });
    const stale = await confirmLoyaltyVisit(w.db, actor, input(old.scanSession!));
    expect(stale.kind).toBe('refresh');
    if (stale.kind !== 'refresh') throw Error('Expected stale refresh');
    expect(stale.error).toBe('SCAN_STALE');
    const confirmed = await confirmLoyaltyVisit(w.db, actor, input(stale.refreshed.scanSession!));
    expect(confirmed.kind).toBe('confirmed');
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: another.id } })).qualifyingPurchaseCount,
    ).toBe(1);
    const restricted = await member(),
      current = await scan(restricted.token);
    await expect(
      confirmLoyaltyVisit(
        w.db,
        actor,
        input(current.scanSession!),
        new Date(Date.now() + 90 * 86400000),
      ),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await expect(
      scan(restricted.token, actor, new Date(Date.now() + 90 * 86400000)),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await w.db.restaurant.update({ where: { id: f.merchantId }, data: { status: 'DRAFT' } });
    try {
      await expect(scan(restricted.token)).rejects.toMatchObject({ code: 'MERCHANT_INACTIVE' });
    } finally {
      await w.db.restaurant.update({ where: { id: f.merchantId }, data: { status: 'ACTIVE' } });
    }
  });
  it('rolls scan consumption, event, point and outbox back together when persistence fails', async () => {
    const pass = await member(),
      view = await scan(pass.token),
      data = input(view.scanSession!),
      before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    failNextMongoOperationForTests('walletDelivery.update');
    await expect(confirmLoyaltyVisit(w.db, actor, data)).rejects.toThrow();
    expect(await cashierStore(w.db).confirmations.countDocuments({ passId: pass.id })).toBe(0);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toEqual(before);
    expect((await confirmLoyaltyVisit(w.db, actor, data)).kind).toBe('confirmed');
  });
  it('voids once with immutable history, updates cards, and includes visits in activity without changing monetary totals', async () => {
    const pass = await member(),
      item = await w.db.menuItem.findFirstOrThrow({
        where: { restaurantId: f.merchantId, active: true, name: 'Coffee' },
      }),
      q = await quotePurchase(w.db, f.merchantId, {
        token: pass.token,
        items: [{ menuItemId: item.id, quantity: 2 }],
      });
    const purchase = await confirmPurchase(w.db, actor, {
      token: pass.token,
      items: q.items,
      idempotencyKey: randomUUID(),
      expectedRevision: q.expectedRevision,
      expectedMenuRevision: q.expectedMenuRevision,
      expectedPoints: q.expectedPoints,
      expectedPassVersion: q.expectedPassVersion,
    });
    const originalPurchase = await w.db.purchase.findUniqueOrThrow({
        where: { id: purchase.purchaseId },
      }),
      start = new Date(Date.now() - 86400000),
      end = new Date(Date.now() + 86400000),
      before = await companyOverview(w.db, start, end);
    const statsBefore = await restaurantStats(w.db, f.merchantId);
    const visit = await commit(pass.token),
      s = cashierStore(w.db),
      original = await s.confirmations.findOne({ _id: visit.result.confirmationId }),
      after = await companyOverview(w.db, start, end);
    expect(after.purchaseTotals).toEqual(before.purchaseTotals);
    expect(after.refundTotals).toEqual(before.refundTotals);
    expect(after.loyaltyConfirmations).toBe(before.loyaltyConfirmations + 1);
    expect(
      (await restaurantStats(w.db, f.merchantId)).recent.some(
        (x) => x.id === visit.result.confirmationId,
      ),
    ).toBe(true);
    expect((await restaurantStats(w.db, f.merchantId)).totalDrinks).toBe(
      statsBefore.totalDrinks + 1,
    );
    const data = {
      idempotencyKey: randomUUID(),
      reason: 'Discount applied by mistake; POS cancellation handled separately',
    };
    await expect(
      voidLoyaltyVisit(w.db, { id: masterId, restaurantId: b }, visit.result.confirmationId, data),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const reversed = await voidLoyaltyVisit(w.db, actor, visit.result.confirmationId, data);
    expect(reversed).toMatchObject({ qualifyingPurchases: 1, discountPct: 15, reversedPoints: 1 });
    expect(await voidLoyaltyVisit(w.db, actor, visit.result.confirmationId, data)).toEqual(
      reversed,
    );
    await expect(
      voidLoyaltyVisit(w.db, actor, visit.result.confirmationId, {
        ...data,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_ALREADY_VOIDED' });
    expect(await s.confirmations.findOne({ _id: visit.result.confirmationId })).toEqual(original);
    expect(await s.voids.countDocuments({ confirmationId: visit.result.confirmationId })).toBe(1);
    expect(await w.db.purchase.findUniqueOrThrow({ where: { id: purchase.purchaseId } })).toEqual(
      originalPurchase,
    );
    expect((await companyOverview(w.db, start, end)).purchaseTotals).toEqual(before.purchaseTotals);
    expect((await companyOverview(w.db, start, end)).loyaltyConfirmations).toBe(
      before.loyaltyConfirmations,
    );
    const final = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    expect(final).toMatchObject({
      token: pass.token,
      appleAuthToken: pass.appleAuthToken,
      googleObjectId: pass.googleObjectId,
      qualifyingPurchaseCount: 1,
    });
    expect(
      (await restaurantStats(w.db, f.merchantId)).recent.some(
        (x) => x.id === visit.result.confirmationId,
      ),
    ).toBe(false);
    expect(
      await w.db.auditEvent.count({
        where: { subjectId: visit.result.confirmationId, action: 'LOYALTY_CONFIRMATION_VOIDED' },
      }),
    ).toBe(1);
    const history = await app.inject({
      url: `/staff/purchases?confirmationId=${visit.result.confirmationId}`,
      headers: auth,
    });
    expect(history.statusCode).toBe(200);
    expect(history.body).toContain('Voided');
    expect(history.body).toContain('Refund or cancel any payment separately');
  });
});
