import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { hash } from 'bcryptjs';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { seedBillingAcceptance, billingFixturePassword } from '../../seed/billingAcceptance.js';
import {
  saveDraft,
  previewPublication,
  publishProgram,
  previewAssignment,
  assignProgram,
  archiveProgram,
  duplicateProgram,
  programDetail,
  programStore,
} from '../../src/programs/service.js';
import { enroll } from '../../src/db/enroll.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { lookupPass } from '../../src/db/drinks.js';
import { mongoContext, failNextMongoOperationForTests } from '../../src/db/mongo.js';
import { transitionReport, applyTransition } from '../../src/programs/migration.js';
import { changeAccountAccess } from '../../src/auth/accounts.js';
import { settingsFromRestaurant } from '../../src/db/cardDesign.js';
import { billingStore } from '../../src/billing/store.js';

const rules = [
  { name: 'Member', minPoints: 0, discountPct: 15, color: '#284638' },
  { name: 'Silver', minPoints: 2, discountPct: 20, color: '#667788' },
  { name: 'Gold', minPoints: 4, discountPct: 25, color: '#A57615' },
];
describe('reusable tier programs and two staff roles', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>,
    app: Awaited<ReturnType<typeof buildApp>>,
    f: Awaited<ReturnType<typeof seedBillingAcceptance>>,
    master: Awaited<ReturnType<typeof staffLogin>>,
    merchant: typeof master,
    other: typeof master;
  let a: string, b: string;
  const password = billingFixturePassword;
  beforeAll(async () => {
    w = await isolatedDatabase();
    f = await seedBillingAcceptance(w.db);
    a = f.merchants.find((m) => m.kind === 'paid')!.id;
    b = f.merchants.find((m) => m.kind === 'legacy')!.id;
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
    master = await staffLogin(app, f.platformAdmin, password);
    merchant = await staffLogin(app, 'billing-paid@example.test', password);
    other = await staffLogin(app, 'billing-legacy@example.test', password);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  async function create(name: string, tiers = rules) {
    const p = await saveDraft(w.db, f.platformAdminId, null, {
      name,
      description: 'Reusable rule fixture',
      tiers,
      expectedDraftRevision: 0,
    });
    const preview = await previewPublication(w.db, f.platformAdminId, p._id, {
      expectedDraftRevision: 1,
      expectedPublishedRevision: 0,
    });
    await publishProgram(w.db, f.platformAdminId, p._id, {
      expectedDraftRevision: 1,
      expectedPublishedRevision: 0,
      previewToken: preview.previewToken,
    });
    return p._id;
  }
  async function assign(programId: string, merchantIds: string[]) {
    const preview = await previewAssignment(w.db, f.platformAdminId, { programId, merchantIds });
    await assignProgram(w.db, f.platformAdminId, {
      programId,
      merchantIds,
      previewToken: preview.previewToken,
    });
    return preview;
  }
  async function purchase(id: string, token: string, quantity: number) {
    const item = await w.db.menuItem.findFirstOrThrow({
        where: { restaurantId: id, active: true, name: 'Coffee' },
      }),
      q = await quotePurchase(w.db, id, { token, items: [{ menuItemId: item.id, quantity }] });
    return confirmPurchase(
      w.db,
      { id: f.platformAdminId, restaurantId: id },
      {
        token,
        items: q.items,
        idempotencyKey: randomUUID(),
        expectedRevision: q.expectedRevision,
        expectedMenuRevision: q.expectedMenuRevision,
        expectedPoints: q.expectedPoints,
        expectedPassVersion: q.expectedPassVersion,
      },
    );
  }
  it('has two trusted login destinations, rejects role injection and external/unauthorized return paths', async () => {
    for (const [email, role, target] of [
      [f.platformAdmin, 'MASTER_ADMIN', '/platform'],
      ['billing-paid@example.test', 'MERCHANT', '/staff/stats'],
      ['billing-paid-cashier@example.test', 'MERCHANT', '/staff/stats'],
    ]) {
      const page = await app.inject('/staff/login'),
        csrfToken = page.body.match(/name="csrfToken" value="([^"]+)"/)![1],
        cookie = page.cookies.find((c) => c.name === 'fidelity_login_csrf')!;
      const result = await app.inject({
        method: 'POST',
        url: '/staff/login?returnTo=https://evil.example',
        headers: { cookie: `${cookie.name}=${cookie.value}` },
        payload: { email, password, csrfToken },
      });
      expect(result.statusCode).toBe(303);
      expect(result.headers.location).toBe(`${target}?lang=en`);
      expect((await w.db.staffUser.findUniqueOrThrow({ where: { email } })).role).toBe(role);
    }
    const page = await app.inject('/staff/login'),
      csrfToken = page.body.match(/name="csrfToken" value="([^"]+)"/)![1],
      cookie = page.cookies.find((c) => c.name === 'fidelity_login_csrf')!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/staff/login',
          headers: { cookie: `${cookie.name}=${cookie.value}` },
          payload: {
            email: 'billing-paid@example.test',
            password,
            csrfToken,
            role: 'MASTER_ADMIN',
          },
        })
      ).statusCode,
    ).toBe(400);
    const missing = await w.db.staffUser.create({
      data: {
        email: 'missing@role.test',
        name: 'Missing merchant',
        role: 'MERCHANT',
        passwordHash: await hash(password, 4),
      },
    });
    const form = await app.inject('/staff/login'),
      c = form.cookies.find((c) => c.name === 'fidelity_login_csrf')!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/staff/login',
          headers: { cookie: `${c.name}=${c.value}` },
          payload: {
            email: missing.email,
            password,
            csrfToken: form.body.match(/name="csrfToken" value="([^"]+)"/)![1],
          },
        })
      ).statusCode,
    ).toBe(403);
    const former = await staffLogin(app, 'billing-paid-cashier@example.test', password);
    expect((await app.inject({ url: '/staff/design', headers: former })).statusCode).toBe(200);
    const dashboard = await app.inject({ url: '/staff/stats', headers: merchant });
    expect(
      dashboard.body.match(/<nav class="workspace-nav"[\s\S]*?<\/nav>/)![0].match(/<a /g),
    ).toHaveLength(3);
    expect(dashboard.body).toContain('/staff/billing?lang=en');
  });
  it('allows own billing reads but rejects merchant billing mutations, grants, roles and foreign data', async () => {
    expect((await app.inject({ url: '/platform/loyalty', headers: master })).statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/staff/billing', headers: other })).json().restaurant.id,
    ).toBe(b);
    const detail = await app.inject({ url: '/api/staff/billing', headers: merchant });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      restaurant: { id: a },
      agreement: { currency: 'QAR', interval: 'MONTHLY', priceMinor: 10000 },
      service: { available: true },
    });
    expect((await app.inject({ url: '/staff/billing', headers: merchant })).statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/staff/billing/export', headers: merchant })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: `/api/staff/billing/${b}`, headers: merchant })).statusCode,
    ).toBe(404);
    for (const suffix of ['assign', 'payments', 'grants', 'cancel'])
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/platform/billing/merchants/${a}/${suffix}`,
            headers: merchant,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    for (const path of [
      '/api/platform/billing/plans',
      '/api/platform/programs',
      `/api/platform/accounts/${f.platformAdminId}/access`,
      `/api/platform/merchants/${b}/program`,
    ])
      expect(
        (await app.inject({ method: 'POST', url: path, headers: merchant, payload: {} }))
          .statusCode,
      ).toBe(403);
    expect(
      (await app.inject({ url: `/platform/merchants/${b}/customers`, headers: merchant }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: `/api/platform/merchants/${b}/billing/export`, headers: merchant }))
        .statusCode,
    ).toBe(403);
    const before = await billingStore(w.db).agreements.findOne({ _id: a });
    await expect(
      changeAccountAccess(
        w.db,
        (await w.db.staffUser.findUniqueOrThrow({ where: { email: 'billing-paid@example.test' } }))
          .id,
        f.platformAdminId,
        { role: 'MERCHANT', merchantId: a, disabled: false },
      ),
    ).rejects.toThrow();
    expect(await billingStore(w.db).agreements.findOne({ _id: a })).toEqual(before);
  });
  it('shares rules across two merchants without pooling progress or accepting another merchant card', async () => {
    const program = await create('Shared lifetime tiers');
    await assign(program, [a, b]);
    const pa = await enroll(w.db, a, 'Shared phone A', '+97455660001'),
      pb = await enroll(w.db, b, 'Shared phone B', '+97455660001');
    expect(pa.token).not.toBe(pb.token);
    expect(pa.customerId).not.toBe(pb.customerId);
    expect((await lookupPass(w.db, a, pa.token)).discountPct).toBe(15);
    const first = await purchase(a, pa.token, 5);
    expect(first.appliedDiscountPct).toBe(15);
    expect(first.points).toBe(1);
    await purchase(a, pa.token, 1);
    await purchase(b, pb.token, 3);
    expect((await lookupPass(w.db, a, pa.token)).points).toBe(2);
    expect((await lookupPass(w.db, b, pb.token)).points).toBe(1);
    await expect(lookupPass(w.db, b, pa.token)).rejects.toThrow();
    const source = (await programDetail(w.db, program)).revision!;
    const history = await w.db.purchase.findUniqueOrThrow({ where: { id: first.purchaseId } });
    expect(history.tierProgramId).toBe(program);
    expect(history.tierProgramRevision).toBe(1);
    expect(history.tierRulesSnapshot).toEqual(rules);
    const quoteItem = await w.db.menuItem.findFirstOrThrow({
        where: { restaurantId: a, active: true },
      }),
      quote = await quotePurchase(w.db, a, {
        token: pa.token,
        items: [{ menuItemId: quoteItem.id, quantity: 1 }],
      });
    await saveDraft(w.db, f.platformAdminId, program, {
      name: 'Shared revised',
      description: 'Reviewed revision',
      expectedDraftRevision: 1,
      tiers: rules.map((t, i) => (i ? { ...t, discountPct: t.discountPct + 2 } : t)),
    });
    expect((await lookupPass(w.db, a, pa.token)).discountPct).toBe(20);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: a } })).activeTierProgramRevision,
    ).toBe(1);
    const preview = await previewPublication(w.db, f.platformAdminId, program, {
      expectedDraftRevision: 2,
      expectedPublishedRevision: 1,
    });
    expect(preview.affected.map((m) => m.merchantId).sort()).toEqual([a, b].sort());
    expect(preview.affected.find((m) => m.merchantId === a)!.transitions).toContainEqual(
      expect.objectContaining({
        from: 'Silver',
        to: 'Silver',
        discountBefore: 20,
        discountAfter: 22,
      }),
    );
    const tag = await w.db.pass.findUniqueOrThrow({ where: { id: pa.id } });
    failNextMongoOperationForTests('walletDelivery.update');
    await expect(
      publishProgram(w.db, f.platformAdminId, program, {
        expectedDraftRevision: 2,
        expectedPublishedRevision: 1,
        previewToken: preview.previewToken,
      }),
    ).rejects.toThrow();
    expect((await programDetail(w.db, program)).program.publishedRevision).toBe(1);
    expect((await w.db.pass.findUniqueOrThrow({ where: { id: pa.id } })).updateTag).toBe(
      tag.updateTag,
    );
    const result = await publishProgram(w.db, f.platformAdminId, program, {
      expectedDraftRevision: 2,
      expectedPublishedRevision: 1,
      previewToken: preview.previewToken,
    });
    expect(result.affectedMerchants).toBe(2);
    expect((await lookupPass(w.db, a, pa.token)).discountPct).toBe(22);
    expect((await programDetail(w.db, program)).program.publishedRevision).toBe(2);
    expect(await programStore(w.db).revisions.findOne({ _id: `${program}:1` })).toEqual(source);
    expect(await w.db.purchase.findUniqueOrThrow({ where: { id: first.purchaseId } })).toEqual(
      history,
    );
    await expect(
      confirmPurchase(
        w.db,
        { id: f.platformAdminId, restaurantId: a },
        {
          token: pa.token,
          items: quote.items,
          idempotencyKey: randomUUID(),
          expectedRevision: quote.expectedRevision,
          expectedMenuRevision: quote.expectedMenuRevision,
          expectedPoints: quote.expectedPoints,
          expectedPassVersion: quote.expectedPassVersion,
        },
      ),
    ).rejects.toThrow('QUOTE_CHANGED');
    const next = await create('Single-merchant switch', [
      rules[0]!,
      { name: 'Premium', minPoints: 1, discountPct: 30, color: '#123456' },
    ]);
    const bBefore = await w.db.pass.findUniqueOrThrow({ where: { id: pb.id } });
    const switchPreview = await assign(next, [a]);
    expect(switchPreview.affected).toHaveLength(1);
    expect((await lookupPass(w.db, a, pa.token)).discountPct).toBe(30);
    expect((await lookupPass(w.db, a, pa.token)).points).toBe(2);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pb.id } })).toEqual(bBefore);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: b } })).activeTierProgramId,
    ).toBe(program);
    const aAfter = await w.db.pass.findUniqueOrThrow({ where: { id: pa.id } });
    expect(aAfter.token).toBe(pa.token);
    expect(aAfter.appleAuthToken).toBe(pa.appleAuthToken);
    expect(aAfter.googleObjectId).toBe(pa.googleObjectId);
    await expect(archiveProgram(w.db, f.platformAdminId, program, 2)).rejects.toThrow();
    await assign(next, [b]);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pa.id } })).toEqual(aAfter);
    await archiveProgram(w.db, f.platformAdminId, program, 2);
    expect((await programDetail(w.db, program)).program.status).toBe('ARCHIVED');
    await expect(archiveProgram(w.db, f.platformAdminId, next, 1)).rejects.toThrow();
    const copy = await duplicateProgram(w.db, f.platformAdminId, next);
    expect(copy).toMatchObject({
      status: 'DRAFT',
      publishedRevision: 0,
      tiers: [rules[0], { name: 'Premium', minPoints: 1, discountPct: 30, color: '#123456' }],
    });
    expect((await programDetail(w.db, copy._id)).merchants).toHaveLength(0);
    const settings = settingsFromRestaurant(
      await w.db.restaurant.findUniqueOrThrow({ where: { id: a }, include: { tiers: true } }),
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers: merchant,
          payload: { ...settings, cardTagline: 'Merchant branding survives shared rules' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: a } })).activeTierProgramId,
    ).toBe(next);
  });
  it('invalidates sessions on role/ownership changes and disabling without altering billing entitlement', async () => {
    const user = await w.db.staffUser.create({
        data: {
          name: 'Movable user',
          email: 'move@roles.test',
          passwordHash: await hash(password, 4),
          role: 'MERCHANT',
          restaurantId: a,
        },
      }),
      old = await staffLogin(app, user.email, password, '192.0.2.10');
    await changeAccountAccess(w.db, f.platformAdminId, user.id, {
      role: 'MERCHANT',
      merchantId: b,
      disabled: false,
    });
    expect((await app.inject({ url: '/api/staff/billing', headers: old })).statusCode).toBe(401);
    const current = await staffLogin(app, user.email, password, '192.0.2.11');
    expect(
      (await app.inject({ url: '/api/staff/billing', headers: current })).json().restaurant.id,
    ).toBe(b);
    await changeAccountAccess(w.db, f.platformAdminId, user.id, {
      role: 'MASTER_ADMIN',
      merchantId: '',
      disabled: false,
    });
    expect((await app.inject({ url: '/platform', headers: current })).statusCode).toBe(303);
    const promoted = await staffLogin(app, user.email, password, '192.0.2.12');
    expect((await app.inject({ url: '/platform', headers: promoted })).statusCode).toBe(200);
    await changeAccountAccess(w.db, f.platformAdminId, user.id, {
      role: 'MASTER_ADMIN',
      merchantId: '',
      disabled: true,
    });
    expect((await app.inject({ url: '/platform', headers: promoted })).statusCode).toBe(303);
    expect((await billingStore(w.db).agreements.findOne({ _id: a }))!.priceMinor).toBe(10000);
  });
});

it('reports invalid legacy assignments, preserves history and hashes, and safely reruns the actual transition CLI', async () => {
  const w = await isolatedDatabase();
  try {
    const f = await seedBillingAcceptance(w.db),
      { database } = mongoContext(w.db),
      merchants = f.merchants.map((m) => m.id);
    await database
      .collection('Restaurant')
      .updateMany({}, { $unset: { activeTierProgramId: '', activeTierProgramRevision: '' } });
    await database.collection('TierProgram').deleteMany({});
    await database.collection('TierProgramRevision').deleteMany({});
    await database
      .collection('StaffUser')
      .updateOne({ id: f.platformAdminId }, { $set: { role: 'SUPER_ADMIN' } });
    await database
      .collection('StaffUser')
      .updateMany({ email: { $regex: '-cashier@' } }, { $set: { role: 'OPERATOR' } });
    await database
      .collection('StaffUser')
      .updateMany({ role: 'MERCHANT' }, { $set: { role: 'RESTAURANT_ADMIN' } });
    const legacy = await w.db.loyaltyProgram.create({
      data: {
        restaurantId: merchants[0]!,
        revision: 17,
        mode: 'SPEND',
        pointsPerCurrency: 1,
        rewardCostMilli: 5000n,
        rewardValueMinor: 200,
        rewardItemId: null,
      },
    });
    await w.db.restaurant.update({
      where: { id: merchants[0] },
      data: { currentLoyaltyProgramId: legacy.id },
    });
    const accounts = await database.collection('StaffUser').find({}).toArray();
    for (const user of accounts)
      await w.db.staffSession.create({
        data: {
          staffUserId: user.id,
          tokenHash: randomUUID(),
          expiresAt: new Date(Date.now() + 3600000),
        },
      });
    await database.collection('StaffInvitation').insertOne({
      id: randomUUID(),
      restaurantId: merchants[0],
      role: 'OPERATOR',
      tokenHash: randomUUID(),
      email: 'legacy-invite@test.test',
      name: 'Legacy invitation',
      expiresAt: new Date(Date.now() + 3600000),
      createdAt: new Date(),
      acceptedAt: null,
      revokedAt: null,
    });
    const invalidId = randomUUID();
    await database.collection('StaffUser').insertOne({
      id: invalidId,
      email: 'invalid@test.test',
      name: 'Invalid',
      passwordHash: 'preserved',
      role: 'OPERATOR',
      restaurantId: null,
      disabled: false,
    });
    expect((await transitionReport(w.db)).staff.find((s) => s.id === invalidId)!.issue).toBe(
      'INVALID_MERCHANT_ASSIGNMENT',
    );
    await expect(applyTransition(w.db, f.platformAdminId)).rejects.toThrow(
      'RESOLVE_MIGRATION_REPORT_ISSUES',
    );
    expect((await database.collection('StaffUser').findOne({ id: f.platformAdminId }))!.role).toBe(
      'SUPER_ADMIN',
    );
    await database
      .collection('StaffUser')
      .updateOne({ id: invalidId }, { $set: { restaurantId: merchants[0] } });
    const passes = await w.db.pass.findMany({ orderBy: { id: 'asc' } }),
      history = await w.db.auditEvent.count(),
      report = await transitionReport(w.db);
    expect(report.issues).toBe(0);
    expect(report.programs.filter((p) => p.change)).toHaveLength(3);
    const run = (args: string[]) =>
      promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', 'scripts/migrate-programs-roles.ts', ...args],
        { env: { ...process.env, NODE_ENV: 'test', MONGODB_URI: w.url }, timeout: 30000 },
      );
    const dry = JSON.parse((await run(['--dry-run'])).stdout);
    expect(dry.programs).toHaveLength(3);
    expect(await w.db.auditEvent.count()).toBe(history);
    await expect(
      run(['--apply', `--actor=${f.platformAdminId}`, '--confirm-database=wrong']),
    ).rejects.toThrow();
    const args = [
      '--apply',
      `--actor=${f.platformAdminId}`,
      `--confirm-database=${new URL(w.url).pathname.slice(1)}`,
    ];
    expect(JSON.parse((await run(args)).stdout)).toMatchObject({
      changedStaff: accounts.length + 1,
      createdPrograms: 3,
      changedInvitations: 1,
    });
    expect(JSON.parse((await run(args)).stdout)).toMatchObject({
      changedStaff: 0,
      createdPrograms: 0,
      changedInvitations: 0,
    });
    expect(await w.db.staffSession.count()).toBe(0);
    for (const original of accounts) {
      const next = await database.collection('StaffUser').findOne({ id: original.id });
      expect(next!.passwordHash).toBe(original.passwordHash);
      expect(next!.restaurantId).toBe(original.restaurantId);
      expect(next!.role).toBe(original.role === 'SUPER_ADMIN' ? 'MASTER_ADMIN' : 'MERCHANT');
    }
    expect(await w.db.pass.findMany({ orderBy: { id: 'asc' } })).toEqual(passes);
    expect(await w.db.loyaltyProgram.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(
      legacy,
    );
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: merchants[0] } }))
        .currentLoyaltyProgramId,
    ).toBe(legacy.id);
    const programs = await programStore(w.db).programs.find({}).toArray();
    expect(new Set(programs.map((p) => p._id)).size).toBe(3);
    for (const merchant of await w.db.restaurant.findMany())
      expect(programs.find((p) => p._id === merchant.activeTierProgramId)!.sourceMerchantId).toBe(
        merchant.id,
      );
  } finally {
    await w.cleanup();
  }
}, 60000);
