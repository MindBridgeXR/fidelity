import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { fixtureTiers } from '../../seed/tierAcceptance.js';
import { enroll } from '../../src/db/enroll.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { loadCard } from '../../src/render/card.js';
import { googlePayload } from '../../src/wallet/payload.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { testCertificates } from '../helpers/apple.js';
import { unzipSync } from 'fflate';

it('previews and publishes branded membership cards, captures mobile/RTL states, and decodes rendered QR', async () => {
  const w = await isolatedDatabase();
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
  const directory = '.cache/card-redesign';
  await mkdir(directory, { recursive: true });
  try {
    const merchant = await seedRestaurant(w.db, {
      slug: 'membership-visual',
      name: 'Atelier Coffee & Community',
      brandColor: '#284638',
      tiers: fixtureTiers,
      staff: [
        {
          name: 'Design Admin',
          email: 'design@membership.test',
          password: 'membership-test-password',
          role: 'MERCHANT',
        },
      ],
    });
    const only = await seedRestaurant(w.db, {
      slug: 'membership-single',
      name: 'The Daily',
      tiers: fixtureTiers.slice(0, 1),
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const context = await browser.newContext({ viewport: { width: 390, height: 980 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const cases = [];
    for (const [points, label] of [
      [0, 'starting'],
      [2, 'threshold'],
      [3, 'midway'],
      [4, 'highest'],
    ] as const) {
      const pass = await enroll(w.db, merchant.id, 'Alex Morgan', `+9745510000${points}`);
      await w.db.pass.update({ where: { id: pass.id }, data: { qualifyingPurchaseCount: points } });
      cases.push({ pass, points, label });
      await page.goto(`${origin}/card/${pass.token}`);
      expect(await page.locator('[role=progressbar]').getAttribute('aria-valuenow')).toBe(
        String(points === 3 ? 50 : points === 4 ? 100 : 0),
      );
      expect(await page.locator('.membership-monogram').isVisible()).toBe(true);
      expect(await page.locator('[data-qualifying-purchases]').textContent()).toContain(
        String(points),
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({ path: `${directory}/${label}-390.png`, fullPage: true });
    }
    const single = await enroll(w.db, only.id, 'Sam Taylor', '+97455110000');
    await page.goto(`${origin}/card/${single.token}`);
    expect(await page.locator('[data-tier-progress]').textContent()).toBe('15% off all drinks');
    expect(await page.locator('[data-tier-progress]').textContent()).not.toContain('next');
    await page.screenshot({ path: `${directory}/single-tier-390.png`, fullPage: true });
    const sample = cases.find((row) => row.points === 3)!;
    const before = await w.db.pass.findUniqueOrThrow({ where: { id: sample.pass.id } });
    const outboxBefore = await w.db.walletDelivery.findMany({
      where: { passId: sample.pass.id },
      orderBy: { id: 'asc' },
    });
    await page.goto(`${origin}/staff/login`);
    await page.locator('#email').fill('design@membership.test');
    await page.locator('#password').fill('membership-test-password');
    await Promise.all([
      page.waitForURL('**/staff/stats?lang=en'),
      page.locator('form button[type=submit]').click(),
    ]);
    await page.goto(`${origin}/staff/design`);
    await page.locator('#card-tagline').fill('A little belonging, every day.');
    for (const [id, color] of [
      ['card-background', '#F4EFE4'],
      ['card-accent', '#344D42'],
    ])
      await page.locator(`#${id}`).evaluate((input, color) => {
        (input as HTMLInputElement).value = color!;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, color);
    const image = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="320"><rect width="1000" height="320" fill="#D3DCCB"/><path d="M0 270Q300 40 600 185T1100 90" stroke="#344D42" stroke-width="80" fill="none"/><circle cx="840" cy="70" r="35" fill="#BC904E"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    await page
      .locator('#hero-file')
      .setInputFiles({ name: 'artwork.png', mimeType: 'image/png', buffer: image });
    await expect.poll(() => page.locator('#hero-feedback').textContent()).toContain('uploaded');
    await page.locator('#logo-file').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: await sharp({ create: { width: 80, height: 80, channels: 4, background: '#344D42' } })
        .png()
        .toBuffer(),
    });
    await expect.poll(() => page.locator('#logo-feedback').textContent()).toContain('uploaded');
    await page.locator('#open-card-preview').click();
    await page.locator('#preview-points').fill('3');
    await expect
      .poll(() => page.locator('#preview-meter').getAttribute('aria-valuenow'))
      .toBe('50');
    expect(await page.locator('#preview-rank').textContent()).toBe('Silver');
    expect(await page.locator('#preview-discount').textContent()).toBe('20%');
    expect(await page.locator('#preview-stamps').textContent()).toContain('Gold');
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: merchant.id } })).heroUrl,
    ).toBeNull();
    expect((await w.db.pass.findUniqueOrThrow({ where: { id: sample.pass.id } })).updateTag).toBe(
      before.updateTag,
    );
    expect(
      await w.db.walletDelivery.findMany({
        where: { passId: sample.pass.id },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(outboxBefore);
    await page.screenshot({ path: `${directory}/designer-mobile.png`, fullPage: true });
    await page.locator('#close-card-preview').click();
    await page.locator('#next-step').click();
    await page.locator('#next-step').click();
    await page.locator('#publish-design').click();
    await expect
      .poll(() => page.locator('#designer-feedback').textContent())
      .toContain('published');
    const saved = await w.db.restaurant.findUniqueOrThrow({ where: { id: merchant.id } });
    expect(saved).toMatchObject({ cardBackgroundColor: '#F4EFE4', cardAccentColor: '#344D42' });
    expect(saved.heroUrl).toMatch(/^\/assets\/logos\/[a-f0-9]{64}\.png$/);
    expect(
      (await w.db.pass.findUniqueOrThrow({ where: { id: sample.pass.id } })).updateTag,
    ).not.toBe(before.updateTag);
    expect(
      (await w.db.walletDelivery.findMany({ where: { passId: sample.pass.id } })).every(
        (job) => job.revision === 2n,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/staff/design`);
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    await page.screenshot({ path: `${directory}/designer-desktop.png`, fullPage: true });
    await w.db.customer.update({
      where: { id: sample.pass.customerId },
      data: { name: 'ليلى عبد الرحمن محمد الطويلة — Alex Morgan Community Member' },
    });
    await w.db.restaurant.update({
      where: { id: merchant.id },
      data: { programName: 'ملتقى القهوة والمجتمع — Atelier Coffee & Community Membership' },
    });
    await page.setViewportSize({ width: 320, height: 1000 });
    await page.goto(`${origin}/card/${sample.pass.token}?lang=ar`);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(await page.locator('[role=progressbar]').getAttribute('aria-valuenow')).toBe('50');
    await page.screenshot({ path: `${directory}/arabic-long-names-320.png`, fullPage: true });
    const qr = await sharp(await page.locator('.membership-qr-paper').screenshot())
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decode = createRequire(import.meta.url)('jsqr') as typeof import('jsqr').default;
    expect(decode(new Uint8ClampedArray(qr.data), qr.info.width, qr.info.height)?.data).toBe(
      sample.pass.token,
    );
    const card = (await loadCard(w.db, sample.pass.token, w.cacheDir))!;
    const google = googlePayload(card, '123', 'https://membership.example.test');
    expect(google.loyaltyClass.hexBackgroundColor).toBe('#F4EFE4');
    expect(google.loyaltyObject.loyaltyPoints?.balance?.int).toBe(3);
    expect(google.loyaltyObject.barcode?.value).toBe(sample.pass.token);
    expect(
      google.loyaltyObject.textModulesData?.find((field) => field.id === 'discount')?.body,
    ).toBe('20%');
    const signer = createAppleSigner(
      testCertificates().credentials,
      'https://membership.example.test',
      w.cacheDir,
    );
    const files = unzipSync(
      await signer.sign(card, {
        serial: sample.pass.appleSerial,
        authenticationToken: sample.pass.appleAuthToken,
      }),
    );
    const pass = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(pass.authenticationToken).toBe(sample.pass.appleAuthToken);
    expect(pass.serialNumber).toBe(sample.pass.appleSerial);
    expect(
      pass.storeCard.secondaryFields.find((field: { key: string }) => field.key === 'discount')
        .value,
    ).toBe('20%');
    expect(Buffer.from(files['en.lproj/pass.strings']!).toString()).toContain(
      '1 of 2 purchases to Gold',
    );
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await w.cleanup();
  }
}, 120000);
