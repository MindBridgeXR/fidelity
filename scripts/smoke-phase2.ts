/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { renderCustomerQr } from '../src/render/customerQr.js';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { enroll } from '../src/db/enroll.js';
import { seedRestaurant } from '../tests/helpers/merchant.js';
import { isolatedDatabase } from '../tests/helpers/database.js';
import { designerBrowserFlow } from './designer-browser-flow.js';
import { enrollmentBrowserFlow } from './enrollment-browser-flow.js';

const workspace = await isolatedDatabase();
async function settleWorkspace(page: Page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.metric-value[data-count]')).every(
      (element) => element.dataset.displayedCount === element.dataset.count,
    ),
  );
}
const app = await buildApp({
  db: workspace.db,
  config: loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: workspace.url,
    STRIP_CACHE_DIR: workspace.cacheDir,
    SESSION_SECRET: 'browser-smoke-test-secret-at-least-32-characters',
    LOG_LEVEL: 'silent',
  }),
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let simulateNetworkOutage = false;
// Also sever the origin connection: Chromium's service-worker networking can
// outlive the page-level offline emulation in automation.
app.addHook('onRequest', async (request, reply) => {
  if (simulateNetworkOutage && request.url.startsWith('/staff/scan')) {
    reply.hijack();
    request.raw.socket.destroy();
  }
});
try {
  const restaurant = await seedRestaurant(workspace.db, {
    slug: 'browser-cafe',
    name: 'Browser Café',
    cooldownSeconds: 120,
    tiers: [
      { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
      { name: 'Bronze', minPoints: 2, discountPct: 5, color: '#8D6E63' },
    ],
    staff: [
      {
        email: 'browser@example.com',
        name: 'Sara',
        password: 'browser-test-password',
        role: 'MERCHANT',
      },
    ],
  });
  const pass = await enroll(workspace.db, restaurant.id, 'Camera Guest', '+97455123456');
  const retryPass = await enroll(workspace.db, restaurant.id, 'Retry Guest', '+97455123457');
  const staff = await workspace.db.staffUser.findUniqueOrThrow({
    where: { email: 'browser@example.com' },
  });
  await workspace.db.drinkEvent.create({
    data: {
      passId: pass.id,
      staffUserId: staff.id,
      idempotencyKey: randomUUID(),
      createdAt: new Date(Date.now() - 3600000),
    },
  });

  // A real QR decoded by html5-qrcode via Chromium's fake camera, rather than
  // bypassing the scanner callback or mocking the decoder.
  const cameraLogo = await sharp({
    create: { width: 80, height: 80, channels: 4, background: '#12677B' },
  })
    .png()
    .toBuffer();
  const qr = await renderCustomerQr(pass.token, cameraLogo);
  const gray = await sharp(qr)
    .flatten({ background: '#ffffff' })
    .resize(256, 256)
    .extend({ top: 112, bottom: 112, left: 192, right: 192, background: '#ffffff' })
    .greyscale()
    .raw()
    .toBuffer();
  const luminance = Buffer.from(gray.map((value) => Math.round(16 + (value * 219) / 255)));
  const chroma = Buffer.alloc((640 * 480) / 4, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luminance, chroma, chroma]);
  const cameraFile = join(workspace.cacheDir, 'camera.y4m');
  await writeFile(
    cameraFile,
    Buffer.concat([
      Buffer.from('YUV4MPEG2 W640 H480 F10:1 Ip A1:1 C420\n'),
      ...Array.from({ length: 20 }, () => frame),
    ]),
  );

  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${cameraFile}`,
    ],
  });
  const staffContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ['camera'],
  });
  const customerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const scanner = await staffContext.newPage();
  const customer = await customerContext.newPage();
  scanner.setDefaultTimeout(20000);
  customer.setDefaultTimeout(20000);
  const errors: string[] = [];
  scanner.on('pageerror', (error) => errors.push(error.message));
  customer.on('pageerror', (error) => errors.push(error.message));
  await enrollmentBrowserFlow(customer, origin, pass.token);
  assert.equal(await customer.locator('#google-wallet, #apple-wallet').count(), 0);
  const saveButton = await customer.locator('#download-qr').boundingBox();
  assert(
    saveButton && saveButton.y + saveButton.height <= 844,
    'QR download should be visible on a phone without scrolling',
  );
  const downloading = customer.waitForEvent('download');
  await customer.getByRole('link', { name: 'Download my QR code', exact: true }).click();
  const downloaded = await downloading;
  assert.equal(downloaded.suggestedFilename(), 'loyalty-qr.png');
  const qrImage = await readFile((await downloaded.path())!);
  assert.equal((await sharp(qrImage).metadata()).format, 'png');
  assert.equal(
    await customer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await mkdir('.cache', { recursive: true });
  await customer.screenshot({ path: '.cache/customer-qr-download.png', fullPage: true });
  const androidContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
  });
  const androidCard = await androidContext.newPage();
  await androidCard.goto(`${origin}/card/${pass.token}?lang=ar`);
  assert.equal(await androidCard.locator('#google-wallet, #apple-wallet').count(), 0);
  assert.equal(
    await androidCard.getByRole('link', { name: 'تنزيل رمز بطاقتي', exact: true }).count(),
    1,
  );
  assert.equal(await androidCard.locator('html').getAttribute('dir'), 'rtl');
  await androidContext.close();
  const iosContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
  });
  const iosCard = await iosContext.newPage();
  await iosCard.goto(`${origin}/card/${pass.token}?lang=ar`);
  assert.equal(await iosCard.locator('#google-wallet, #apple-wallet').count(), 0);
  assert.equal(
    await iosCard.getByRole('link', { name: 'تنزيل رمز بطاقتي', exact: true }).count(),
    1,
  );
  assert.equal(await iosCard.locator('html').getAttribute('dir'), 'rtl');
  await iosCard.screenshot({ path: '.cache/customer-qr-download-ar.png', fullPage: true });
  await iosContext.close();
  await scanner.goto(origin);
  assert.match(scanner.url(), /\/staff\/login/);
  await scanner.setViewportSize({ width: 320, height: 680 });
  await settleWorkspace(scanner);
  assert.equal(
    await scanner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  assert.equal(
    await scanner
      .getByLabel('Email address')
      .evaluate((element) => getComputedStyle(element).fontSize),
    '16px',
  );
  await scanner.screenshot({ path: '.cache/staff-login-mobile.png', fullPage: true });
  await scanner.setViewportSize({ width: 1440, height: 1000 });
  await settleWorkspace(scanner);
  await scanner.screenshot({ path: '.cache/admin-login-desktop.png', fullPage: true });
  await scanner.setViewportSize({ width: 390, height: 844 });
  await scanner.getByLabel('Email address').fill('browser@example.com');
  await scanner.getByLabel('Password', { exact: true }).fill('browser-test-password');
  await scanner.getByRole('button', { name: 'Show password', exact: true }).click();
  assert.equal(await scanner.getByLabel('Password', { exact: true }).getAttribute('type'), 'text');
  await scanner.getByRole('button', { name: 'Hide password', exact: true }).click();
  const loginResponse = scanner.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/staff/login',
  );
  await scanner.getByRole('button', { name: 'Sign in', exact: true }).click();
  assert.equal((await loginResponse).status(), 303, await scanner.locator('main').innerText());
  await scanner.waitForURL('**/staff/stats?lang=en');
  await scanner.goto(`${origin}/staff/scan?lang=en`);
  await scanner.getByRole('button', { name: 'Start camera', exact: true }).click();
  await scanner.getByRole('heading', { name: 'Camera Guest', exact: true }).waitFor();
  assert.equal(await scanner.locator('#purchase-discount').textContent(), '0%');
  await scanner.getByRole('button', { name: 'Confirm drink', exact: true }).click();
  await scanner.locator('#confirmation-result').waitFor({ state: 'visible' });
  assert.match((await scanner.locator('#applied-discount').textContent())!, /0%/);
  assert.match((await scanner.locator('#next-discount').textContent())!, /5%/);
  assert(await scanner.locator('#rank-up').isVisible());
  assert(await scanner.locator('#confirm-drink').isDisabled());
  assert.equal(
    await scanner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await customer.bringToFront();
  await customer.waitForFunction(() =>
    document.querySelector('.stamp-count')?.textContent?.includes('2 / 8'),
  );
  assert.match((await customer.locator('.loyalty-card').getAttribute('style'))!, /#8D6E63/);
  await mkdir('.cache', { recursive: true });
  await scanner.screenshot({ path: '.cache/phase2-scanner.png', fullPage: true });

  // Commit on the server, then lose the HTTP response. Reloading the tab must
  // retain the exact key and recover the original result without a second event.
  await scanner.bringToFront();
  await scanner.getByRole('button', { name: 'Scan next customer' }).click();
  await scanner.locator('summary').click();
  await scanner.getByLabel('Card token', { exact: true }).fill(retryPass.token);
  await scanner.getByRole('button', { name: 'Look up card', exact: true }).click();
  await scanner.getByRole('heading', { name: 'Retry Guest', exact: true }).waitFor();
  let loseResponse = true;
  await scanner.route('**/api/staff/confirm-drink*', async (route) => {
    if (loseResponse) {
      loseResponse = false;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort('failed');
    } else await route.continue();
  });
  await scanner.getByRole('button', { name: 'Confirm drink', exact: true }).click();
  await scanner.getByText('The result is not yet known.', { exact: false }).waitFor();
  assert(await scanner.getByRole('button', { name: 'Scan next customer' }).isDisabled());
  assert.equal(await workspace.db.drinkEvent.count({ where: { passId: retryPass.id } }), 1);
  await scanner.reload();
  await scanner.getByRole('button', { name: 'Retry confirmation', exact: true }).click();
  await scanner.locator('#confirmation-result').waitFor({ state: 'visible' });
  assert.equal(await workspace.db.drinkEvent.count({ where: { passId: retryPass.id } }), 1);
  assert.equal(
    await scanner.evaluate(
      () =>
        Object.keys(sessionStorage).filter((key) => key.startsWith('fidelity-confirmation:'))
          .length,
    ),
    0,
  );

  await scanner.locator('.workspace-nav a[href^="/staff/stats"]').click();
  const today = new Date().toISOString().slice(0, 10);
  const events = await workspace.db.drinkEvent.findMany({
    where: { pass: { customer: { restaurantId: restaurant.id } } },
    select: { createdAt: true },
  });
  const expectedToday = events.filter(
    (event) => event.createdAt.toISOString().slice(0, 10) === today,
  ).length;
  assert.equal(
    await scanner.locator('#drinks-today').getAttribute('data-count'),
    String(expectedToday),
  );
  const dashboardGuest = await enroll(
    workspace.db,
    restaurant.id,
    'Dashboard <Guest>',
    '+97455123458',
  );
  const dashboardCsrf = await scanner.locator('input[name="csrfToken"]').inputValue();
  const dashboardConfirmation = await scanner.evaluate(
    async ({ token, csrf }) => {
      const response = await fetch('/api/staff/confirm-drink', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ token, idempotencyKey: crypto.randomUUID() }),
      });
      return response.status;
    },
    { token: dashboardGuest.token, csrf: dashboardCsrf },
  );
  assert.equal(dashboardConfirmation, 200);
  const statsResponse = scanner.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/staff/stats',
  );
  await scanner.getByRole('button', { name: 'Refresh statistics', exact: true }).click();
  assert.equal((await statsResponse).status(), 200);
  await scanner.getByText('Dashboard <Guest>', { exact: true }).waitFor();
  assert.equal(await scanner.locator('#total-drinks').getAttribute('data-count'), '4');
  assert.equal(await scanner.locator('#total-customers').getAttribute('data-count'), '3');
  await scanner.setViewportSize({ width: 1440, height: 1000 });
  await settleWorkspace(scanner);
  await scanner.screenshot({ path: '.cache/admin-overview-desktop.png', fullPage: true });
  await scanner.emulateMedia({ reducedMotion: 'reduce' });
  await scanner.reload();
  assert.equal(await scanner.locator('#total-drinks').textContent(), '4');
  assert.equal(
    await scanner
      .locator('.metric-card')
      .first()
      .evaluate((element) => getComputedStyle(element).animationName),
    'none',
  );
  await scanner.emulateMedia({ reducedMotion: 'no-preference' });
  await scanner.setViewportSize({ width: 390, height: 844 });
  await designerBrowserFlow(scanner, customer, workspace.db, restaurant.id, origin);
  await scanner.goto(`${origin}/staff/stats?lang=ar`);
  await settleWorkspace(scanner);
  assert.equal(await scanner.locator('html').getAttribute('dir'), 'rtl');
  assert.equal(
    await scanner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await scanner.screenshot({ path: '.cache/phase5-stats.png', fullPage: true });
  await scanner.goto(`${origin}/staff/scan?lang=ar`);
  assert.equal(await scanner.locator('html').getAttribute('dir'), 'rtl');
  assert.equal(
    await scanner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await scanner.screenshot({ path: '.cache/phase2-scanner-ar.png', fullPage: true });
  await scanner.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const cachedUrls = await scanner.evaluate(async () => {
    const result = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) result.push(new URL(request.url).pathname);
    }
    return result;
  });
  assert(cachedUrls.includes('/assets/scanner.js'));
  assert(cachedUrls.every((path) => path.startsWith('/assets/') || path === '/staff/offline'));
  await staffContext.setOffline(true);
  await scanner.waitForFunction(() => !document.getElementById('offline-banner')?.hidden);
  simulateNetworkOutage = true;
  await scanner.goto(`${origin}/staff/scan?lang=ar`);
  await scanner.getByText('يحتاج الماسح إلى اتصال.', { exact: false }).waitFor();
  await staffContext.setOffline(false);
  simulateNetworkOutage = false;
  await scanner.goto(`${origin}/staff/scan?lang=en`);
  await scanner.getByRole('button', { name: 'Sign out', exact: true }).click();
  await scanner.waitForURL('**/staff/login?lang=en');
  await scanner.goto(`${origin}/staff/scan`);
  assert.match(scanner.url(), /\/staff\/login/);
  assert.deepEqual(errors, []);
  console.info(
    'Browser smoke passed: QR downloads, logo-branded camera scanning, mobile enrollment/country codes, staff login, confirmation, dashboard, card designer, preview dialog, RTL, offline caching and logout.',
  );
  console.info(
    `Screenshots: ${resolve('.cache/customer-qr-download.png')}, customer-qr-download-ar.png, phase2-scanner.png, phase2-scanner-ar.png and phase5-stats.png`,
  );
} finally {
  await browser?.close();
  await app.close();
  await workspace.cleanup();
}
