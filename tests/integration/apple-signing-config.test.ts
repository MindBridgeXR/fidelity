import { it, expect } from 'vitest';
import { isolatedDatabase } from '../helpers/database.js';
import { seedCashierAcceptance } from '../../seed/cashierAcceptance.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createAppleSigner } from '../../src/wallet/apple.js';
import { FakeApnsClient, testCertificates, testPassTypeId } from '../helpers/apple.js';
import { unzipSync } from 'fflate';

it('requires verified public Apple issuance while retaining authenticated updates and stable identities with the configured origin', async () => {
  const w = await isolatedDatabase(),
    f = await seedCashierAcceptance(w.db),
    certs = testCertificates(),
    apns = new FakeApnsClient();
  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: w.url,
    BASE_URL: 'https://wallet.example.test',
    WALLET_MOCK: 'false',
    STRIP_CACHE_DIR: w.cacheDir,
    LOG_LEVEL: 'silent',
  });
  const app = await buildApp({
    db: w.db,
    config,
    apple: { signer: createAppleSigner(certs.credentials, config.BASE_URL, w.cacheDir), apns },
  });
  try {
    const unverified = await w.db.pass.findUniqueOrThrow({ where: { token: f.unverifiedToken } });
    const rejected = await app.inject(`/card/${unverified.token}/apple.pkpass`);
    expect(rejected.statusCode).toBe(403);
    expect(rejected.body).toContain('Mobile verification');
    expect(
      (await w.db.customer.findUniqueOrThrow({ where: { id: unverified.customerId } }))
        .mobileVerifiedAt ?? null,
    ).toBeNull();
    const pass = await w.db.pass.findUniqueOrThrow({ where: { token: f.verifiedToken } });
    const response = await app.inject(`/card/${pass.token}/apple.pkpass`);
    expect(response.statusCode).toBe(403);
    const authenticated = await app.inject({
      url: `/v1/passes/${testPassTypeId}/${pass.appleSerial}`,
      headers: { authorization: `ApplePass ${pass.appleAuthToken}` },
    });
    expect(authenticated.statusCode).toBe(200);
    const files = unzipSync(authenticated.rawPayload),
      payload = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(payload).toMatchObject({
      passTypeIdentifier: testPassTypeId,
      serialNumber: pass.appleSerial,
      authenticationToken: pass.appleAuthToken,
      webServiceURL: config.BASE_URL,
    });
    const update = await app.inject({
      url: `/v1/passes/${testPassTypeId}/${unverified.appleSerial}`,
      headers: { authorization: `ApplePass ${unverified.appleAuthToken}` },
    });
    expect(update.statusCode).toBe(200);
    const unauthorized = await app.inject(`/v1/passes/${testPassTypeId}/${pass.appleSerial}`);
    expect(unauthorized.statusCode).toBe(401);
    expect(await w.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).toMatchObject({
      appleSerial: pass.appleSerial,
      appleAuthToken: pass.appleAuthToken,
      token: pass.token,
    });
  } finally {
    await app.close();
    await w.cleanup();
  }
}, 180000);
