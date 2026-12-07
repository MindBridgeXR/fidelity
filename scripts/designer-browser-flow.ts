/// <reference lib="dom" />
import assert from 'node:assert/strict';
import type { PrismaClient } from '@prisma/client';
import type { Page } from 'playwright';
import sharp from 'sharp';

async function settle(page: Page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
    window.scrollTo(0, 0);
  });
}

export async function designerBrowserFlow(
  page: Page,
  customer: Page,
  db: PrismaClient,
  restaurantId: string,
  origin: string,
) {
  const initialDrinks = await db.drinkEvent.count({
    where: { pass: { customer: { restaurantId } } },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/staff/design?lang=en`);
  assert.equal(await page.locator('.theme-option').count(), 6);
  assert.equal(await page.locator('#designer-preview').getAttribute('open'), null);
  await page.getByLabel('Program name', { exact: true }).fill('Browser Rewards');
  await page.getByLabel('Tagline (optional)', { exact: true }).fill('A little extra, every visit.');
  await page.reload();
  assert.equal(
    await page.getByLabel('Program name', { exact: true }).inputValue(),
    'Browser Rewards',
  );
  assert.equal(
    await page
      .getByLabel('Program name', { exact: true })
      .evaluate((element) => getComputedStyle(element).fontSize),
    '16px',
  );
  const image = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" rx="40" fill="white"/><path d="M54 130 110 180 203 65" fill="none" stroke="#28654B" stroke-width="25" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    ),
  )
    .png()
    .toBuffer();
  const uploading = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/staff/card-designer/logo',
  );
  await page
    .locator('#logo-file')
    .setInputFiles({ name: 'browser-logo.png', mimeType: 'image/png', buffer: image });
  assert.equal((await uploading).status(), 200);
  await page.getByText('Logo uploaded to your draft.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByText('Ocean', { exact: true }).click();
  await page.getByLabel('Stamps per card', { exact: true }).fill('6');
  await page.getByText('Heart', { exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.locator('#level-list [data-field="name"]').nth(1).fill('Ocean Gold');
  await page.locator('#level-list [data-field="minPoints"]').nth(1).fill('5');
  await page.locator('#level-list [data-field="discountPct"]').nth(1).fill('15');
  await page.locator('#level-list [data-field="colorHex"]').nth(1).fill('#12677B');
  await page.getByRole('button', { name: 'Preview card', exact: true }).click();
  assert.equal(await page.locator('#card-preview-dialog').isVisible(), true);
  await page.locator('#preview-level').selectOption('1');
  await page.waitForFunction(
    () =>
      document.getElementById('preview-rank')?.textContent === 'Ocean Gold' &&
      document.getElementById('preview-discount')?.textContent === '15%',
  );
  assert.equal(await page.locator('#preview-card').getAttribute('data-theme'), 'ocean');
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await settle(page);
  await page.screenshot({ path: '.cache/card-preview-mobile.png', fullPage: false });
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  assert.equal(await page.locator('#card-preview-dialog').isVisible(), false);
  assert.equal(await page.locator('#preview-card').count(), 1);
  await page.getByRole('button', { name: 'Preview card', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.locator('#card-preview-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'open-card-preview');
  await page.getByRole('button', { name: 'Preview card', exact: true }).click();
  await page.mouse.click(5, 5);
  await page.locator('#card-preview-dialog').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.locator('#designer-preview').evaluate((element) => {
    (element as HTMLDetailsElement).open = true;
  });
  await settle(page);
  await page.screenshot({ path: '.cache/card-designer-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const publication = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/staff/card-designer' &&
      response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Publish design', exact: true }).click();
  assert.equal((await publication).status(), 200);
  await page.getByText('Your design is published.', { exact: false }).waitFor();
  const restaurant = await db.restaurant.findUniqueOrThrow({ where: { id: restaurantId } });
  assert.equal(restaurant.cardTheme, 'ocean');
  assert.equal(restaurant.stampIcon, 'heart');
  assert.equal(restaurant.stampCount, 6);
  assert.equal(restaurant.programName, 'Browser Rewards');
  assert.match(restaurant.logoUrl!, /^\/assets\/logos\/[a-f0-9]{64}\.png$/);
  assert.equal(
    await db.drinkEvent.count({ where: { pass: { customer: { restaurantId } } } }),
    initialDrinks,
  );
  await customer.bringToFront();
  await customer.waitForFunction(() =>
    document.querySelector('.card-brand')?.textContent?.includes('Browser Rewards'),
  );
  assert.equal(await customer.locator('.loyalty-card').getAttribute('data-theme'), 'ocean');
  await page.bringToFront();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`${origin}/staff/design?lang=ar`);
  await settle(page);
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await page.screenshot({ path: '.cache/card-designer-mobile-ar.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
}
