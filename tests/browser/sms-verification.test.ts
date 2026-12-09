import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { FakeVerificationProvider, syntheticCode } from '../helpers/verification.js';
it('provides masked mobile/RTL verification, cooldown and change-number actions, and a protected approved handoff', async () => {
  const w = await isolatedDatabase();
  await seedCashierAcceptance(w.db);
  const provider = new FakeVerificationProvider(),
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        LOG_LEVEL: 'silent',
        STRIP_CACHE_DIR: w.cacheDir,
        TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA,TN,DZ',
      }),
      verificationProvider: provider,
    }),
    browser = await chromium.launch({ headless: true });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 }),
      page = await browser.newPage({ viewport: { width: 320, height: 940 } }),
      before = await w.db.customer.count(),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${origin}/join/billing-demo-paid?lang=ar`);
    await page.locator('#name').fill('عائشة');
    await page.locator('#phone').fill('55113344');
    await Promise.all([
      page.waitForURL('**/pending?lang=ar'),
      page.locator('button[type=submit]').click(),
    ]);
    expect(provider.sends).toBe(1);
    expect(provider.lastLocale).toBe('ar');
    expect(await w.db.customer.count()).toBe(before);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    expect(await page.locator('bdi').textContent()).toContain('••••');
    expect(await page.locator('#code').getAttribute('inputmode')).toBe('numeric');
    expect(await page.locator('#code').getAttribute('autocomplete')).toBe('one-time-code');
    expect(await page.locator('[data-resend-seconds]').isDisabled()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await mkdir('.cache/verification', { recursive: true });
    await page.screenshot({ path: '.cache/verification/ar-320.png', fullPage: true });
    provider.outcome = 'incorrect';
    await page.locator('#code').fill(syntheticCode());
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/verify'),
      ),
      page.locator('[data-verification-check] button').click(),
    ]);
    await page.getByRole('alert').waitFor();
    expect(await page.locator('#code').inputValue()).toBe('');
    expect(await w.db.customer.count()).toBe(before);
    await Promise.all([
      page.waitForURL('**/billing-demo-paid?lang=ar'),
      page.locator('form[action*="change-number"] button').click(),
    ]);
    await page.locator('#name').fill('Aisha');
    await page.locator('#phone').fill('55113345');
    await Promise.all([
      page.waitForURL('**/pending?lang=ar'),
      page.locator('button[type=submit]').click(),
    ]);
    provider.outcome = 'approved';
    await page.locator('#code').fill(syntheticCode());
    await Promise.all([
      page.waitForURL('**/wallet?lang=ar'),
      page.locator('[data-verification-check] button').click(),
    ]);
    expect(await w.db.customer.count()).toBe(before + 1);
    expect(await page.locator('a[href*="apple.pkpass"]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 60000);
