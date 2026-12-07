import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { confirmDrink } from '../../src/db/drinks.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';

describe('card designer security and publication', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let app: FastifyInstance;
  let restaurantId: string;
  let staffId: string;
  let headers: Awaited<ReturnType<typeof staffLogin>>;
  let sequence = 0;
  beforeAll(async () => {
    workspace = await isolatedDatabase();
  });
  beforeEach(async () => {
    restaurantId = (
      await seedRestaurant(workspace.db, {
        slug: `design-${++sequence}`,
        name: 'Design Café',
        cooldownSeconds: 0,
        staff: [
          {
            email: `design-${sequence}@example.com`,
            name: 'Sara',
            password: 'design-password',
            role: 'MERCHANT',
          },
        ],
      })
    ).id;
    staffId = (
      await workspace.db.staffUser.findUniqueOrThrow({
        where: { email: `design-${sequence}@example.com` },
      })
    ).id;
    app = await buildApp({
      db: workspace.db,
      config: loadConfig({
        MONGODB_URI: workspace.url,
        LOG_LEVEL: 'silent',
        STRIP_CACHE_DIR: workspace.cacheDir,
      }),
    });
    headers = await staffLogin(app, `design-${sequence}@example.com`, 'design-password');
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });
  const settings = async () =>
    (await app.inject({ url: '/api/staff/card-designer', headers })).json().settings;
  const save = (body: object, auth = headers) =>
    app.inject({ method: 'POST', url: '/api/staff/card-designer', headers: auth, payload: body });

  it('requires staff authentication and CSRF and rejects invalid program rules', async () => {
    expect((await app.inject('/api/staff/card-designer')).statusCode).toBe(401);
    const draft = await settings();
    expect((await save(draft, { ...headers, 'x-csrf-token': '' })).statusCode).toBe(403);
    expect((await save({ ...draft, tiers: [] })).statusCode).toBe(400);
    expect((await save({ ...draft, restaurantId: randomUUID() })).statusCode).toBe(400);
    expect((await settings()).revision).toBe(0);
    const page = await app.inject({ url: '/staff/design?lang=ar', headers });
    expect(page.body.match(/class="theme-option"/g)).toHaveLength(6);
    expect(page.body).toContain('id="open-card-preview"');
    expect(page.body).toContain('dir="rtl"');
  });

  it('preserves history, updates existing cards, and handles stale editors/scanners', async () => {
    const pass = await enroll(workspace.db, restaurantId, 'Customer', '+97455123456');
    const key = randomUUID();
    const purchase = await confirmDrink(
      workspace.db,
      { id: staffId, restaurantId },
      pass.token,
      key,
      0,
    );
    const events = await workspace.db.drinkEvent.findMany({ where: { passId: pass.id } });
    const oldVersion = (await app.inject(`/api/card/${pass.token}/state`)).json().version;
    const draft = await settings();
    draft.programName = 'Rewards <Club>';
    draft.cardTheme = 'ocean';
    draft.stampCount = 6;
    const published = await save(draft);
    expect(published.json()).toMatchObject({
      changed: true,
      affectedCards: 1,
      settings: { revision: 1 },
    });
    expect(await workspace.db.drinkEvent.findMany({ where: { passId: pass.id } })).toEqual(events);
    expect((await app.inject(`/api/card/${pass.token}/state`)).json().version).not.toBe(oldVersion);
    const card = await app.inject(`/card/${pass.token}`);
    expect(card.body).toContain('Rewards &lt;Club&gt;');
    const preview = await app.inject({
      method: 'POST',
      url: '/api/staff/card-designer/preview',
      headers,
      payload: { settings: published.json().settings, points: 1 },
    });
    expect(card.body).toContain(preview.json().stripUrl);
    expect((await save(draft)).json().changed).toBe(false);
    expect((await save({ ...draft, programName: 'Conflicting change' })).statusCode).toBe(409);
    await expect(
      confirmDrink(workspace.db, { id: staffId, restaurantId }, pass.token, randomUUID(), 0),
    ).rejects.toMatchObject({ code: 'PROGRAM_CHANGED' });
    expect(
      await confirmDrink(workspace.db, { id: staffId, restaurantId }, pass.token, key, 0),
    ).toEqual(purchase);
    expect(
      (await workspace.db.walletDelivery.findMany({ where: { passId: pass.id } })).every(
        (job) => job.revision === 3n,
      ),
    ).toBe(true);
  });

  it('normalizes uploaded images and prevents another restaurant from using the asset ID', async () => {
    const image = await sharp({
      create: { width: 800, height: 400, channels: 3, background: '#12677B' },
    })
      .withMetadata({ exif: { IFD0: { Artist: 'PRIVATE-METADATA' } } })
      .jpeg()
      .toBuffer();
    const boundary = randomUUID();
    const uploaded = await app.inject({
      method: 'POST',
      url: '/api/staff/card-designer/logo',
      headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="../../logo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
        ),
        image,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(uploaded.statusCode).toBe(200);
    const asset = uploaded.json();
    const response = await app.inject(asset.url);
    expect(await sharp(response.rawPayload).metadata()).toMatchObject({
      format: 'png',
      width: 512,
      height: 256,
    });
    expect((await sharp(response.rawPayload).metadata()).exif).toBeUndefined();
    const other = await seedRestaurant(workspace.db, {
      slug: `other-design-${sequence}`,
      name: 'Other Café',
      staff: [
        {
          name: 'Other',
          role: 'MERCHANT',
          email: `other-design-${sequence}@example.com`,
          password: 'other-password',
        },
      ],
    });
    const otherAuth = await staffLogin(
      app,
      `other-design-${sequence}@example.com`,
      'other-password',
    );
    const otherDraft = (
      await app.inject({ url: '/api/staff/card-designer', headers: otherAuth })
    ).json().settings;
    otherDraft.logo = { action: 'replace', assetId: asset.assetId };
    expect((await save(otherDraft, otherAuth)).statusCode).toBe(400);
    expect(
      (await workspace.db.restaurant.findUniqueOrThrow({ where: { id: other.id } })).logoUrl,
    ).toBeNull();
  });
});
