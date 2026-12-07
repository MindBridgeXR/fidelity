import { it, expect } from 'vitest';
import { chromium, type Page } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedBillingAcceptance, billingFixturePassword } from '../../seed/billingAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';

it('navigates company administration, safely manages two merchant tabs, and publishes merchant branding in EN/AR layouts', async () => {
  const w = await isolatedDatabase(),
    fixtures = await seedBillingAcceptance(w.db);
  const app = await buildApp({
    db: w.db,
    config: loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: w.url,
      WALLET_MOCK: 'true',
      LOG_LEVEL: 'silent',
      STRIP_CACHE_DIR: w.cacheDir,
    }),
  });
  const browser = await chromium.launch({ headless: true });
  await mkdir('.cache/master', { recursive: true });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } }),
      a = await ctx.newPage(),
      errors: string[] = [];
    const paid = fixtures.merchants.find((m) => m.kind === 'paid')!,
      legacy = fixtures.merchants.find((m) => m.kind === 'legacy')!;
    const login = async (page: Page, email: string) => {
      await page.goto(`${origin}/staff/login`);
      await page.locator('#email').fill(email);
      await page.locator('#password').fill(billingFixturePassword);
      await Promise.all([
        page.waitForURL((url) => url.pathname !== '/staff/login'),
        page.locator('form button[type=submit]').click(),
      ]);
    };
    a.on('pageerror', (e) => errors.push(e.message));
    await login(a, fixtures.platformAdmin);
    expect(new URL(a.url()).pathname).toBe('/platform');
    expect(await a.locator('.workspace-nav a').count()).toBe(9);
    await a.screenshot({ path: '.cache/master/overview-1440.png', fullPage: true });
    for (const path of [
      '/platform/merchants',
      '/platform/end-users',
      '/platform/loyalty',
      '/platform/subscriptions',
      '/platform/purchases',
      '/platform/staff',
      '/platform/wallets',
      '/platform/audit',
    ]) {
      await a.locator(`.workspace-nav a[href^="${path}?"]`).click();
      expect(new URL(a.url()).pathname).toBe(path);
    }
    await a.goto(`${origin}/platform/merchants/${paid.id}`);
    const b = await ctx.newPage();
    await b.goto(`${origin}/platform/merchants/${legacy.id}`);
    for (const [page, name] of [
      [a, 'Master tab one'],
      [b, 'Master tab two'],
    ] as const) {
      const form = page.locator('form[action$="/profile"]');
      await form.locator('[name=name]').fill(name);
      await form.locator('[name=reason]').fill('Browser multi-tab targeting check');
    }
    await Promise.all([
      a.waitForNavigation(),
      a.locator('form[action$="/profile"] button').click(),
    ]);
    await Promise.all([
      b.waitForNavigation(),
      b.locator('form[action$="/profile"] button').click(),
    ]);
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: paid.id } })).name).toBe(
      'Master tab one',
    );
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: legacy.id } })).name).toBe(
      'Master tab two',
    );
    await a.locator(`.merchant-context a[href*="/${paid.id}/menu?"]`).click();
    expect(await a.locator('#menu-editor').count()).toBe(1);
    await a.locator('#menu-rows [data-field=price]').first().fill('41.00');
    await Promise.all([
      a.waitForNavigation(),
      a.locator('#menu-editor button[type=submit]').click(),
    ]);
    expect(
      (
        await w.db.menuItem.findFirstOrThrow({
          where: { restaurantId: paid.id, active: true, name: 'Coffee' },
        })
      ).priceMinor,
    ).toBe(4100);
    await a.locator(`.merchant-context a[href*="/${paid.id}/loyalty?"]`).click();
    await a.locator('#tier-rows [data-field=discountPct]').nth(1).fill('21');
    await a.locator('#tier-submit').click();
    await a.locator('#tier-review').waitFor({ state: 'visible' });
    await a.locator('#tier-submit').click();
    await expect
      .poll(() => a.locator('#tier-feedback').textContent(), { timeout: 15000 })
      .toContain('Tiers published');
    expect(
      (await w.db.tier.findFirstOrThrow({ where: { restaurantId: paid.id, minPoints: 2 } }))
        .discountPct,
    ).toBe(21);
    await a.setViewportSize({ width: 390, height: 1000 });
    await a.goto(`${origin}/platform`);
    expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await a.screenshot({ path: '.cache/master/overview-390.png', fullPage: true });
    await a.setViewportSize({ width: 320, height: 920 });
    await a.goto(`${origin}/platform/merchants/${paid.id}?lang=ar`);
    expect(await a.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await a.screenshot({ path: '.cache/master/merchant-ar-320.png', fullPage: true });
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 1000 } }),
      owner = await ownerContext.newPage();
    owner.on('pageerror', (e) => errors.push(e.message));
    await login(owner, 'billing-paid@example.test');
    expect(new URL(owner.url()).pathname).toBe('/staff/stats');
    expect(await owner.locator('.workspace-nav a').count()).toBe(3);
    await owner.locator('.workspace-nav a[href^="/staff/design?"]').click();
    await owner.locator('#card-tagline').fill('Published by the merchant');
    await owner.locator('#next-step').click();
    await owner.locator('#next-step').click();
    await owner.locator('#publish-design').click();
    await expect
      .poll(() => owner.locator('#designer-feedback').textContent(), { timeout: 15000 })
      .toContain('published');
    expect((await w.db.restaurant.findUniqueOrThrow({ where: { id: paid.id } })).cardTagline).toBe(
      'Published by the merchant',
    );
    expect(
      (await w.db.tier.findFirstOrThrow({ where: { restaurantId: paid.id, minPoints: 2 } }))
        .discountPct,
    ).toBe(21);
    await owner.screenshot({ path: '.cache/master/merchant-designer-390.png', fullPage: true });
    const operator = await (await browser.newContext()).newPage();
    await login(operator, 'billing-paid-cashier@example.test');
    expect(new URL(operator.url()).pathname).toBe('/staff/stats');
    expect(await operator.locator('.workspace-nav a').count()).toBe(2);
    await operator.locator('.workspace-nav a[href^="/staff/scan?"]').click();
    expect(await operator.locator('#token').count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
