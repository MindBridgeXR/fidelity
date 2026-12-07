/// <reference lib="dom" />
import assert from 'node:assert/strict';
import type { Page } from 'playwright';

export async function enrollmentBrowserFlow(page: Page, origin: string, expectedToken: string) {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(`${origin}/join/browser-cafe?lang=en`);
  assert.equal(await page.locator('#country-code option').count(), 3);
  const title = await page.locator('.enrollment-heading').boundingBox();
  const steps = await page.locator('.enrollment-steps').boundingBox();
  assert(steps!.x > title!.x, 'Steps should sit beside the title');
  const button = await page
    .getByRole('button', { name: 'Create my loyalty card', exact: true })
    .boundingBox();
  assert(
    button!.y + button!.height <= 680,
    'The enrollment action should be visible on a small phone without scrolling',
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  assert.equal(
    await page.locator('#phone').evaluate((element) => getComputedStyle(element).fontSize),
    '16px',
  );
  await page.screenshot({ path: '.cache/enrollment-mobile.png', fullPage: true });
  await page.getByLabel('Country code', { exact: true }).selectOption('+216');
  assert.equal(await page.locator('#phone').getAttribute('placeholder'), '20123456');
  await page.getByLabel('Country code', { exact: true }).selectOption('+213');
  assert.equal(await page.locator('#phone').getAttribute('placeholder'), '0550123456');
  await page.goto(`${origin}/join/browser-cafe?lang=ar`);
  assert.equal(await page.locator('html').getAttribute('dir'), 'rtl');
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await page.screenshot({ path: '.cache/enrollment-mobile-ar.png', fullPage: true });
  await page.goto(`${origin}/join/browser-cafe?lang=en`);
  await page.getByLabel('Your name', { exact: true }).fill('Camera Guest');
  await page.getByLabel('Country code', { exact: true }).selectOption('+974');
  await page.locator('#phone').fill('5512 3456');
  await page.getByRole('button', { name: 'Create my loyalty card', exact: true }).click();
  await page.waitForURL(`**/card/${expectedToken}?lang=en`);
  await page.setViewportSize({ width: 390, height: 844 });
}
