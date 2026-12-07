import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { cashierStore } from '../../src/cashier/store.js';

it('scans once, shows verification and POS discount, recovers a committed lost response, crosses a tier, voids history and supports mobile RTL fallback', async () => {
  const w = await isolatedDatabase(),
    f = await seedCashierAcceptance(w.db),
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        LOG_LEVEL: 'silent',
        STRIP_CACHE_DIR: w.cacheDir,
      }),
    }),
    browser = await chromium.launch({ headless: true });
  await mkdir('.cache/cashier', { recursive: true });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      context = await browser.newContext({ viewport: { width: 390, height: 1000 } }),
      page = await context.newPage(),
      errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${origin}/staff/login`);
    await page.locator('#email').fill(f.merchantEmail);
    await page.locator('#password').fill(f.password);
    await Promise.all([
      page.waitForURL('**/staff/stats?lang=en'),
      page.locator('form button[type=submit]').click(),
    ]);
    await page.locator('.workspace-nav a[href^="/staff/scan?"]').click();
    expect(
      await page.locator('#purchase-items,#quote-purchase,[name=amount],[name=redeem]').count(),
    ).toBe(0);
    await page.evaluate(() => {
      Object.assign(window, {
        cashierDecode: null,
        cashierStops: 0,
        cashierRear: false,
        Html5Qrcode: class {
          isScanning = false;
          start(config: { facingMode: string }, _opts: unknown, callback: (value: string) => void) {
            this.isScanning = true;
            Object.assign(window, {
              cashierDecode: callback,
              cashierRear: config.facingMode === 'environment',
            });
            return Promise.resolve();
          }
          pause() {
            /* camera pause */
          }
          stop() {
            this.isScanning = false;
            (window as unknown as { cashierStops: number }).cashierStops++;
            return Promise.resolve();
          }
        },
      });
    });
    let lookups = 0;
    page.on('request', (r) => {
      if (r.url().includes('/api/staff/scan-session')) lookups++;
    });
    await page.locator('#start-camera').click();
    await page.evaluate((token) => {
      const decode = (window as unknown as { cashierDecode: (value: string) => void })
        .cashierDecode;
      for (let i = 0; i < 4; i++) decode(token);
    }, f.verifiedToken);
    await expect.poll(() => page.locator('#verification-status').textContent()).toBe('Verified');
    expect(lookups).toBe(1);
    expect(await page.locator('#purchase-discount').textContent()).toBe('Apply 15% off all drinks');
    expect(
      await page.evaluate(() => (window as unknown as { cashierRear: boolean }).cashierRear),
    ).toBe(true);
    expect(
      await page.evaluate(() => (window as unknown as { cashierStops: number }).cashierStops),
    ).toBe(1);
    expect(await cashierStore(w.db).confirmations.countDocuments({})).toBe(0);
    await page.screenshot({
      path: '.cache/cashier/verified-390.png',
      fullPage: true,
      animations: 'disabled',
    });
    let lose = true;
    await page.route('**/api/staff/loyalty-confirmations?*', async (route) => {
      if (lose) {
        lose = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('connectionfailed');
      } else await route.continue();
    });
    await page.locator('#confirm-discount').click();
    await expect
      .poll(() => page.locator('#staff-scanner').getAttribute('data-state'))
      .toBe('uncertain');
    expect(await page.locator('#confirmation-result').isVisible()).toBe(false);
    expect(await cashierStore(w.db).confirmations.countDocuments({})).toBe(1);
    await page.reload();
    expect(await page.locator('#confirm-discount').textContent()).toBe('Retry confirmation');
    expect(await page.locator('#verification-status').isVisible()).toBe(false);
    await page.locator('#confirm-discount').click();
    await page.locator('#confirmation-result').waitFor({ state: 'visible' });
    expect(await page.locator('#confirmed-progress').textContent()).toContain('1');
    expect(await cashierStore(w.db).confirmations.countDocuments({})).toBe(1);
    expect(await w.db.purchase.count()).toBe(0);
    await page.locator('#capture-panel').waitFor({ state: 'visible' });
    await page
      .locator('.manual-entry')
      .evaluate((node) => ((node as HTMLDetailsElement).open = true));
    await page.locator('#token').fill(f.verifiedToken);
    await page.locator('#lookup-button').click();
    await expect.poll(() => page.locator('#confirm-discount').isEnabled()).toBe(true);
    await context.setOffline(true);
    await expect.poll(() => page.locator('#confirm-discount').isEnabled()).toBe(false);
    await context.setOffline(false);
    await expect.poll(() => page.locator('#confirm-discount').isEnabled()).toBe(true);
    await page.locator('#confirm-discount').click();
    await expect.poll(() => page.locator('#next-discount').textContent()).toContain('20%');
    expect(await page.locator('#rank-up').textContent()).toContain('Silver');
    expect(await page.locator('#applied-discount').textContent()).toContain('15%');
    expect(await page.locator('#next-discount').textContent()).toContain('20%');
    const visits = await cashierStore(w.db)
        .confirmations.find({})
        .sort({ createdAt: -1 })
        .toArray(),
      last = visits[0]!;
    await page.goto(`${origin}/staff/purchases`);
    const voidForm = page.locator(`form[data-void-confirmation="${last.id}"]`);
    await voidForm.locator('[name=reason]').fill('Cashier mistake; POS handled separately');
    await Promise.all([page.waitForNavigation(), voidForm.locator('button').click()]);
    expect(await page.locator(`[data-loyalty-confirmation="${last.id}"]`).textContent()).toContain(
      'Voided',
    );
    expect(await cashierStore(w.db).voids.countDocuments({ confirmationId: last.id })).toBe(1);
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { token: f.verifiedToken } }))
        .qualifyingPurchaseCount,
    ).toBe(1);
    expect(await w.db.purchase.count()).toBe(0);
    await page.setViewportSize({ width: 320, height: 940 });
    await page.goto(`${origin}/staff/scan?lang=ar`);
    await page
      .locator('.manual-entry')
      .evaluate((node) => ((node as HTMLDetailsElement).open = true));
    await page.locator('#token').fill(f.unverifiedToken);
    await page.locator('#lookup-button').click();
    await expect
      .poll(() => page.locator('#verification-status').textContent())
      .toContain('التحقق من الهاتف مطلوب');
    expect(await page.locator('#confirm-discount').isEnabled()).toBe(false);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: '.cache/cashier/unverified-ar-320.png',
      fullPage: true,
      animations: 'disabled',
    });
    await page.locator('#next-customer').click();
    await page.evaluate(() => {
      Object.assign(window, {
        Html5Qrcode: class {
          isScanning = false;
          start() {
            return Promise.reject(new Error('Permission denied'));
          }
        },
      });
    });
    await page.locator('#start-camera').click();
    await expect
      .poll(() => page.locator('#scanner-status').textContent())
      .toContain('الكاميرا غير متاحة');
    expect(await page.locator('.manual-entry').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
