import { createHash, createPrivateKey, X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAppleSigner,
  loadAppleCredentials,
  validateAppleCredentials,
} from '../../src/wallet/apple.js';
import { appleValidators } from '../../src/wallet/appleValidators.js';
import { loadConfig } from '../../src/config.js';
import type { RenderedCard } from '../../src/render/card.js';
import { renderStrip } from '../../src/render/strip.js';
import { testCertificates, testPassTypeId, testTeamId } from '../helpers/apple.js';

describe('Apple Wallet pass packages', () => {
  let directory: string;
  let certificates: ReturnType<typeof testCertificates>;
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
  beforeAll(async () => {
    certificates = testCertificates();
    directory = await mkdtemp(join(tmpdir(), 'fidelity-apple-unit-'));
    const strip = await renderStrip({
      stampCount: 8,
      filled: 1,
      filledColor: '#FFFFFF',
      emptyColor: '#E79E9E',
      bgColor: '#C62828',
    });
    await writeFile(join(directory, `${card.stripHash}.png`), strip);
  });
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('generates a store card with stable identity, localized fields, QR and retina images', async () => {
    const signer = createAppleSigner(
      certificates.credentials,
      'https://loyalty.example',
      directory,
    );
    const buffer = await signer.sign(card, identity);
    const files = unzipSync(buffer);
    const pass = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(pass).toMatchObject({
      formatVersion: 1,
      passTypeIdentifier: testPassTypeId,
      teamIdentifier: testTeamId,
      serialNumber: identity.serial,
      authenticationToken: identity.authenticationToken,
      webServiceURL: 'https://loyalty.example',
      organizationName: 'Café',
      backgroundColor: 'rgb(245, 242, 234)',
      storeCard: {
        primaryFields: [{ key: 'customer', value: 'عائشة' }],
        secondaryFields: [
          { key: 'rank', value: 'Red' },
          { key: 'discount', value: '15%' },
        ],
      },
      barcodes: [
        { format: 'PKBarcodeFormatQR', message: card.token, messageEncoding: 'iso-8859-1' },
      ],
    });
    expect(JSON.stringify(pass)).not.toContain('phone');
    expect(pass.barcodes[0].message).not.toBe(identity.authenticationToken);
    for (const scale of [1, 2, 3]) {
      const suffix = scale === 1 ? '' : `@${scale}x`;
      expect(await sharp(Buffer.from(files[`strip${suffix}.png`]!)).metadata()).toMatchObject({
        width: 375 * scale,
        height: 123 * scale,
        format: 'png',
      });
      expect(await sharp(Buffer.from(files[`icon${suffix}.png`]!)).metadata()).toMatchObject({
        width: 29 * scale,
        height: 29 * scale,
      });
      expect(files[`logo${suffix}.png`]).toBeDefined();
    }
    expect(Buffer.from(files['ar.lproj/pass.strings']!).toString()).toContain('حامل البطاقة');
    expect(files['en.lproj/pass.strings']).toBeDefined();
    expect(files.signature!.byteLength).toBeGreaterThan(1000);
    const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString()) as Record<
      string,
      string
    >;
    for (const [name, hash] of Object.entries(manifest))
      expect(createHash('sha1').update(files[name]!).digest('hex')).toBe(hash);
    expect(Object.keys(manifest).sort()).toEqual(
      Object.keys(files)
        .filter((name) => !['manifest.json', 'signature'].includes(name))
        .sort(),
    );
  });

  it('updates the rank/color without changing serial or authentication secret', async () => {
    const signer = createAppleSigner(
      certificates.credentials,
      'https://loyalty.example',
      directory,
    );
    const files = unzipSync(
      await signer.sign(
        {
          ...card,
          points: 2,
          tiers: [
            rank,
            { ...rank, minPoints: 2, name: 'Bronze', color: '#8D6E63', discountPct: 20 },
          ],
          rank: { ...rank, name: 'Bronze', color: '#8D6E63', discountPct: 20 },
        },
        identity,
      ),
    );
    const pass = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(pass.serialNumber).toBe(identity.serial);
    expect(pass.authenticationToken).toBe(identity.authenticationToken);
    expect(pass.backgroundColor).toBe('rgb(245, 242, 234)');
    expect(pass.storeCard.secondaryFields[1].value).toBe('20%');
  });

  it('loads the configured logo once and embeds image bytes rather than remote links', async () => {
    const image = await sharp({
      create: { width: 40, height: 40, channels: 4, background: '#112233' },
    })
      .png()
      .toBuffer();
    const fetchImage = vi
      .fn()
      .mockResolvedValue(
        new Response(new Uint8Array(image), { headers: { 'content-type': 'image/png' } }),
      );
    const signer = createAppleSigner(
      certificates.credentials,
      'https://loyalty.example',
      directory,
      fetchImage,
    );
    const configured = {
      ...card,
      restaurant: { ...card.restaurant, logoUrl: 'https://images.example/logo.png' },
    };
    const first = unzipSync(await signer.sign(configured, identity));
    await signer.sign(configured, identity);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(first['logo.png']).toBeDefined();
    expect(Buffer.from(first['pass.json']!).toString()).not.toContain('images.example');
    const unavailable = createAppleSigner(
      certificates.credentials,
      'https://loyalty.example',
      directory,
      vi.fn().mockResolvedValue(new Response('bad', { status: 503 })),
    );
    await expect(unavailable.sign(configured, identity)).rejects.toThrow('APPLE_LOGO_UNAVAILABLE');
  });
  it('embeds uploaded local logos and published program copy without an external fetch', async () => {
    const key = 'b'.repeat(64);
    const image = await sharp({
      create: { width: 64, height: 64, channels: 4, background: '#12677B' },
    })
      .png()
      .toBuffer();
    await mkdir(join(directory, 'logos'), { recursive: true });
    await writeFile(join(directory, 'logos', `${key}.png`), image);
    const fetching = vi.fn();
    const signer = createAppleSigner(
      certificates.credentials,
      'https://loyalty.example',
      directory,
      fetching,
    );
    const files = unzipSync(
      await signer.sign(
        {
          ...card,
          restaurant: {
            ...card.restaurant,
            programName: 'Tea Club',
            cardTagline: 'See you tomorrow.',
            logoUrl: `/assets/logos/${key}.png`,
          },
        },
        identity,
      ),
    );
    const data = JSON.parse(Buffer.from(files['pass.json']!).toString());
    expect(data.logoText).toBe('Tea Club');
    expect(
      data.storeCard.backFields.find((field: { key: string }) => field.key === 'program').value,
    ).toBe('See you tomorrow.');
    expect(fetching).not.toHaveBeenCalled();
    expect((await sharp(Buffer.from(files['logo.png']!)).metadata()).format).toBe('png');
  });

  it('validates certificate identity, chain, private key and HTTPS configuration', () => {
    expect(() =>
      validateAppleCredentials({ ...certificates.credentials, teamId: 'OTHERTEAM1' }),
    ).toThrow();
    expect(() =>
      validateAppleCredentials({ ...certificates.credentials, passTypeId: 'pass.com.other' }),
    ).toThrow();
    expect(() =>
      validateAppleCredentials({
        ...certificates.credentials,
        signerKey: Buffer.from('not-a-key'),
      }),
    ).toThrow();
    expect(() =>
      validateAppleCredentials({ ...certificates.credentials, wwdr: certificates.root }),
    ).toThrow();
    expect(() =>
      createAppleSigner(certificates.credentials, 'http://localhost:3000', directory),
    ).toThrow();
  });

  it('handles absent credentials and accepts DER certificates with a matching key', async () => {
    const config = loadConfig({ MONGODB_URI: 'mongodb://localhost:27017/test?replicaSet=rs0' });
    expect(await loadAppleCredentials(config)).toBeNull();
    const paths = {
      cert: join(directory, 'pass.cer'),
      key: join(directory, 'key.pem'),
      wwdr: join(directory, 'wwdr.cer'),
    };
    await writeFile(paths.cert, new X509Certificate(certificates.credentials.signerCert).raw);
    await writeFile(paths.key, certificates.credentials.signerKey);
    await writeFile(paths.wwdr, new X509Certificate(certificates.credentials.wwdr).raw);
    const loaded = await loadAppleCredentials({
      ...config,
      APPLE_PASS_TYPE_ID: testPassTypeId,
      APPLE_TEAM_ID: testTeamId,
      APPLE_SIGNER_CERT_PATH: paths.cert,
      APPLE_SIGNER_KEY_PATH: paths.key,
      APPLE_WWDR_CERT_PATH: paths.wwdr,
    });
    expect(loaded?.signerCert.toString()).toContain('BEGIN CERTIFICATE');
  });
  it('accepts base64 certificate/key secrets without filesystem credentials', async () => {
    const loaded = await loadAppleCredentials({
      ...loadConfig({ MONGODB_URI: 'mongodb://localhost:27017/test?replicaSet=rs0' }),
      APPLE_PASS_TYPE_ID: testPassTypeId,
      APPLE_TEAM_ID: testTeamId,
      APPLE_SIGNER_CERT_BASE64: certificates.credentials.signerCert.toString('base64'),
      APPLE_SIGNER_KEY_BASE64: certificates.credentials.signerKey.toString('base64'),
      APPLE_WWDR_CERT_BASE64: certificates.credentials.wwdr.toString('base64'),
    });
    expect(loaded?.passTypeId).toBe(testPassTypeId);
  });
  it('loads an encrypted PEM using the server-side passphrase and signs without exposing or modifying it', async () => {
    const passphrase = 'synthetic-unit-test-passphrase';
    const encrypted = createPrivateKey(certificates.credentials.signerKey).export({
      type: 'pkcs8',
      format: 'pem',
      cipher: 'aes-256-cbc',
      passphrase,
    });
    const keyPath = join(directory, 'encrypted-test-key.pem');
    await writeFile(keyPath, encrypted, { mode: 0o600 });
    const base = loadConfig({
      MONGODB_URI: 'mongodb://localhost:27017/test?replicaSet=rs0',
      APPLE_PASS_TYPE_ID: testPassTypeId,
      APPLE_TEAM_ID: testTeamId,
      APPLE_SIGNER_CERT_BASE64: certificates.credentials.signerCert.toString('base64'),
      APPLE_WWDR_CERT_BASE64: certificates.credentials.wwdr.toString('base64'),
      APPLE_SIGNER_KEY_PATH: keyPath,
      APPLE_SIGNER_KEY_PASSPHRASE: passphrase,
    });
    const loaded = await loadAppleCredentials(base);
    expect(loaded).not.toBeNull();
    expect(
      (await createAppleSigner(loaded!, 'https://loyalty.example', directory).sign(card, identity))
        .length,
    ).toBeGreaterThan(1000);
    await expect(
      loadAppleCredentials({ ...base, APPLE_SIGNER_KEY_PASSPHRASE: undefined }),
    ).rejects.toThrow();
    await expect(
      loadAppleCredentials({ ...base, APPLE_SIGNER_KEY_PASSPHRASE: 'incorrect-test-value' }),
    ).rejects.toThrow();
  });
});

