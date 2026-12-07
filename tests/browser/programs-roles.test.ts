import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { isolatedDatabase } from '../helpers/database.js';
import { seedBillingAcceptance, billingFixturePassword } from '../../seed/billingAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { programStore } from '../../src/programs/service.js';

it('creates, previews, publishes and shares a reusable program, then switches one merchant and preserves merchant billing access', async () => {
  const w = await isolatedDatabase(),
    f = await seedBillingAcceptance(w.db),
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        STRIP_CACHE_DIR: w.cacheDir,
        LOG_LEVEL: 'silent',
      }),
    }),
    browser = await chromium.launch({ headless: true });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      context = await browser.newContext({ viewport: { width: 390, height: 1000 } }),
      page = await context.newPage(),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const a = f.merchants.find((m) => m.kind === 'paid')!,
      b = f.merchants.find((m) => m.kind === 'legacy')!,
      oldB = (await w.db.restaurant.findUniqueOrThrow({ where: { id: b.id } }))
        .activeTierProgramId!;
    const login = async (target: typeof page, email: string) => {
      await target.goto(`${origin}/staff/login`);
      await target.locator('#email').fill(email);
      await target.locator('#password').fill(billingFixturePassword);
      await Promise.all([
        target.waitForURL((url) => url.pathname !== '/staff/login'),
        target.locator('form button[type=submit]').click(),
      ]);
    };
    await login(page, f.platformAdmin);
    expect(new URL(page.url()).pathname).toBe('/platform');
    await page.locator('.workspace-nav a[href^="/platform/loyalty?"]').click();
    const create = page.locator('form[action="/api/platform/programs"]');
    await create.locator('xpath=..').evaluate((node) => ((node as HTMLDetailsElement).open = true));
    await create.locator('[name=name]').fill('Shared browser program');
    await create.locator('[name=description]').fill('Shared rules, separate merchant memberships');
    await create.locator('[data-add-tier]').click();
    const second = create.locator('[data-tier-row]').nth(1);
    await second.locator('[data-field=name]').fill('Silver');
    await second.locator('[data-field=minPoints]').fill('2');
    await second.locator('[data-field=discountPct]').fill('20');
    await Promise.all([page.waitForNavigation(), create.locator('button[type=submit]').click()]);
    const programId = new URL(page.url()).pathname.split('/').at(-1)!;
    expect((await programStore(w.db).programs.findOne({ _id: programId }))!.publishedRevision).toBe(
      0,
    );
    const publish = () => page.locator('form[data-program-action=publish]');
    await publish().locator('button').click();
    await page.locator('#program-review button').waitFor({ state: 'visible' });
    expect(await page.locator('#program-review').textContent()).toContain('Affected merchants: 0');
    expect((await programStore(w.db).programs.findOne({ _id: programId }))!.publishedRevision).toBe(
      0,
    );
    await Promise.all([page.waitForNavigation(), page.locator('#program-review button').click()]);
    const assign = page.locator('form[data-program-action=assign]');
    await assign.locator('[name=programId]').selectOption(programId);
    await assign.locator('[name=merchantIds]').selectOption([a.id, b.id]);
    await assign.locator('button').click();
    await page.locator('#program-review button').waitFor({ state: 'visible' });
    expect(await page.locator('#program-review').textContent()).toContain('TEST Billing paid');
    expect(await page.locator('#program-review').textContent()).toContain('TEST Billing legacy');
    await Promise.all([page.waitForNavigation(), page.locator('#program-review button').click()]);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: a.id } })).activeTierProgramId,
    ).toBe(programId);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: b.id } })).activeTierProgramId,
    ).toBe(programId);
    const draft = page.locator('form[data-program-action=draft]');
    await draft.locator('[data-tier-row]').nth(1).locator('[data-field=discountPct]').fill('22');
    await publish().locator('button').click();
    expect(await page.locator('#program-feedback').textContent()).toContain('Save the draft');
    await Promise.all([page.waitForNavigation(), draft.locator('button[type=submit]').click()]);
    expect(
      (await w.db.tier.findFirstOrThrow({ where: { restaurantId: a.id, minPoints: 2 } }))
        .discountPct,
    ).toBe(20);
    await publish().locator('button').click();
    await page.locator('#program-review button').waitFor({ state: 'visible' });
    expect(await page.locator('#program-review').textContent()).toContain('Affected merchants: 2');
    await Promise.all([page.waitForNavigation(), page.locator('#program-review button').click()]);
    expect(
      (await w.db.tier.findFirstOrThrow({ where: { restaurantId: a.id, minPoints: 2 } }))
        .discountPct,
    ).toBe(22);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: b.id } })).activeTierProgramRevision,
    ).toBe(2);
    await page.goto(`${origin}/platform/merchants/${a.id}/loyalty`);
    const change = page.locator('form[data-program-action=assign]');
    await change.locator('[name=programId]').selectOption(oldB);
    await change.locator('button').click();
    await page.locator('#program-review button').waitFor({ state: 'visible' });
    expect(await page.locator('#program-review').textContent()).toContain('Affected merchants: 1');
    await Promise.all([page.waitForNavigation(), page.locator('#program-review button').click()]);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: b.id } })).activeTierProgramId,
    ).toBe(programId);
    await page.goto(`${origin}/platform/loyalty/${programId}?lang=ar`);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const merchantPage = await (
      await browser.newContext({ viewport: { width: 390, height: 1000 } })
    ).newPage();
    await login(merchantPage, 'billing-paid-cashier@example.test');
    expect(new URL(merchantPage.url()).pathname).toBe('/staff/stats');
    expect(await merchantPage.locator('.workspace-nav a').count()).toBe(3);
    await merchantPage.locator('.workspace-content a[href^="/staff/billing?"]').click();
    expect(await merchantPage.locator('[data-billing-form]').count()).toBe(0);
    expect(await merchantPage.locator('body').textContent()).toContain('QAR');
    await merchantPage.locator('.workspace-nav a[href^="/staff/design?"]').click();
    expect(await merchantPage.locator('#designer-form').count()).toBe(1);
    expect((await merchantPage.request.get(`${origin}/platform/loyalty`)).status()).toBe(403);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
