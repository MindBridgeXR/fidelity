import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { staffLogin } from '../helpers/staff-login.js';
import { seedBillingAcceptance, billingFixturePassword } from '../../seed/billingAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { settingsFromRestaurant } from '../../src/db/cardDesign.js';
import { companyOverview, collection } from '../../src/platform/data.js';
import { publishMenu } from '../../src/db/menu.js';
import { enroll } from '../../src/db/enroll.js';
import { quotePurchase, confirmPurchase } from '../../src/db/purchases.js';
import { quoteRefund, refundPurchase } from '../../src/db/refunds.js';

describe('consolidated company administration and explicit merchant scopes', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>,
    app: Awaited<ReturnType<typeof buildApp>>,
    fixtures: Awaited<ReturnType<typeof seedBillingAcceptance>>,
    superAuth: Awaited<ReturnType<typeof staffLogin>>,
    owner: typeof superAuth,
    operator: typeof superAuth;
  let paid: string, legacy: string;
  const password = billingFixturePassword;
  async function scoped(id: string, path = 'menu') {
    const page = await app.inject({ url: `/platform/merchants/${id}/${path}`, headers: superAuth });
    expect(page.statusCode).toBe(200);
    const config = JSON.parse(
      page.body
        .match(/data-v2-config="([^"]+)"/)![1]!
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&'),
    );
    return { ...superAuth, 'x-csrf-token': config.csrfToken as string };
  }
  beforeAll(async () => {
    w = await isolatedDatabase();
    fixtures = await seedBillingAcceptance(w.db);
    paid = fixtures.merchants.find((m) => m.kind === 'paid')!.id;
    legacy = fixtures.merchants.find((m) => m.kind === 'legacy')!.id;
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
    superAuth = await staffLogin(app, fixtures.platformAdmin, password);
    owner = await staffLogin(app, 'billing-paid@example.test', password);
    operator = await staffLogin(app, 'billing-paid-cashier@example.test', password);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  it('lands every merchant role on its dashboard and restricts all master pages and APIs', async () => {
    for (const [email, target] of [
      [fixtures.platformAdmin, '/platform'],
      ['billing-paid@example.test', '/staff/stats'],
      ['billing-paid-cashier@example.test', '/staff/stats'],
    ]) {
      const form = await app.inject('/staff/login');
      const csrfToken = form.body.match(/name="csrfToken" value="([^"]+)"/)![1];
      const c = form.cookies.find((c) => c.name === 'fidelity_login_csrf')!;
      const result = await app.inject({
        method: 'POST',
        url: '/staff/login',
        headers: { cookie: `${c.name}=${c.value}` },
        payload: { email, password, csrfToken },
      });
      expect(result.headers.location).toBe(`${target}?lang=en`);
    }
    for (const path of [
      '/platform',
      '/platform/merchants',
      '/platform/end-users',
      '/platform/loyalty',
      '/platform/subscriptions',
      '/platform/purchases',
      '/platform/staff',
      '/platform/wallets',
      '/platform/audit',
      `/platform/merchants/${paid}/menu`,
    ]) {
      expect((await app.inject({ url: path, headers: superAuth })).statusCode).toBe(200);
      for (const headers of [owner, operator])
        expect((await app.inject({ url: path, headers })).statusCode).toBe(403);
    }
    const dashboard = await app.inject({ url: '/staff/stats', headers: operator });
    expect(dashboard.statusCode).toBe(200);
    const nav = dashboard.body.match(/<nav class="workspace-nav"[^>]*>([\s\S]*?)<\/nav>/)![1];
    expect(nav).toContain('/staff/stats');
    expect(nav).toContain('/staff/scan');
    expect(nav).not.toContain('/staff/design');
    expect(nav).not.toContain('billing');
  });
  it('edits merchant branding but rejects rule changes, operators, menu/staff mutations and foreign scope', async () => {
    const merchant = await w.db.restaurant.findUniqueOrThrow({
        where: { id: paid },
        include: { tiers: true },
      }),
      settings = settingsFromRestaurant(merchant);
    const payload = { ...settings, cardTagline: 'Merchant owned design' };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers: owner,
          payload,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      await w.db.auditEvent.count({
        where: { restaurantId: paid, action: 'CARD_DESIGN_PUBLISHED' },
      }),
    ).toBeGreaterThan(0);
    const current = settingsFromRestaurant(
      await w.db.restaurant.findUniqueOrThrow({ where: { id: paid }, include: { tiers: true } }),
    );
    const changed = {
      ...current,
      tiers: current.tiers.map((t, i) => (i ? { ...t, discountPct: t.discountPct + 1 } : t)),
    };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers: owner,
          payload: changed,
        })
      ).statusCode,
    ).toBe(403);
    for (const url of ['/api/staff/tiers', '/api/staff/menu', '/api/staff/invitations'])
      expect(
        (await app.inject({ method: 'POST', url, headers: owner, payload: {} })).statusCode,
      ).toBe(403);
    expect((await app.inject({ url: '/staff/design', headers: operator })).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers: operator,
          payload: current,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: `/api/staff/billing/${legacy}`, headers: owner })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: `/api/platform/merchants/${legacy}/billing/export`,
          headers: owner,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: `/platform/merchants/${legacy}/customers/export`, headers: owner }))
        .statusCode,
    ).not.toBe(200);
  });
  it('targets two open merchant tabs independently, binds CSRF scope and preserves legacy GET navigation safely', async () => {
    const a = await scoped(paid),
      b = await scoped(legacy);
    const body = (name: string) => ({
      name,
      timeZone: 'UTC',
      defaultCountry: 'QA',
      reason: 'Scoped administration test',
    });
    const requests = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/platform/merchants/${paid}/profile`,
        headers: a,
        payload: body('Paid tab A'),
      }),
      app.inject({
        method: 'POST',
        url: `/api/platform/merchants/${legacy}/profile`,
        headers: b,
        payload: body('Legacy tab B'),
      }),
    ]);
    expect(requests.map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: paid } })).name).toBe(
      'Paid tab A',
    );
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: legacy } })).name).toBe(
      'Legacy tab B',
    );
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/platform/merchants/${legacy}/profile`,
          headers: a,
          payload: body('Wrong tab'),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/menu',
          headers: superAuth,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    const old = await app.inject({ url: '/staff/menu', headers: superAuth });
    expect(old.statusCode).toBe(303);
    expect(old.headers.location).toContain('/platform/merchants');
    const open = await app.inject({
      method: 'POST',
      url: `/api/platform/merchants/${paid}/open`,
      headers: superAuth,
      payload: {},
    });
    expect(open.json().redirect).toContain(`/platform/merchants/${paid}`);
    const session = await w.db.staffSession.findFirst({
      where: { staffUserId: fixtures.platformAdminId },
    });
    expect(session?.restaurantContextId ?? null).toBeNull();
    expect(
      await w.db.auditEvent.count({
        where: {
          actorId: fixtures.platformAdminId,
          restaurantId: paid,
          action: 'MERCHANT_PROFILE_UPDATED',
        },
      }),
    ).toBe(1);
    const detail = await collection(w.db, 'PlatformAuditDetail').findOne({ merchantId: paid });
    expect(detail).toMatchObject({
      actorId: fixtures.platformAdminId,
      reason: 'Scoped administration test',
      after: { name: 'Paid tab A' },
    });
    expect(
      (await app.inject({ url: '/platform/audit?q=MERCHANT_PROFILE_UPDATED', headers: superAuth }))
        .body,
    ).toContain('Scoped administration test');
  });
  it('paginates/searches merchant memberships without merging phone numbers or leaking bearer credentials', async () => {
    const cards = [];
    for (let i = 0; i < 27; i++)
      cards.push(
        await enroll(w.db, legacy, `Directory member ${i}`, `+97455${String(110000 + i)}`),
      );
    const duplicate = await enroll(w.db, paid, 'Same phone different merchant', '+97455110000');
    const all = await app.inject({ url: '/platform/end-users?q=Directory', headers: superAuth });
    expect(all.statusCode).toBe(200);
    expect((all.body.match(/class="v2-panel master-record"/g) ?? []).length).toBe(25);
    expect(all.body).toContain('offset=25');
    const second = await app.inject({
      url: '/platform/end-users?q=Directory&offset=25',
      headers: superAuth,
    });
    expect((second.body.match(/class="v2-panel master-record"/g) ?? []).length).toBe(2);
    for (const card of cards) expect(all.body).not.toContain(card.token);
    expect(all.body).not.toContain(duplicate.token);
    const namedFilter = await app.inject({
      url: '/platform/end-users?q=Same%20phone&merchantQ=Paid%20tab%20A',
      headers: superAuth,
    });
    expect((namedFilter.body.match(/class="v2-panel master-record"/g) ?? []).length).toBe(1);
    expect(namedFilter.body).toContain('Same phone different merchant');
    expect(all.body).not.toContain('appleAuthToken');
    expect(await w.db.customer.count({ where: { phoneE164: '+97455110000' } })).toBe(2);
    const detail = await app.inject({
      url: `/platform/merchants/${legacy}/customers/${cards[0]!.customerId}`,
      headers: superAuth,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain('Qualifying purchases');
    expect(detail.body).not.toContain(cards[0]!.token);
    expect(
      (
        await app.inject({
          url: `/platform/merchants/${paid}/customers/${cards[0]!.customerId}`,
          headers: superAuth,
        })
      ).statusCode,
    ).toBe(404);
    const exportResult = await app.inject({
      url: `/api/platform/merchants/${legacy}/customers/export`,
      headers: await scoped(legacy),
    });
    expect(exportResult.statusCode).toBe(200);
    expect(exportResult.body).not.toContain(cards[0]!.token);
  });
  it('shows authoritative overview counts with separate purchase/refund currency totals and date bounds', async () => {
    const tunisian = await seedRestaurant(w.db, {
      slug: 'master-tnd',
      name: 'Tunisian merchant',
      tiers: [{ name: 'Starter', minPoints: 0, discountPct: 15, color: '#284638' }],
    });
    await publishMenu(w.db, fixtures.platformAdminId, tunisian.id, {
      revision: 0,
      currency: 'TND',
      items: [{ name: 'Coffee', category: 'Drinks', variant: '', price: '10.000' }],
    });
    for (const id of [paid, tunisian.id]) {
      const token = (await enroll(w.db, id, 'Overview member', '+97455990001')).token;
      const item = await w.db.menuItem.findFirstOrThrow({
        where: { restaurantId: id, active: true },
      });
      const quote = await quotePurchase(w.db, id, {
        token,
        items: [{ menuItemId: item.id, quantity: 1 }],
      });
      const result = await confirmPurchase(
        w.db,
        { id: fixtures.platformAdminId, restaurantId: id },
        {
          token,
          items: quote.items,
          idempotencyKey: randomUUID(),
          expectedRevision: quote.expectedRevision,
          expectedMenuRevision: quote.expectedMenuRevision,
          expectedPoints: quote.expectedPoints,
          expectedPassVersion: quote.expectedPassVersion,
        },
      );
      const saved = await w.db.purchase.findFirstOrThrow({
        where: { id: result.purchaseId },
        include: { lines: true },
      });
      const lines = [{ purchaseLineId: saved.lines[0]!.id, quantity: 1 }];
      const refund = await quoteRefund(w.db, id, saved.id, { lines });
      await refundPurchase(w.db, { id: fixtures.platformAdminId, restaurantId: id }, saved.id, {
        lines,
        idempotencyKey: randomUUID(),
        reason: 'Overview refund test',
        expectedRefundCount: refund.expectedRefundCount,
      });
    }
    const now = new Date(),
      start = new Date(now.getTime() - 86400000),
      end = new Date(now.getTime() + 86400000),
      data = await companyOverview(w.db, start, end);
    expect(data.merchants).toBe(4);
    expect(data.operational).toBe(4);
    expect(data.memberships).toBe(await w.db.customer.count());
    expect(data.purchaseTotals.map((x) => x._id)).toEqual(['QAR', 'TND']);
    expect(data.refundTotals.map((x) => x._id)).toEqual(['QAR', 'TND']);
    expect(data.purchaseTotals.find((x) => x._id === 'QAR')!.totalMinor).toBe(3400);
    expect(data.refundTotals.find((x) => x._id === 'TND')!.totalMinor).toBe(8500);
    expect(
      (await companyOverview(w.db, new Date('2000-01-01'), new Date('2000-02-01'))).purchaseTotals,
    ).toEqual([]);
    const page = await app.inject({ url: '/platform', headers: superAuth });
    expect(page.body).toContain('not unique people');
    expect(page.body).toContain('QAR');
    expect(page.body).toContain('TND');
    expect(
      (await app.inject({ url: '/platform?start=2026-11-24&end=2026-11-20', headers: superAuth }))
        .statusCode,
    ).toBe(400);
    const merchantFilter = await app.inject({
      url: `/platform/purchases?merchantId=${tunisian.id}&kind=refunds`,
      headers: superAuth,
    });
    expect(merchantFilter.statusCode).toBe(200);
    expect(merchantFilter.body).toContain('TND');
    expect(merchantFilter.body).not.toContain('QAR');
  });
  it('downloads a merchant enrollment QR and audits wallet retry with actual actor and scope', async () => {
    const qr = await app.inject({
      url: `/platform/merchants/${paid}/enrollment-qr.png`,
      headers: superAuth,
    });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers['content-type']).toContain('image/png');
    const job = await w.db.walletDelivery.findFirstOrThrow({
      where: { pass: { customer: { restaurantId: paid } } },
    });
    await w.db.walletDelivery.update({ where: { id: job.id }, data: { status: 'FAILED' } });
    const a = await scoped(paid),
      b = await scoped(legacy);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/platform/merchants/${legacy}/wallets/${job.id}/retry`,
          headers: b,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/platform/merchants/${paid}/wallets/${job.id}/retry`,
          headers: a,
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    expect(
      await w.db.auditEvent.count({
        where: {
          actorId: fixtures.platformAdminId,
          restaurantId: paid,
          action: 'WALLET_DELIVERY_RETRIED',
          subjectId: job.id,
        },
      }),
    ).toBe(1);
    expect(await collection(w.db, 'StaffUser').countDocuments({ role: 'MASTER_ADMIN' })).toBe(1);
    const logoutAuth = await staffLogin(app, fixtures.platformAdmin, password);
    const page = await app.inject({ url: `/platform/merchants/${paid}/menu`, headers: logoutAuth });
    const csrfToken = page.body.match(/name="csrfToken" value="([^"]+)"/)![1];
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/staff/logout',
          headers: logoutAuth,
          payload: { csrfToken },
        })
      ).statusCode,
    ).toBe(303);
    expect((await app.inject({ url: '/platform', headers: logoutAuth })).statusCode).toBe(303);
  });
});
