import 'dotenv/config';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { unzipSync } from 'fflate';
import type { RenderedCard } from '../src/render/card.js';
import { loadConfig } from '../src/config.js';
import { loadAppleCredentials, createAppleSigner } from '../src/wallet/apple.js';
import { issuanceOrigin } from '../src/wallet/origin.js';
import { renderStrip } from '../src/render/strip.js';
const rank = {
  id: 'tier',
  restaurantId: 'restaurant',
  name: 'Red',
  minPoints: 0,
  discountPct: 15,
  color: '#C62828',
};
const card: RenderedCard = {
  restaurant: {
    id: 'restaurant',
    slug: 'cafe',
    name: 'Café',
    logoUrl: null,
    cardBackgroundColor: null,
    cardAccentColor: null,
    heroUrl: null,
    billingPolicy: null,
    activeTierProgramId: null,
    activeTierProgramRevision: null,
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
    iconSvg: null,
    tiers: [rank],
  },
  tiers: [rank],
  rank,
  points: 1,
  iconsFilled: 1,
  stripHash: 'a'.repeat(64),
  token: 'A'.repeat(22),
  version: '42',
  googleObjectId: 'google-id',
  customerName: 'عائشة',
};
const identity = {
  serial: 'e994b667-3231-4d48-b20a-9f155bfcf482',
  authenticationToken: 'B'.repeat(43),
};

try {
  const config = loadConfig();
  const credentials = await loadAppleCredentials(config);
  assert.ok(credentials);
  const cert = new X509Certificate(credentials.signerCert);
  const wwdr = new X509Certificate(credentials.wwdr);
  execFileSync(
    'openssl',
    [
      'verify',
      '-CAfile',
      new URL('./certificates/apple-root-ca.pem', import.meta.url).pathname,
      '-untrusted',
      config.APPLE_WWDR_CERT_PATH!,
      config.APPLE_SIGNER_CERT_PATH!,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const strip = await renderStrip({
    stampCount: 8,
    filled: 1,
    filledColor: '#FFFFFF',
    emptyColor: '#E79E9E',
    bgColor: '#C62828',
  });
  // Synthetic identity only. No customer records, files, SMS, callbacks or worker are used.
  const assets = { read: async () => strip, write: async () => {} };
  const signer = createAppleSigner(credentials, 'https://offline.example', '', fetch, assets);
  const buffer = await signer.sign(card, identity);
  const files = unzipSync(buffer);
  const payload = JSON.parse(Buffer.from(files['pass.json']!).toString());
  assert.equal(payload.passTypeIdentifier, config.APPLE_PASS_TYPE_ID);
  assert.equal(payload.teamIdentifier, config.APPLE_TEAM_ID);
  assert.equal(payload.serialNumber, identity.serial);
  assert.equal(payload.barcodes[0].message, card.token);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      'openssl',
      [
        'cms',
        '-verify',
        '-binary',
        '-inform',
        'DER',
        '-in',
        '/dev/stdin',
        '-content',
        '/dev/fd/3',
        '-CAfile',
        new URL('./certificates/apple-root-ca.pem', import.meta.url).pathname,
        '-purpose',
        'any',
      ],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
    );
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.resume();
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 && Buffer.concat(output).equals(Buffer.from(files['manifest.json']!))
        ? resolve()
        : reject(new Error('SIGNATURE_INVALID')),
    );
    child.stdin.end(files.signature!);
    (child.stdio[3] as import('node:stream').Writable).end(files['manifest.json']!);
  });
  let publicOriginConfigured = false;
  try {
    issuanceOrigin(config.BASE_URL);
    publicOriginConfigured = true;
  } catch {
    /* Remain disabled. */
  }
  console.log(
    JSON.stringify({
      certificateIdentifiersMatch: true,
      encryptedKeyMatches: true,
      certificateChainValid: true,
      certificateExpires: cert.validTo,
      intermediateExpires: wwdr.validTo,
      signedSyntheticPass: true,
      pkcs7SignatureVerified: true,
      artifactPersisted: false,
      publicOriginConfigured,
      mockMode: config.WALLET_MOCK,
      liveDataTouched: false,
    }),
  );
} catch {
  console.error(
    'APPLE_SIGNING_CHECK_FAILED: check credential settings and public Apple root file; no secret values were logged.',
  );
  process.exitCode = 1;
}
