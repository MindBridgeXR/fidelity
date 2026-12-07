import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { compare } from 'bcryptjs';
import { pino } from 'pino';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { storeRestaurantLogo } from '../../src/cards/assets.js';
import { renderCustomerQr } from '../../src/render/customerQr.js';
import { isolatedDatabase } from '../helpers/database.js';

// jsQR is a CommonJS package with an ES-module declaration file.
const jsQR = createRequire(import.meta.url)('jsqr') as typeof import('jsqr').default;

const fixture = {
  slug: 'test-cafe',
  name: 'Test Café',
  defaultCountry: 'QA',
  stampCount: 8,
  tiers: [
    { name: 'Red', minPoints: 0, discountPct: 0, color: '#C62828' },
    { name: 'Bronze', minPoints: 10, discountPct: 5, color: '#8D6E63' },
  ],
  staff: [{ email: 'sara@example.com', name: 'Sara', password: 'test-password' }],
};

describe('Phase 1 API with MongoDB', () => {
  let db: PrismaClient;
  let app: FastifyInstance;
  let cacheDir: string;
  let restaurantId: string;
  let databaseUrl: string;
  let logs = '';
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;

  beforeAll(async () => {
    workspace = await isolatedDatabase();
    databaseUrl = workspace.url;
    db = workspace.db;
    cacheDir = workspace.cacheDir;
    restaurantId = (await seedRestaurant(db, fixture)).id;
  });

  beforeEach(async () => {
    logs = '';
    app = await buildApp({
      config: loadConfig({
        MONGODB_URI: databaseUrl,
        NODE_ENV: 'test',
        STRIP_CACHE_DIR: cacheDir,
      }),
      db,
      logger: pino(
        new Writable({
          write(chunk, _encoding, callback) {
            logs += String(chunk);
            callback();
          },
        }),
      ),
    });
  });
  afterEach(async () => {
    await app?.close();
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });

  async function enroll(phone = '55123456', name = 'Aisha', slug = fixture.slug) {
    return app.inject({
      method: 'POST',
      url: `/join/${slug}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ name, phone }).toString(),
    });
  }

  it('reports healthy MongoDB and serves a branded, localized form', async () => {
    expect((await app.inject('/healthz')).json()).toEqual({ status: 'ok' });
    const form = await app.inject('/join/test-cafe');
    expect(form.statusCode).toBe(200);
    expect(form.body).toContain('Test Café');
    expect(form.body).toContain('autocomplete="tel-national"');
    expect(form.body).toContain('autocomplete="tel-country-code"');
    expect(form.headers['content-security-policy']).toContain("form-action 'self'");
    expect(form.headers['cache-control']).toBe('no-store');
    const arabic = await app.inject({
      url: '/join/test-cafe',
      headers: { 'accept-language': 'ar-QA' },
    });
    expect(arabic.body).toContain('<html lang="ar" dir="rtl">');
    expect(arabic.body).toContain('إنشاء بطاقة الولاء');
    expect((await app.inject('/join/test-cafe?lang=zz')).statusCode).toBe(400);
  });

  it('enrolls, renders the card and serves a cached PNG with conditional requests', async () => {
    const result = await enroll();
    expect(result.statusCode).toBe(303);
    expect(result.headers.location).toMatch(/^\/card\/[A-Za-z0-9_-]{22}\?lang=en$/);
    const card = await app.inject(result.headers.location!);
    expect(card.statusCode).toBe(200);
    expect(card.body).toContain('Aisha');
    expect(card.body).toContain('0 / 8 stamps collected');
    expect(card.body).toContain('Red');
    expect(card.body).not.toContain('55123456');
    expect(card.headers['cache-control']).toBe('no-store');
    expect(card.headers['referrer-policy']).toBe('no-referrer');
    const asset = card.body.match(/src="(\/assets\/strip\/[a-f0-9]{64}\.png)"/)![1]!;
    const image = await app.inject(asset);
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(await sharp(image.rawPayload).metadata()).toMatchObject({ width: 1125, height: 432 });
    expect(
      (await app.inject({ url: asset, headers: { 'if-none-match': image.headers.etag! } }))
        .statusCode,
    ).toBe(304);
  });

  it('accepts the three calling codes, preserves selection on errors, and rejects mismatches', async () => {
    for (const [countryCode, phone, canonical] of [
      ['+974', '55223456', '+97455223456'],
      ['+216', '20123456', '+21620123456'],
      ['+213', '0550123456', '+213550123456'],
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/join/test-cafe',
        payload: { name: 'Country Guest', countryCode, phone },
      });
      expect(response.statusCode).toBe(303);
      expect(
        await db.customer.findUnique({
          where: { restaurantId_phoneE164: { restaurantId, phoneE164: canonical! } },
        }),
      ).not.toBeNull();
    }
    const invalid = await app.inject({
      method: 'POST',
      url: '/join/test-cafe',
      payload: { name: 'Country Guest', countryCode: '+216', phone: '123' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('value="+216" data-example="20123456" selected');
    expect(invalid.body).toContain('value="123"');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/join/test-cafe',
          payload: { name: 'Guest', countryCode: '+974', phone: '+21620123456' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/join/test-cafe',
          payload: { name: 'Guest', countryCode: '+44', phone: '07911123456' },
        })
      ).statusCode,
    ).toBe(400);
  });

  it('encodes only the opaque random token in the QR image', async () => {
    const result = await enroll('55123457', 'QR Privacy');
    const token = result.headers.location!.split('/')[2]!.split('?')[0]!;
    const card = await app.inject(result.headers.location!);
    const data = card.body.match(/src="data:image\/png;base64,([^"]+)"/)![1]!;
    const decoded = await sharp(Buffer.from(data, 'base64'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const qr = jsQR(new Uint8ClampedArray(decoded.data), decoded.info.width, decoded.info.height);
    expect(qr?.data).toBe(token);
    expect(Buffer.from(token, 'base64url')).toHaveLength(16);
    const pass = await db.pass.findUniqueOrThrow({ where: { token } });
    expect(pass.appleAuthToken).not.toBe(token);
    expect(card.body).not.toContain(pass.appleAuthToken);
    expect(card.body).not.toContain('id="google-wallet"');
    expect(card.body).not.toContain('id="apple-wallet"');
    const image = await app.inject(`/card/${token}/qr.png`);
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['content-disposition']).toBe('attachment; filename="loyalty-qr.png"');
    expect(image.headers['cache-control']).toContain('no-store');
    expect(image.rawPayload.equals(Buffer.from(data, 'base64'))).toBe(true);
    expect((await app.inject('/card/AAAAAAAAAAAAAAAAAAAAAA/qr.png')).statusCode).toBe(404);
    expect((await app.inject('/card/invalid/qr.png')).statusCode).toBe(400);
  });

  it('returns the same card for equivalent phone formats and preserves the original name', async () => {
    const first = await enroll('55123458', 'Original Name');
    const repeat = await enroll('+974 5512 3458', 'Replacement Name');
    expect(repeat.headers.location).toBe(first.headers.location);
    expect(await db.customer.count({ where: { restaurantId, phoneE164: '+97455123458' } })).toBe(1);
    expect((await app.inject(repeat.headers.location!)).body).toContain('Original Name');
  });

  it('downloads a decodable logo-branded QR without putting its token in the public asset store', async () => {
    const image = await sharp({
      create: { width: 64, height: 64, channels: 4, background: '#12677B' },
    })
      .png()
      .toBuffer();
    const asset = await storeRestaurantLogo(db, restaurantId, image, 'image/png', cacheDir);
    const previous = await db.restaurant.findUniqueOrThrow({ where: { id: restaurantId } });
    await db.restaurant.update({ where: { id: restaurantId }, data: { logoUrl: asset.url } });
    try {
      const signup = await enroll('55223457', 'Branded QR');
      const token = signup.headers.location!.split('/')[2]!.split('?')[0]!;
      const before = await db.storedAsset.count();
      const response = await app.inject(`/card/${token}/qr.png`);
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload.equals(await renderCustomerQr(token))).toBe(false);
      const pixels = await sharp(response.rawPayload)
        .resize(240, 240)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(
        jsQR(new Uint8ClampedArray(pixels.data), pixels.info.width, pixels.info.height)?.data,
      ).toBe(token);
      expect(await db.storedAsset.count()).toBe(before);
      expect(response.headers['cache-control']).toBe('private, no-store');
    } finally {
      await db.restaurant.update({
        where: { id: restaurantId },
        data: { logoUrl: previous.logoUrl },
      });
    }
  });

  it('handles concurrent duplicate enrollment atomically', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => enroll('55123459')));
    expect(results.every((result) => result.statusCode === 303)).toBe(true);
    expect(new Set(results.map((result) => result.headers.location)).size).toBe(1);
    expect(await db.customer.count({ where: { restaurantId, phoneE164: '+97455123459' } })).toBe(1);
    const customer = await db.customer.findUniqueOrThrow({
      where: { restaurantId_phoneE164: { restaurantId, phoneE164: '+97455123459' } },
    });
    expect(await db.pass.count({ where: { customerId: customer.id } })).toBe(1);
  });

  it('scopes duplicate enrollment to the restaurant', async () => {
    await seedRestaurant(db, { ...fixture, slug: 'other-cafe', staff: [] });
    const first = await enroll('55123460');
    const other = await enroll('55123460', 'Other Customer', 'other-cafe');
    expect(first.statusCode).toBe(303);
    expect(other.statusCode).toBe(303);
    expect(other.headers.location).not.toBe(first.headers.location);
  });

  it('rejects invalid input without creating customers and escapes markup', async () => {
    const before = await db.customer.count();
    expect((await enroll('123')).statusCode).toBe(400);
    expect((await enroll('55123461', ' ')).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/join/test-cafe',
          payload: { name: 'Name', phone: ['55123461'] },
        })
      ).statusCode,
    ).toBe(400);
    expect(await db.customer.count()).toBe(before);
    const result = await enroll('55123461', '<script>alert("x")</script>');
    const card = await app.inject(result.headers.location!);
    expect(card.body).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(card.body).not.toContain('<script>');
  });

  it('preserves selected language through enrollment and validation errors', async () => {
    const result = await app.inject({
      method: 'POST',
      url: '/join/test-cafe?lang=ar',
      payload: { name: 'عائشة', phone: '55123462' },
    });
    expect(result.headers.location).toMatch(/\?lang=ar$/);
    expect((await app.inject(result.headers.location!)).body).toContain('dir="rtl"');
    const invalid = await app.inject({
      method: 'POST',
      url: '/join/test-cafe?lang=ar',
      payload: { name: 'عائشة', phone: 'bad' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('يرجى إدخال رقم هاتف صحيح');
  });

  it('returns clear missing-page errors and blocks invalid asset keys', async () => {
    expect((await app.inject('/join/missing')).statusCode).toBe(404);
    expect((await enroll('55123463', 'Name', 'missing')).statusCode).toBe(404);
    expect((await app.inject('/card/AAAAAAAAAAAAAAAAAAAAAA')).statusCode).toBe(404);
    expect((await app.inject('/card/not-a-token')).statusCode).toBe(400);
    expect((await app.inject(`/assets/strip/${'a'.repeat(64)}.png`)).statusCode).toBe(404);
    expect((await app.inject('/assets/strip/not-a-hash.png')).statusCode).toBe(400);
    expect((await app.inject('/assets/app.css')).headers['content-type']).toContain('text/css');
  });

  it('derives the preview from the ledger and protects append-only events', async () => {
    const result = await enroll('55123464');
    const token = result.headers.location!.split('/')[2]!.split('?')[0]!;
    const pass = await db.pass.findUniqueOrThrow({ where: { token } });
    const staff = await db.staffUser.findUniqueOrThrow({ where: { email: 'sara@example.com' } });
    await db.drinkEvent.createMany({
      data: Array.from({ length: 8 }, () => ({
        passId: pass.id,
        staffUserId: staff.id,
        idempotencyKey: randomUUID(),
      })),
    });
    expect((await app.inject(result.headers.location!)).body).toContain('8 / 8 stamps collected');
    await db.drinkEvent.createMany({
      data: Array.from({ length: 2 }, () => ({
        passId: pass.id,
        staffUserId: staff.id,
        idempotencyKey: randomUUID(),
      })),
    });
    const updated = await app.inject(result.headers.location!);
    expect(updated.body).toContain('2 / 8 stamps collected');
    expect(updated.body).toContain('background:#8D6E63');
    expect(updated.body).toContain('<strong>5%</strong>');
    const event = await db.drinkEvent.findFirstOrThrow({ where: { passId: pass.id } });
    await expect(
      db.drinkEvent.update({ where: { id: event.id }, data: { idempotencyKey: randomUUID() } }),
    ).rejects.toThrow('append-only');
    await expect(db.drinkEvent.delete({ where: { id: event.id } })).rejects.toThrow('append-only');
    expect(await db.drinkEvent.count({ where: { passId: pass.id } })).toBe(10);
  });

  it('seeds idempotently with password hashing and tenant ownership checks', async () => {
    const count = await db.customer.count({ where: { restaurantId } });
    expect((await seedRestaurant(db, fixture)).id).toBe(restaurantId);
    expect(await db.tier.count({ where: { restaurantId } })).toBe(2);
    expect(await db.customer.count({ where: { restaurantId } })).toBe(count);
    const staff = await db.staffUser.findUniqueOrThrow({ where: { email: 'sara@example.com' } });
    expect(staff.passwordHash).not.toBe('test-password');
    expect(await compare('test-password', staff.passwordHash)).toBe(true);
    await expect(seedRestaurant(db, { ...fixture, slug: 'invalid-owner' })).rejects.toThrow(
      'different restaurant',
    );
    expect(await db.restaurant.findUnique({ where: { slug: 'invalid-owner' } })).toBeNull();
  });

  it('supports credential-free wallet previews and explicit unavailable responses', async () => {
    const result = await enroll('55123465');
    const path = result.headers.location!.split('?')[0]!;
    expect((await app.inject(`${path}/apple.pkpass`)).headers['content-type']).toContain(
      'text/html',
    );
    expect((await app.inject(`${path}/google`)).statusCode).toBe(200);
    const real = await buildApp({
      db,
      config: loadConfig({
        MONGODB_URI: databaseUrl,
        NODE_ENV: 'test',
        WALLET_MOCK: 'false',
        LOG_LEVEL: 'silent',
      }),
    });
    try {
      expect((await real.inject(`${path}/apple.pkpass`)).statusCode).toBe(503);
      expect((await real.inject(`${path}/google`)).statusCode).toBe(503);
    } finally {
      await real.close();
    }
  });

  it('rate-limits enrollment per IP and omits customer details from logs', async () => {
    const result = await enroll('55123466', 'Private Customer');
    await app.inject(result.headers.location!);
    const token = result.headers.location!.split('/')[2]!.split('?')[0]!;
    expect(logs).toContain('/card/:token');
    for (const privateValue of ['Private Customer', '55123466', token])
      expect(logs).not.toContain(privateValue);
    for (let i = 0; i < 19; i++) expect((await enroll('invalid')).statusCode).toBe(400);
    const limited = await enroll('invalid');
    expect(limited.statusCode).toBe(429);
    expect(limited.body).toContain('Please wait a minute');
    expect(limited.headers['retry-after']).toBeDefined();
    const otherIp = await app.inject({
      method: 'POST',
      url: '/join/test-cafe',
      remoteAddress: '192.0.2.5',
      payload: { name: 'Name', phone: 'bad' },
    });
    expect(otherIp.statusCode).toBe(400);
  });
});
