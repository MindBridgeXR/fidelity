import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import {
  createGoogleClient,
  GoogleRequestError,
  publicWalletOrigin,
  retryableGoogleError,
  saveLinkSigner,
} from '../../src/wallet/google.js';
import { googlePayload } from '../../src/wallet/payload.js';
import type { RenderedCard } from '../../src/render/card.js';
import { walletPanel } from '../../src/views/wallet.js';

const sdk = vi.hoisted(() => ({
  constructor: vi.fn(),
  getClass: vi.fn(),
  insertClass: vi.fn(),
  patchClass: vi.fn(),
  insertObject: vi.fn(),
  patchObject: vi.fn(),
}));
vi.mock('googleapis/build/src/apis/walletobjects/v1.js', () => ({
  walletobjects_v1: {
    Walletobjects: class {
      loyaltyclass = { get: sdk.getClass, insert: sdk.insertClass, patch: sdk.patchClass };
      loyaltyobject = { insert: sdk.insertObject, patch: sdk.patchObject };
      constructor(options: unknown) {
        sdk.constructor(options);
      }
    },
  },
}));

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credentials = {
  type: 'service_account',
  client_email: 'wallet@test-project.iam.gserviceaccount.com',
  private_key_id: 'test-key',
  private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const tier = {
  id: 'tier',
  restaurantId: 'restaurant-1',
  minPoints: 10,
  name: 'Bronze',
  discountPct: 20,
  color: '#8D6E63',
};
const card: RenderedCard = {
  restaurant: {
    id: 'restaurant-1',
    slug: 'demo',
    name: 'Demo Café',
    brandColor: '#C62828',
    stampCount: 8,
    defaultCountry: 'QA',
    timeZone: 'UTC',
    programName: null,
    cardTagline: null,
    cardTheme: 'classic',
    stampIcon: 'cup',
    cardRevision: 0,
    currentLoyaltyProgramId: null,
    currentLoyaltyProgram: null,
    status: 'ACTIVE',
    currency: null,
    purchaseMode: false,
    menuRevision: 0,
    cooldownSeconds: 120,
    logoUrl: null,
    cardBackgroundColor: null,
    cardAccentColor: null,
    heroUrl: null,
    billingPolicy: null,
    activeTierProgramId: null,
    activeTierProgramRevision: null,
    iconSvg: null,
    tiers: [{ ...tier, minPoints: 0, discountPct: 15, name: 'Member' }, tier],
  },
  tiers: [{ ...tier, minPoints: 0, discountPct: 15, name: 'Member' }, tier],
  rank: tier,
  points: 10,
  iconsFilled: 2,
  customerName: 'Private Customer',
  token: 'A'.repeat(22),
  googleObjectId: 'opaque-object-id',
  version: '42',
  stripHash: 'a'.repeat(64),
};

describe('Google Wallet payload and JWT', () => {
  it('uses a merchant/program class and the exact existing opaque QR token', () => {
    const result = googlePayload(card, '123', 'https://loyalty.example');
    expect(result.classId).toMatch(/^123\.fidelity_[a-f0-9]{64}$/);
    expect(result.loyaltyClass).toMatchObject({
      reviewStatus: 'UNDER_REVIEW',
      hexBackgroundColor: '#F5F2EA',
      issuerName: 'Fidelity by MindbridgeXR',
    });
    expect(result.loyaltyObject).toMatchObject({
      id: '123.opaque-object-id',
      classId: result.classId,
      state: 'ACTIVE',
      accountName: 'Private Customer',
      barcode: { type: 'QR_CODE', value: 'A'.repeat(22) },
      loyaltyPoints: { balance: { int: 10 } },
    });
    expect(result.loyaltyObject).not.toHaveProperty('hexBackgroundColor');
    expect(result.loyaltyObject.heroImage?.sourceUri?.uri).toBe(
      `https://loyalty.example/assets/google/merchants/restaurant-1/hero.png?v=0`,
    );
    expect(result.loyaltyClass.programLogo?.sourceUri?.uri).toBe(
      'https://loyalty.example/assets/google/merchants/restaurant-1/logo.png?v=0',
    );
    expect(
      result.loyaltyObject.textModulesData?.find((entry) => entry.id === 'discount'),
    ).toMatchObject({ body: '20%', localizedHeader: { translatedValues: [{ language: 'ar' }] } });
    expect(JSON.stringify(result)).not.toContain('phone');
  });
  it('keeps objects stable through rank-up and uses the configured logo', () => {
    const before = googlePayload(card, '123', 'https://loyalty.example');
    const after = googlePayload(
      {
        ...card,
        rank: { ...tier, minPoints: 25, name: 'Silver', color: '#78909C' },
        points: 25,
        tiers: [
          ...card.tiers,
          { ...tier, minPoints: 25, discountPct: 25, name: 'Silver', color: '#78909C' },
        ],
        restaurant: { ...card.restaurant, logoUrl: 'https://images.example/logo.png' },
      },
      '123',
      'https://loyalty.example',
    );
    expect(after.objectId).toBe(before.objectId);
    expect(after.classId).toBe(before.classId);
    expect(after.loyaltyClass.programLogo?.sourceUri?.uri).toBe(
      'https://loyalty.example/assets/google/merchants/restaurant-1/logo.png?v=0',
    );
    expect(after.loyaltyClass.hexBackgroundColor).toBe('#F5F2EA');
  });
  it('uses published program branding and public URLs for uploaded logos', () => {
    const result = googlePayload(
      {
        ...card,
        restaurant: {
          ...card.restaurant,
          programName: 'Tea Club',
          cardTagline: 'See you tomorrow.',
          logoUrl: `/assets/logos/${'b'.repeat(64)}.png`,
        },
      },
      '123',
      'https://loyalty.example',
    );
    expect(result.loyaltyClass.programName).toContain('Tea Club');
    expect(result.loyaltyClass.issuerName).toBe('Fidelity by MindbridgeXR');
    expect(result.loyaltyClass.programLogo?.sourceUri?.uri).toBe(
      'https://loyalty.example/assets/google/merchants/restaurant-1/logo.png?v=0',
    );
    expect(
      result.loyaltyObject.textModulesData?.find((field) => field.id === 'program')?.body,
    ).toBe('See you tomorrow.');
  });
  it('signs a short reference-only RS256 JWT with service-account identity and origin', () => {
    const link = saveLinkSigner(credentials, 'https://loyalty.example')('123.object', 1700000000);
    const jwt = link.split('/save/')[1]!;
    const [header, payload, signature] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
      kid: 'test-key',
    });
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      iss: credentials.client_email,
      aud: 'google',
      typ: 'savetowallet',
      iat: 1700000000,
      exp: 1700003600,
      origins: ['https://loyalty.example'],
      payload: { loyaltyObjects: [{ id: '123.object' }] },
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${header}.${payload}`),
        pair.publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
    expect(link.length).toBeLessThan(1800);
    expect(link).not.toContain(card.token);
    expect(link).not.toContain(card.customerName);
    expect(link).not.toContain('PRIVATE KEY');
  });
  it('keeps shared-program merchant classes distinct and marks revoked memberships inactive', () => {
    const first = googlePayload(
      { ...card, restaurant: { ...card.restaurant, activeTierProgramId: 'shared-program' } },
      '3388000000023264826',
      'https://app.joinfidelity.site',
    );
    const other = googlePayload(
      {
        ...card,
        restaurant: {
          ...card.restaurant,
          id: 'another-merchant',
          activeTierProgramId: 'shared-program',
        },
      },
      '3388000000023264826',
      'https://app.joinfidelity.site',
    );
    expect(first.classId).not.toBe(other.classId);
    expect(first.objectId).toBe('3388000000023264826.opaque-object-id');
    expect(
      googlePayload({ ...card, membershipVerified: false }, '123', 'https://app.joinfidelity.site')
        .loyaltyObject.state,
    ).toBe('INACTIVE');
    expect(first.loyaltyObject.textModulesData?.find((f) => f.id === 'progress')?.body).toBe(
      'Highest tier reached',
    );
  });
  it('rejects invalid keys and non-public/non-origin wallet URLs', () => {
    expect(() =>
      saveLinkSigner({ ...credentials, private_key: 'invalid' }, 'https://loyalty.example'),
    ).toThrow();
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(() =>
      saveLinkSigner(
        {
          ...credentials,
          private_key: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        },
        'https://loyalty.example',
      ),
    ).toThrow('GOOGLE_RSA_KEY_REQUIRED');
    for (const url of [
      'http://loyalty.example',
      'https://localhost',
      'https://127.0.0.1',
      'https://[::1]',
      'https://loyalty.example/path',
      'https://loyalty.example/?x=y',
      'https://user:pass@loyalty.example',
    ]) {
      expect(() => publicWalletOrigin(url)).toThrow();
    }
  });
  it('shows platform-specific links and labels mock previews honestly', () => {
    const options = { googleMode: 'live' as const, appleMode: 'unavailable' as const };
    expect(walletPanel(card.token, 'en', { ...options, userAgent: 'Android' })).toContain(
      'Add to Google Wallet',
    );
    expect(walletPanel(card.token, 'en', { ...options, userAgent: 'iPhone' })).not.toContain(
      'id="google-wallet"',
    );
    const mock = walletPanel(card.token, 'ar', { googleMode: 'mock', appleMode: 'mock' });
    expect(mock).toContain('معاينة Google Wallet');
    expect(mock).toContain('id="apple-wallet"');
    const preview = walletPanel(card.token, 'en', { ...options, preview: 'google' });
    expect(preview).toContain('No card is saved to a wallet');
    expect(preview).not.toContain('id="google-wallet"');
  });
});

describe('Google REST adapter', () => {
  let directory: string;
  let path: string;
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'fidelity-google-'));
    path = join(directory, 'account.json');
    await writeFile(path, JSON.stringify(credentials));
  });
  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    for (const method of [
      sdk.getClass,
      sdk.insertClass,
      sdk.patchClass,
      sdk.insertObject,
      sdk.patchObject,
    ])
      method.mockReset().mockResolvedValue({ data: {} });
  });
  const config = () =>
    loadConfig({
      MONGODB_URI: 'mongodb://localhost:27017/test?replicaSet=rs0',
      BASE_URL: 'https://wallet.fidelity-demo.com',
      GOOGLE_WALLET_ENABLED: 'true',
      GOOGLE_ISSUER_ID: '123',
      GOOGLE_SERVICE_ACCOUNT_JSON_PATH: path,
      WALLET_MOCK: 'false',
    });
  it('does not initialize API auth when credentials are missing', async () => {
    expect(
      await createGoogleClient(
        loadConfig({ MONGODB_URI: 'mongodb://localhost:27017/test?replicaSet=rs0' }),
      ),
    ).toBeNull();
    expect(sdk.constructor).not.toHaveBeenCalled();
  });
  it('ignores invalid Google files when disabled and preserves the long issuer as a string', async () => {
    const disabled = {
      ...config(),
      GOOGLE_WALLET_ENABLED: false,
      GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/missing/private.json',
      GOOGLE_ISSUER_ID: '3388000000023264826',
    };
    expect(disabled.GOOGLE_ISSUER_ID).toBe('3388000000023264826');
    expect(await createGoogleClient(disabled)).toBeNull();
    expect(sdk.constructor).not.toHaveBeenCalled();
  });
  it('uses the issuer OAuth scope, correct resource methods, and bounded requests', async () => {
    const client = (await createGoogleClient(config()))!;
    expect(sdk.constructor.mock.calls[0]![0].auth.scopes).toEqual([
      'https://www.googleapis.com/auth/wallet_object.issuer',
    ]);
    await client.getClass('123.class');
    await client.insertClass({ id: '123.class' });
    await client.patchClass('123.class', { hexBackgroundColor: '#123456' });
    await client.insertObject({ id: '123.object' });
    await client.patchObject('123.object', { classId: '123.next' });
    expect(sdk.getClass).toHaveBeenCalledWith(
      { resourceId: '123.class' },
      { timeout: 10000, retry: false },
    );
    expect(sdk.patchObject).toHaveBeenCalledWith(
      { resourceId: '123.object', requestBody: { classId: '123.next' } },
      { timeout: 10000, retry: false },
    );
    expect(client.saveUrl('123.object')).toMatch(/^https:\/\/pay.google.com\/gp\/v\/save\//);
  });
  it('requires a private credentials file instead of an inline secret', async () => {
    await expect(
      createGoogleClient({
        ...config(),
        GOOGLE_SERVICE_ACCOUNT_JSON_PATH: undefined,
        GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(credentials),
      }),
    ).rejects.toThrow('GOOGLE_CONFIGURATION_INVALID');
  });
  it('strips SDK request bodies, URLs and credentials from thrown errors', async () => {
    sdk.patchObject.mockRejectedValueOnce({
      response: { status: 429, data: 'Private Customer' },
      config: { headers: { Authorization: 'Bearer secret' } },
    });
    const client = (await createGoogleClient(config()))!;
    const error = await client.patchObject('123.object', {}).catch((error: unknown) => error);
    expect(error).toEqual(new GoogleRequestError(429));
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(retryableGoogleError(error)).toBe(true);
    expect(retryableGoogleError(new GoogleRequestError(400))).toBe(false);
    expect(retryableGoogleError(new GoogleRequestError(403))).toBe(false);
    expect(retryableGoogleError(new GoogleRequestError(503))).toBe(true);
    expect(retryableGoogleError(new GoogleRequestError())).toBe(true);
  });
});
