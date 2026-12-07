import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedBillingAcceptance, billingFixturePassword } from '../../seed/billingAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { billingStore } from '../../src/billing/store.js';

it('records externally paid coverage with preview/recovery, renews, corrects, cancels and shows read-only Arabic merchant billing', async () => {
  const w = await isolatedDatabase();
  const fixtures = await seedBillingAcceptance(w.db);
  const app = await buildApp({
    db: w.db,
    config: loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: w.url,
      WALLET_MOCK: 'true',
      STRIP_CACHE_DIR: w.cacheDir,
      LOG_LEVEL: 'silent',
    }),
  });
  const browser = await chromium.launch({ headless: true });
  await mkdir('.cache/billing', { recursive: true });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      merchant = fixtures.merchants.find((row) => row.kind === 'unpaid')!,
      store = billingStore(w.db);
    const context = await browser.newContext({ viewport: { width: 390, height: 1000 } }),
      page = await context.newPage(),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/staff/login`);
    await page.locator('#email').fill(fixtures.platformAdmin);
    await page.locator('#password').fill(billingFixturePassword);
    await Promise.all([
      page.waitForURL('**/platform?lang=en'),
      page.locator('form button[type=submit]').click(),
    ]);
    await page.locator('.workspace-nav a[href^="/platform/subscriptions"]').click();
    const paid = fixtures.merchants.find((row) => row.kind === 'paid')!;
    await page.goto(`${origin}/platform/subscriptions/${paid.id}`);
    const paidForm = page.locator(
      `form[action="/api/platform/billing/merchants/${paid.id}/payments"]`,
    );
    const paidAgreement = (await store.agreements.findOne({ _id: paid.id }))!;
    expect(new Date(`${await paidForm.locator('[name=coverageStart]').inputValue()}Z`)).toEqual(
      paidAgreement.paidThrough,
    );
    await paidForm.locator('button[type=submit]').click();
    await paidForm.locator('.billing-confirm').waitFor({ state: 'visible' });
    expect(await store.payments.countDocuments({ merchantId: paid.id })).toBe(1);
    await page.goto(`${origin}/platform/subscriptions`);
    await page.locator(`a[href^="/platform/subscriptions/${merchant.id}"]`).click();
    const path = `/api/platform/billing/merchants/${merchant.id}/payments`;
    const form = () => page.locator(`form[action="${path}"]`);
    await form().locator('[name=externalReference]').fill('TEST-BROWSER-RECEIPT');
    await form().locator('button[type=submit]').click();
    await form().locator('.billing-confirm').waitFor({ state: 'visible' });
    expect(await store.payments.countDocuments({ merchantId: merchant.id })).toBe(0);
    let lose = true;
    await page.route(`**${path}?*`, async (route) => {
      if (lose) {
        lose = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('connectionfailed');
      } else await route.continue();
    });
    await form().locator('.billing-confirm').click();
    await expect
      .poll(() => form().locator('.billing-result').textContent())
      .toContain('Request outcome unknown');
    await page.reload();
    expect(await form().locator('.billing-confirm').textContent()).toContain('Retry');
    await Promise.all([page.waitForNavigation(), form().locator('.billing-confirm').click()]);
    expect(await store.payments.countDocuments({ merchantId: merchant.id })).toBe(1);
    expect(await page.locator('body').textContent()).toContain('Paid service');
    const original = (await store.payments.findOne({ merchantId: merchant.id }))!;
    await form().locator('[name=externalReference]').fill('TEST-BROWSER-RENEWAL');
    await form().locator('button[type=submit]').click();
    await form().locator('.billing-confirm').waitFor({ state: 'visible' });
    expect(await form().locator('.billing-result').textContent()).toContain('UTC');
    await Promise.all([page.waitForNavigation(), form().locator('.billing-confirm').click()]);
    const renewal = (await store.payments.findOne({
      merchantId: merchant.id,
      externalReference: 'TEST-BROWSER-RENEWAL',
    }))!;
    expect(renewal.coverageStart).toEqual(original.coverageEnd);
    expect(renewal.coverageEnd > original.coverageEnd).toBe(true);
    const correction = page.locator(`form[action$="/${renewal._id}/correct"]`);
    await correction
      .locator('xpath=..')
      .evaluate((node) => ((node as HTMLDetailsElement).open = true));
    await correction.locator('[name=notes]').fill('Corrected TEST receipt note');
    await correction.locator('[name=reason]').fill('TEST correction of receipt notes');
    await correction.locator('button[type=submit]').click();
    await correction.locator('.billing-confirm').waitFor({ state: 'visible' });
    await Promise.all([page.waitForNavigation(), correction.locator('.billing-confirm').click()]);
    expect(await store.payments.countDocuments({ merchantId: merchant.id })).toBe(3);
    expect(await store.payments.findOne({ _id: renewal._id })).toEqual(renewal);
    expect(
      await store.reversals.countDocuments({ merchantId: merchant.id, paymentId: renewal._id }),
    ).toBe(1);
    const cancel = page.locator('form[action$="/cancel"]');
    await cancel.locator('[name=reason]').fill('TEST requested end of coverage');
    await Promise.all([page.waitForNavigation(), cancel.locator('button[type=submit]').click()]);
    expect((await store.agreements.findOne({ _id: merchant.id }))?.cancelAtPeriodEnd).toBe(true);
    expect((await store.agreements.findOne({ _id: merchant.id }))?.graceDeadline).toBeNull();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({ path: '.cache/billing/platform-merchant-390.png', fullPage: true });
    const ownerContext = await browser.newContext({ viewport: { width: 320, height: 1000 } }),
      owner = await ownerContext.newPage();
    await owner.goto(`${origin}/staff/login`);
    await owner.locator('#email').fill(merchant.admin);
    await owner.locator('#password').fill(billingFixturePassword);
    await Promise.all([
      owner.waitForURL('**/staff/stats?lang=en'),
      owner.locator('form button[type=submit]').click(),
    ]);
    await owner.goto(`${origin}/staff/billing?lang=ar`);
    expect(await owner.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await owner.locator('[data-billing-form]').count()).toBe(0);
    expect(await owner.locator('body').textContent()).toContain('تواصل مع المنصة');
    expect(
      await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await owner.screenshot({ path: '.cache/billing/merchant-ar-320.png', fullPage: true });
    await owner.goto(`${origin}/staff/loyalty`);
    expect(await owner.locator('#tier-form').count()).toBe(0);
    await owner.goto(`${origin}/staff/design`);
    expect(await owner.locator('#designer-form').count()).toBe(1);
    expect(errors).toEqual([]);
    const counts = {
      payments: await store.payments.countDocuments({}),
      grants: await store.grants.countDocuments({}),
    };
    expect(await seedBillingAcceptance(w.db)).toEqual(fixtures);
    expect({
      payments: await store.payments.countDocuments({}),
      grants: await store.grants.countDocuments({}),
    }).toEqual(counts);
    await ownerContext.close();
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