describe('Apple conditional request validators', () => {
  const modified = new Date('2026-10-11T12:00:10.100Z');
  const later = new Date('2026-10-11T12:00:12Z');
  it('returns a stable Last-Modified and honors If-Modified-Since', () => {
    const initial = appleValidators('42', modified, {}, later);
    expect(initial.lastModified).toBe('Sun, 11 Oct 2026 12:00:10 GMT');
    expect(
      appleValidators('42', modified, { ifModifiedSince: initial.lastModified }, later).notModified,
    ).toBe(true);
    expect(
      appleValidators(
        '43',
        new Date('2026-10-11T12:00:11Z'),
        { ifModifiedSince: initial.lastModified },
        later,
      ).notModified,
    ).toBe(false);
    expect(appleValidators('42', modified, { ifModifiedSince: 'invalid' }, later).notModified).toBe(
      false,
    );
  });
  it('omits same-second/future Last-Modified while allowing exact version ETags', () => {
    const current = new Date('2026-10-11T12:00:10.900Z');
    expect(
      appleValidators(
        '42',
        modified,
        { ifModifiedSince: 'Sun, 11 Oct 2026 12:00:10 GMT' },
        current,
      ),
    ).toMatchObject({ notModified: false, lastModified: undefined });
    expect(
      appleValidators('42', modified, { ifNoneMatch: '"apple-42"' }, current).notModified,
    ).toBe(true);
    expect(
      appleValidators(
        '43',
        modified,
        { ifNoneMatch: 'W/"apple-42"', ifModifiedSince: later.toUTCString() },
        later,
      ).notModified,
    ).toBe(false);
    expect(
      appleValidators('42', new Date(later.getTime() + 1000), {}, later).lastModified,
    ).toBeUndefined();
  });
});
