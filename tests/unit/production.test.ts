import { expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { productionConfig } from '../../src/ops/production-config.js';
import { createAssetStore } from '../../src/render/assetStore.js';

const env = () => ({
  NODE_ENV: 'production',
  HOST: '0.0.0.0',
  PORT: '3000',
  TRUST_PROXY_HOPS: '1',
  ASSET_STORAGE: 'database',
  WALLET_MOCK: 'false',
  PUBLIC_HOST: 'app.joinfidelity.site',
  BASE_URL: 'https://app.joinfidelity.site',
  MONGODB_URI: 'mongodb+srv://test:synthetic@unit.mongodb.net/fidelity',
  SESSION_SECRET: randomBytes(32).toString('hex'),
  TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
  TWILIO_AUTH_TOKEN: randomBytes(16).toString('hex'),
  TWILIO_VERIFY_SERVICE_SID: `VA${'b'.repeat(32)}`,
  TWILIO_VERIFY_ALLOWED_COUNTRIES: 'QA,TN,DZ',
  APPLE_TEAM_ID: 'Q69L6F3CJM',
  APPLE_PASS_TYPE_ID: 'pass.com.mindbridgexr.fidelity',
  APPLE_SIGNER_CERT_PATH: '/run/credentials/signerCert.fixed.pem',
  APPLE_SIGNER_KEY_PATH: '/run/credentials/signerKey.pem',
  APPLE_WWDR_CERT_PATH: '/run/credentials/wwdr.pem',
  APPLE_SIGNER_KEY_PASSPHRASE: randomBytes(16).toString('hex'),
});
it('accepts the intended HTTPS, single-proxy, Atlas-persistent real provider configuration offline', () => {
  expect(productionConfig(env())).toMatchObject({
    ASSET_STORAGE: 'database',
    TRUST_PROXY_HOPS: 1,
    WALLET_MOCK: false,
  });
});
it('requires file-mounted Google credentials only when the optional provider is enabled', () => {
  const google = {
    ...env(),
    GOOGLE_WALLET_ENABLED: 'true',
    GOOGLE_ISSUER_ID: '3388000000023264826',
    GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/run/credentials/google-service-account.json',
  };
  expect(productionConfig(google).GOOGLE_ISSUER_ID).toBe('3388000000023264826');
  expect(() => productionConfig({ ...google, GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '' })).toThrow();
  expect(() =>
    productionConfig({ ...google, GOOGLE_SERVICE_ACCOUNT_JSON_PATH: 'relative.json' }),
  ).toThrow();
  expect(() =>
    productionConfig({ ...google, GOOGLE_SERVICE_ACCOUNT_JSON: 'embedded-secret' }),
  ).toThrow();
  expect(
    productionConfig({
      ...google,
      GOOGLE_WALLET_ENABLED: 'false',
      GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '',
    }).GOOGLE_WALLET_ENABLED,
  ).toBe(false);
});
it('rejects unsafe deployment and incomplete real-provider configuration before startup', () => {
  for (const replacement of [
    { BASE_URL: 'http://app.joinfidelity.site' },
    { PUBLIC_HOST: 'other.joinfidelity.site' },
    { ASSET_STORAGE: 'filesystem' },
    { TRUST_PROXY_HOPS: '0' },
    { WALLET_MOCK: 'true' },
    { MONGODB_URI: 'mongodb://localhost:27017/fidelity' },
    { APPLE_SIGNER_KEY_PATH: 'relative/key.pem' },
    { TWILIO_AUTH_TOKEN: '' },
    { TWILIO_VERIFY_ALLOWED_COUNTRIES: '' },
    { APPLE_SIGNER_KEY_PASSPHRASE: '' },
    { APPLE_SIGNER_KEY_BASE64: 'embedded-credential' },
  ])
    expect(() => productionConfig({ ...env(), ...replacement })).toThrow();
});
it('restores durable asset bytes from the database after losing the entire local cache', async () => {
  // Unit adapter only; no local or real MongoDB database is created.
  const stored = new Map<string, Uint8Array>();
  const database = {
    storedAsset: {
      createMany: async ({ data }: { data: { key: string; content: Uint8Array }[] }) => {
        for (const entry of data) stored.set(entry.key, entry.content);
        return { count: data.length };
      },
      findUnique: async ({ where }: { where: { key: string } }) => {
        const content = stored.get(where.key);
        return content ? { key: where.key, content } : null;
      },
    },
  } as unknown as Parameters<typeof createAssetStore>[1];
  const cache = await mkdtemp(join(tmpdir(), 'fidelity-assets-unit-'));
  const key = 'a'.repeat(64),
    bytes = Buffer.from('synthetic branding asset');
  try {
    await createAssetStore(cache, database).write('logo', key, bytes);
    await rm(cache, { recursive: true, force: true });
    expect(await createAssetStore(cache, database).read('logo', key)).toEqual(bytes);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});
