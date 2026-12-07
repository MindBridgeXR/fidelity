import { markLegacyFixture } from '../tests/helpers/merchant.js';
import assert from 'node:assert/strict';
import { hash } from 'bcryptjs';
import { chromium, type Page } from 'playwright';
import { buildApp } from '../src/application.js';
import { loadConfig } from '../src/config.js';
import { enroll } from '../src/db/enroll.js';
import { isolatedDatabase } from '../tests/helpers/database.js';

const workspace = await isolatedDatabase();
const password = 'browser-v2-password';
const app = await buildApp({
  db: workspace.db,
  config: loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: workspace.url,
    STRIP_CACHE_DIR: workspace.cacheDir,
    LOG_LEVEL: 'silent',
    SESSION_SECRET: 'browser-v2-smoke-secret-at-least-32-characters',
  }),
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await workspace.db.staffUser.create({
    data: {
      name: 'Platform',
      email: 'platform@example.com',
      passwordHash: await hash(password, 12),
      role: 'MASTER_ADMIN',
    },
  });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  async function login(target: Page, email: string) {
    await target.goto(`${origin}/staff/login`);
    await target.locator('#email').fill(email);
    await target.locator('#password').fill(password);
    await target.locator('form button[type=submit]').click();
    await target.waitForURL((url) => url.pathname !== '/staff/login');
  }
  await login(page, 'platform@example.com');
  assert.equal(new URL(page.url()).pathname, '/platform');
  await page.goto(`${origin}/platform/merchants`);
  const create = page.locator('form[action="/api/platform/merchants"]');
  await create.locator('xpath=..').evaluate((node) => ((node as HTMLDetailsElement).open = true));
  await create.locator('[name=name]').fill('V2 browser café');
  await create.locator('[name=slug]').fill('v2-browser');
  await create.locator('[name=defaultCountry]').selectOption('TN');
  await create.locator('[name=currency]').selectOption('TND');
  await create.locator('[name=timeZone]').fill('Africa/Tunis');
  await create.locator('button[type=submit]').click();
  await page.waitForURL('**/platform/merchants/*/menu?lang=en');
  const merchantPath = new URL(page.url()).pathname.replace(/\/menu$/, '');
  await page.locator('[data-field=name]').fill('Latte');
  await page.locator('[data-field=category]').fill('Coffee');
  await page.locator('[data-field=variant]').fill('Large');
  await page.locator('[data-field=price]').fill('8.505');
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().includes('/api/platform/merchants/') &&
        r.url().includes('/menu') &&
        r.request().method() === 'POST',
    ),
    page.locator('#menu-editor button[type=submit]').click(),
  ]);
  await page.waitForFunction(
    () => JSON.parse(document.getElementById('menu-editor')!.dataset.menu!).revision === 1,
  );
  await page.goto(`${origin}${merchantPath}/team`);
  const invite = page.locator('form[action$="/invitations"]');
  await invite.locator('[name=name]').fill('Owner');
  await invite.locator('[name=email]').fill('owner@example.com');
  await invite.locator('[name=role]').selectOption('MERCHANT');
  await invite.locator('button[type=submit]').click();
  const link = invite.locator('.v2-result a');
  await link.waitFor();
  const invitationUrl = await link.getAttribute('href');
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await owner.goto(`${origin}${invitationUrl}`);
  await owner.locator('[name=password]').fill(password);
  await owner.locator('form button[type=submit]').click();
  await owner.waitForURL('**/staff/stats?lang=en');
  await page.goto(`${origin}${merchantPath}/menu`);
  await page.locator('form[action$="/activate"] button').click();
  await page.waitForFunction(() => !document.querySelector('form[action$="/activate"]'));
  const merchant = await workspace.db.restaurant.findUniqueOrThrow({
    where: { slug: 'v2-browser' },
  });
  await markLegacyFixture(workspace.db, merchant.id);
  assert.equal(merchant.status, 'ACTIVE');
  await page.goto(`${origin}${merchantPath}/loyalty`);
  await page.locator('#tier-rows article').first().waitFor();
  assert.equal(new URL(page.url()).pathname, `${merchantPath}/loyalty`);
  assert.equal(await page.locator('[name=mode]').count(), 0);
  await workspace.db.staffUser.create({
    data: {
      name: 'Operator',
      email: 'operator@example.com',
      passwordHash: await hash(password, 12),
      restaurantId: merchant.id,
    },
  });
  const pass = await enroll(workspace.db, merchant.id, 'Browser Guest', '+21620123456');
  const operatorContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const operator = await operatorContext.newPage();
  operator.on('pageerror', (error) => errors.push(error.message));
  await login(operator, 'operator@example.com');
  assert.equal(await operator.locator('.workspace-nav a[href^="/staff/stats"]').count(), 1);
  await operator.goto(`${origin}/staff/scan`);
  await operator.locator('.manual-entry').evaluate((element) => element.setAttribute('open', ''));
  await operator.locator('#token').fill(pass.token);
  await operator.locator('#lookup-button').click();
  await operator.locator('#purchase-items input').fill('2');
  await operator.locator('#quote-purchase').click();
  await operator.waitForFunction(
    () => !(document.getElementById('confirm-drink') as HTMLButtonElement).disabled,
  );
  assert.match(await operator.locator('#purchase-total').innerText(), /14\.458/);
  // Lose the response after the origin has committed, then recover from tab storage.
  await operator.route(
    '**/api/staff/confirm-purchase?*',
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort('failed');
    },
    { times: 1 },
  );
  await operator.locator('#confirm-drink').click();
  await operator.waitForFunction(
    () => document.getElementById('staff-scanner')!.dataset.state === 'uncertain',
  );
  await operator.reload();
  await operator.locator('#confirm-drink').click();
  await operator.locator('#confirmation-result').waitFor({ state: 'visible' });
  assert.equal(await workspace.db.purchase.count({ where: { restaurantId: merchant.id } }), 1);
  assert.equal(await workspace.db.drinkEvent.count({ where: { passId: pass.id } }), 2);
  assert.equal(
    (await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).rewardBalanceMilli,
    0n,
  );
  await operator.locator('#next-customer').click();
  await operator.locator('.manual-entry').evaluate((element) => element.setAttribute('open', ''));
  await operator.locator('#token').fill(pass.token);
  await operator.locator('#lookup-button').click();
  await operator.locator('#purchase-items input').fill('1');
  assert.equal(await operator.locator('#redeem-reward').count(), 0);
  await operator.locator('#quote-purchase').click();
  await operator.waitForFunction(
    () => !(document.getElementById('confirm-drink') as HTMLButtonElement).disabled,
  );
  assert.match(await operator.locator('#purchase-total').innerText(), /7\.229/);
  await operator.locator('#confirm-drink').click();
  await operator.locator('#confirmation-result').waitFor({ state: 'visible' });
  const redemption = await workspace.db.purchase.findFirstOrThrow({
    where: { passId: pass.id },
    orderBy: { createdAt: 'desc' },
  });
  await page.goto(`${origin}${merchantPath}/purchases`);
  const refundForm = page.locator(`form[data-purchase-id="${redemption.id}"]`);
  await refundForm.locator('[data-line]').fill('1');
  await refundForm.locator('[name=reason]').fill('Browser test customer return');
  await refundForm.locator('.quote-refund').click();
  await page.waitForFunction(
    (id) =>
      !(
        document.querySelector(
          `form[data-purchase-id="${id}"] button[type=submit]`,
        ) as HTMLButtonElement
      ).disabled,
    redemption.id,
  );
  await page.route(
    '**/api/platform/merchants/*/purchases/*/refund?*',
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort('failed');
    },
    { times: 1 },
  );
  await refundForm.locator('button[type=submit]').click();
  await page.waitForFunction(() =>
    Boolean(document.getElementById('pending-refund-result')!.textContent),
  );
  await page.reload();
  await page.locator('#retry-refund').click();
  await page.waitForFunction(() => document.getElementById('pending-refund')!.hidden);
  assert.equal(
    await workspace.db.purchaseRefund.count({ where: { purchaseId: redemption.id } }),
    1,
  );
  assert.equal(
    (await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).rewardBalanceMilli,
    0n,
  );
  await operator.goto(`${origin}/staff/scan?lang=ar`);
  assert.equal(await operator.locator('html').getAttribute('dir'), 'rtl');
  assert.equal(
    await operator.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  assert.deepEqual(errors, []);
  console.info(
    'V2 browser smoke passed: onboarding, TND menu, invitations, tier discounts, purchase/refund lost-response recovery, and mobile RTL.',
  );
} finally {
  await browser?.close();
  await app.close();
  await workspace.cleanup();
}
