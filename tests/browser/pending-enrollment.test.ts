import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enrollmentStore } from '../../src/enrollment/store.js';

it('keeps enrollment pending on mobile in English and Arabic without creating a membership or showing wallet access', async () => {
  const w = await isolatedDatabase();
  await seedCashierAcceptance(w.db);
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
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      page = await browser.newPage({ viewport: { width: 390, height: 900 } }),
      errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await mkdir('.cache/enrollment', { recursive: true });
    const count = await w.db.customer.count();
    await page.goto(`${origin}/join/billing-demo-paid`);
    expect(await page.locator('h1').textContent()).toBe('Join and get 15% off all drinks');
    expect(await page.locator('#country-code').inputValue()).toBe('+974');
    expect(await page.locator('#email').getAttribute('required')).toBeNull();
    await page.locator('#name').fill('Mobile Member');
    await page.locator('#phone').fill('55 112 233');
    await page.screenshot({
      path: '.cache/enrollment/form-390.png',
      fullPage: true,
      animations: 'disabled',
    });
    await Promise.all([
      page.waitForURL('**/pending?lang=en'),
      page.locator('button[type=submit]').click(),
    ]);
    expect(await page.locator('h1').textContent()).toBe('Mobile verification is not available yet');
    expect(await page.locator('a[href*="/card/"]').count()).toBe(0);
    expect(await w.db.customer.count()).toBe(count);
    const pending = await enrollmentStore(w.db).pending.findOne({ name: 'Mobile Member' });
    expect(pending).toMatchObject({ phoneE164: '+97455112233', email: null, status: 'PENDING' });
    await page.setViewportSize({ width: 320, height: 940 });
    await page.goto(`${origin}/join/billing-demo-paid?lang=ar`);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    await page.locator('#country-code').selectOption('+216');
    expect(await page.locator('#phone').getAttribute('placeholder')).toBe('20123456');
    await page.locator('#name').fill('عائشة');
    await page.locator('#phone').fill('20 123 456');
    await page.locator('#email').fill('member@example.com');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: '.cache/enrollment/form-ar-320.png',
      fullPage: true,
      animations: 'disabled',
    });
    await Promise.all([
      page.waitForURL('**/pending?lang=ar'),
      page.locator('button[type=submit]').click(),
    ]);
    expect(await page.locator('h1').textContent()).toBe('التحقق من الهاتف غير متاح بعد');
    expect(await w.db.customer.count()).toBe(count);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 60000);
