import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { isolatedDatabase } from '../helpers/database.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { enroll } from '../../src/db/enroll.js';
import { staffLogin } from '../helpers/staff-login.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';

describe('membership branding uses the existing publish transaction and tenant-owned uploads', () => {
  let w: Awaited<ReturnType<typeof isolatedDatabase>>, app: Awaited<ReturnType<typeof buildApp>>;
  let merchantId: string,
    otherId: string,
    headers: Awaited<ReturnType<typeof staffLogin>>,
    other: typeof headers,
    operator: typeof headers;
  beforeAll(async () => {
    w = await isolatedDatabase();
    for (const suffix of ['a', 'b']) {
      const merchant = await seedRestaurant(w.db, {
        slug: `membership-${suffix}`,
        name: `Membership ${suffix}`,
        staff: [
          {
            name: 'Admin',
            email: `brand-${suffix}@example.test`,
            password: 'membership-test-password',
            role: 'MERCHANT',
          },
          {
            name: 'Operator',
            email: `operator-${suffix}@example.test`,
            password: 'membership-test-password',
            role: 'MERCHANT',
          },
        ],
      });
      if (suffix === 'a') merchantId = merchant.id;
      else otherId = merchant.id;
    }
    app = await buildApp({
      db: w.db,
      config: loadConfig({
        NODE_ENV: 'test',
        MONGODB_URI: w.url,
        WALLET_MOCK: 'true',
        STRIP_CACHE_DIR: w.cacheDir,
        LOG_LEVEL: 'silent',
      }),
    });
    headers = await staffLogin(app, 'brand-a@example.test', 'membership-test-password');
    other = await staffLogin(app, 'brand-b@example.test', 'membership-test-password');
    operator = await staffLogin(app, 'operator-a@example.test', 'membership-test-password');
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await w?.cleanup();
  });
  const upload = (bytes: Buffer, auth = headers, type = 'image/png') =>
    app.inject({
      method: 'POST',
      url: '/api/staff/card-designer/hero',
      headers: { ...auth, 'content-type': 'multipart/form-data; boundary=membership-boundary' },
      payload: Buffer.concat([
        Buffer.from(
          `--membership-boundary\r\nContent-Disposition: form-data; name="hero"; filename="hero.png"\r\nContent-Type: ${type}\r\n\r\n`,
        ),
        bytes,
        Buffer.from('\r\n--membership-boundary--\r\n'),
      ]),
    });
  it('requires admin and CSRF, rejects unsafe files, and prevents cross-merchant artwork assignment', async () => {
    const image = await sharp({
      create: { width: 120, height: 40, channels: 4, background: '#284638' },
    })
      .png()
      .toBuffer();
    expect((await upload(image, operator)).statusCode).toBe(403);
    expect((await upload(image, { ...headers, 'x-csrf-token': '' })).statusCode).toBe(403);
    expect(
      (await upload(Buffer.from('<svg onload="alert(1)"/>'), headers, 'image/svg+xml')).statusCode,
    ).toBe(415);
    expect((await upload(Buffer.from('not a PNG'))).statusCode).toBe(400);
    const foreign = await upload(image, other);
    expect(foreign.statusCode).toBe(200);
    const draft = (await app.inject({ url: '/api/staff/card-designer', headers })).json().settings;
    const result = await app.inject({
      method: 'POST',
      url: '/api/staff/card-designer',
      headers,
      payload: { ...draft, hero: { action: 'replace', assetId: foreign.json().assetId } },
    });
    expect(result.statusCode).toBe(400);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: merchantId } })).heroUrl,
    ).toBeNull();
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: otherId } })).heroUrl,
    ).toBeNull();
  });
  it('previews without publication, publishes colors/art atomically, and rolls back if the wallet outbox fails', async () => {
    const pass = await enroll(w.db, merchantId, 'Branding Customer', '+97455220000');
    const image = await sharp({
      create: { width: 1000, height: 300, channels: 4, background: '#AABBCC' },
    })
      .png()
      .toBuffer();
    const asset = (await upload(image)).json();
    const draft = (await app.inject({ url: '/api/staff/card-designer', headers })).json().settings;
    const settings = {
      ...draft,
      cardBackgroundColor: '#101F2A',
      cardAccentColor: '#B1E6CE',
      hero: { action: 'replace', assetId: asset.assetId },
    };
    const before = await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } });
    const preview = await app.inject({
      method: 'POST',
      url: '/api/staff/card-designer/preview',
      headers,
      payload: { settings, points: 0 },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      background: '#101F2A',
      discountPct: 15,
      progressPercent: 100,
    });
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: merchantId } })).heroUrl,
    ).toBeNull();
    expect((await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag).toBe(
      before.updateTag,
    );
    failNextMongoOperationForTests('walletDelivery.update');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers,
          payload: settings,
        })
      ).statusCode,
    ).toBe(500);
    expect(
      (await w.db.restaurant.findUniqueOrThrow({ where: { id: merchantId } })).heroUrl,
    ).toBeNull();
    expect((await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag).toBe(
      before.updateTag,
    );
    const published = await app.inject({
      method: 'POST',
      url: '/api/staff/card-designer',
      headers,
      payload: settings,
    });
    expect(published.statusCode).toBe(200);
    expect(await w.db.restaurant.findUniqueOrThrow({ where: { id: merchantId } })).toMatchObject({
      cardBackgroundColor: '#101F2A',
      cardAccentColor: '#B1E6CE',
      heroUrl: asset.url,
    });
    expect(
      (await w.db.walletDelivery.findMany({ where: { passId: pass.id } })).every(
        (job) => job.revision === 2n && job.status === 'PENDING',
      ),
    ).toBe(true);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/staff/card-designer',
          headers,
          payload: { ...settings, cardBackgroundColor: '#FFFFFF' },
        })
      ).statusCode,
    ).toBe(409);
  });
});
