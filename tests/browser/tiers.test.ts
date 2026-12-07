import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { enroll } from '../../src/db/enroll.js';
import { publishMenu } from '../../src/db/menu.js';
import { buildApp } from '../../src/application.js';
import { loadConfig } from '../../src/config.js';

it('shows immediate discounts and one-point baskets in the existing cashier and Arabic card flow', async () => {
  const w = await isolatedDatabase();
  const app = await buildApp({
    db: w.db,
    config: loadConfig({
      NODE_ENV: 'test',
      MONGODB_URI: w.url,
      LOG_LEVEL: 'silent',
      STRIP_CACHE_DIR: w.cacheDir,
    }),
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const merchant = await seedRestaurant(w.db, {
      slug: 'tier-browser',
      name: 'Tier Browser',
      cooldownSeconds: 0,
      tiers: [
        { name: 'Member', minPoints: 0, discountPct: 15, color: '#123456' },
        { name: 'Gold', minPoints: 2, discountPct: 20, color: '#654321' },
      ],
      staff: [
        {
          email: 'browser@tiers.test',
          name: 'Admin',
          password: 'browser-tiers-password',
          role: 'MERCHANT',
        },
      ],
    });
    const staff = await w.db.staffUser.findUniqueOrThrow({
      where: { email: 'browser@tiers.test' },
    });
    await w.db.staffUser.create({
      data: {
        name: 'Tier master',
        email: 'master@tiers.test',
        passwordHash: staff.passwordHash,
        role: 'MASTER_ADMIN',
      },
    });
    await publishMenu(w.db, staff.id, merchant.id, {
      revision: 0,
      currency: 'QAR',
      items: [{ name: 'Coffee', category: 'Drinks', variant: '', price: '10.00' }],
    });
    const pass = await enroll(w.db, merchant.id, 'Browser Member', '+97455123456');
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/card/${pass.token}`);
    expect(await page.locator('h1').textContent()).toBe('Wallet enrollment');
    expect(await page.locator('.card-data').textContent()).toContain('15%');
    expect(await page.locator('[data-tier-progress]').textContent()).toBe(
      '0 of 2 purchases to Gold',
    );
    expect(await page.locator('[data-qualifying-purchases]').textContent()).toBe(
      'Qualifying purchases: 0',
    );
    await page.goto(`${origin}/staff/login`);
    await page.locator('#email').fill('browser@tiers.test');
    await page.locator('#password').fill('browser-tiers-password');
    await page.locator('form button[type=submit]').click();
    await page.waitForURL('**/staff/stats?lang=en');
    const masterPage = await (await browser.newContext()).newPage();
    await masterPage.goto(`${origin}/staff/login`);
    await masterPage.locator('#email').fill('master@tiers.test');
    await masterPage.locator('#password').fill('browser-tiers-password');
    await masterPage.locator('form button[type=submit]').click();
    await masterPage.waitForURL('**/platform?lang=en');
    for (const lang of ['en', 'ar']) {
      await masterPage.goto(`${origin}/platform/merchants/${merchant.id}/loyalty?lang=${lang}`);
      await masterPage.locator('#tier-rows article').first().waitFor();
      expect(await masterPage.locator('#card-designer').count()).toBe(0);
      expect(
        await masterPage.locator('#tier-rows [data-field=discountPct]').first().inputValue(),
      ).toBe('15');
      await masterPage.locator('#tier-submit').click();
      await masterPage.locator('#tier-review').waitFor({ state: 'visible' });
      expect(await masterPage.locator('#tier-summary').textContent()).toContain('20%');
      await masterPage.locator('#tier-edit').click();
      expect(await masterPage.locator('#tier-editor').isVisible()).toBe(true);
      if (lang === 'en') {
        await masterPage.locator('#tier-rows [data-field=name]').nth(1).fill('Gold Plus');
        await masterPage.locator('#tier-submit').click();
        await masterPage.locator('#tier-review').waitFor({ state: 'visible' });
        await masterPage.locator('#tier-submit').click();
        await masterPage.waitForFunction(() =>
          document.querySelector('#tier-feedback')?.textContent?.includes('Tiers published'),
        );
        expect(
          (await w.db.tier.findMany({ where: { restaurantId: merchant.id } })).some(
            (tier) => tier.name === 'Gold Plus',
          ),
        ).toBe(true);
      }
    }
    await page.goto(`${origin}/staff/design`);
    expect(await page.locator('#loyalty-settings').count()).toBe(0);
    expect(await page.locator('#stamp-count').count()).toBe(0);
    expect(await page.locator('[data-step="2"]').isVisible()).toBe(false);
    await page.locator('#next-step').click();
    await page.locator('#next-step').click();
    expect(await page.locator('[data-panel="3"]').isVisible()).toBe(true);
    expect(await page.locator('#level-list').isVisible()).toBe(false);
    const cardPage = await context.newPage();
    await cardPage.goto(`${origin}/card/${pass.token}`);
    expect(await cardPage.locator('#google-wallet').count()).toBe(1);
    const version = await cardPage.locator('[data-card-version]').getAttribute('data-card-version');
    await page.bringToFront();
    await page.goto(`${origin}/staff/scan`);
    // A denied camera remains usable via manual entry. Mock only the hardware API.
    await page.evaluate(() => {
      const camera = (
        window as unknown as { Html5Qrcode: { prototype: { start: () => Promise<void> } } }
      ).Html5Qrcode;
      camera.prototype.start = async () => {
        throw new Error('Permission denied');
      };
    });
    await page.locator('#start-camera').click();
    await expect
      .poll(() => page.locator('#scanner-status').textContent())
      .toContain('Camera unavailable');
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).qualifyingPurchaseCount,
    ).toBe(0);
    for (const quantity of [1, 5]) {
      await page.locator('.manual-entry').evaluate((element) => element.setAttribute('open', ''));
      await page.locator('#token').fill(pass.token);
      await page.locator('#lookup-button').click();
      await page.waitForFunction(
        () => document.querySelectorAll('#purchase-items input').length > 0,
      );
      expect(await page.locator('#purchase-discount').textContent()).toBe('15%');
      expect(await page.locator('#redeem-reward').count()).toBe(0);
      await page.locator('#purchase-items input').fill(String(quantity));
      await page.locator('#quote-purchase').click();
      await page.waitForFunction(
        () => !document.querySelector<HTMLButtonElement>('#confirm-drink')!.disabled,
      );
      expect(await page.locator('#purchase-total').textContent()).toContain('Subtotal');
      expect(await page.locator('#purchase-total').textContent()).toContain('15%');
      await page.locator('#confirm-drink').click();
      await page.locator('#confirmation-result').waitFor({ state: 'visible' });
      expect(await page.locator('#applied-discount').textContent()).toContain('15%');
      expect(await page.locator('#customer-points').textContent()).toBe(quantity === 1 ? '1' : '2');
      if (quantity === 1) await page.locator('#next-customer').click();
    }
    expect(await page.locator('#next-discount').textContent()).toContain('20%');
    await cardPage.bringToFront();
    await cardPage.waitForFunction(
      (old) =>
        document.querySelector('[data-card-version]')?.getAttribute('data-card-version') !== old,
      version,
    );
    await expect
      .poll(() => cardPage.locator('.card-data').textContent(), { timeout: 15000 })
      .toContain('20%');
    expect(await cardPage.locator('[data-tier-progress]').textContent()).toBe(
      'Highest tier reached',
    );
    await page.bringToFront();
    await masterPage.goto(`${origin}/platform/merchants/${merchant.id}/loyalty`);
    await masterPage.locator('#tier-rows [data-field=discountPct]').nth(1).fill('25');
    await masterPage.locator('#tier-submit').click();
    await masterPage.locator('#tier-review').waitFor({ state: 'visible' });
    await masterPage.locator('#tier-submit').click();
    await expect
      .poll(() => masterPage.locator('#tier-feedback').textContent())
      .toContain('Tiers published');
    await cardPage.bringToFront();
    await expect
      .poll(() => cardPage.locator('.card-data').textContent(), { timeout: 15000 })
      .toContain('25%');
    await cardPage.goto(`${origin}/card/${pass.token}?lang=ar`);
    expect(await cardPage.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await cardPage.locator('.card-data').textContent()).toContain(
      `${new Intl.NumberFormat('ar').format(25)}%`,
    );
    expect(await cardPage.locator('[data-tier-progress]').textContent()).toContain('أعلى مستوى');
    await page.bringToFront();
    const purchase = await w.db.purchase.findFirstOrThrow({
      where: { passId: pass.id, quantity: 5 },
    });
    await page.goto(`${origin}/staff/purchases`);
    const refund = page.locator(`[data-purchase-id="${purchase.id}"]`);
    await refund.locator('[data-line]').fill('5');
    await refund.locator('[name=reason]').fill('Browser full refund');
    await refund.locator('.quote-refund').click();
    await expect.poll(() => refund.locator('button[type=submit]').isEnabled()).toBe(true);
    await Promise.all([page.waitForNavigation(), refund.locator('button[type=submit]').click()]);
    await cardPage.bringToFront();
    await expect
      .poll(() => cardPage.locator('.card-data').textContent(), { timeout: 15000 })
      .toContain(`${new Intl.NumberFormat('ar').format(15)}%`);
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).qualifyingPurchaseCount,
    ).toBe(1);
    expect(await cardPage.locator('[data-tier-progress]').textContent()).toBe(
      `${new Intl.NumberFormat('ar').format(1)} من ${new Intl.NumberFormat('ar').format(2)} عملية شراء للوصول إلى Gold Plus`,
    );
    await cardPage.close();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
