import { createPrivateKey, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PKPass, PassType } from 'passkit-generator';
import sharp from 'sharp';
import { z } from 'zod';
import type { Config } from '../config.js';
import { messages } from '../i18n/index.js';
import type { RenderedCard } from '../render/card.js';
import { defaultIcon } from '../render/defaultIcon.js';
import { publicWalletOrigin } from './origin.js';
import { readUploadedLogo } from '../cards/assets.js';
import { programTitle } from '../cards/presentation.js';
import { createAssetStore, type AssetStore } from '../render/assetStore.js';

export const passTypeIdSchema = z
  .string()
  .max(200)
  .regex(/^pass\.[A-Za-z0-9.-]+$/);
const teamIdSchema = z.string().regex(/^[A-Z0-9]{10}$/);

export interface AppleCredentials {
  passTypeId: string;
  teamId: string;
  signerCert: Buffer;
  signerKey: Buffer;
  wwdr: Buffer;
}
export interface ApplePassIdentity {
  serial: string;
  authenticationToken: string;
}
export interface ApplePassSigner {
  readonly passTypeId: string;
  sign(card: RenderedCard, identity: ApplePassIdentity): Promise<Buffer>;
}

export function validateAppleCredentials(
  credentials: AppleCredentials,
  passphrase?: string,
): AppleCredentials {
  passTypeIdSchema.parse(credentials.passTypeId);
  teamIdSchema.parse(credentials.teamId);
  const certificate = new X509Certificate(credentials.signerCert);
  const wwdr = new X509Certificate(credentials.wwdr);
  const key = createPrivateKey({ key: credentials.signerKey, passphrase });
  const subject = certificate.subject.split('\n');
  const now = Date.now();
  if (
    !subject.includes(`UID=${credentials.passTypeId}`) ||
    !subject.includes(`OU=${credentials.teamId}`) ||
    key.asymmetricKeyType !== 'rsa' ||
    !certificate.checkPrivateKey(key) ||
    !wwdr.ca ||
    !certificate.checkIssued(wwdr) ||
    !certificate.verify(wwdr.publicKey) ||
    [certificate, wwdr].some(
      (cert) => Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) <= now,
    )
  ) {
    throw new Error('APPLE_CERTIFICATE_INVALID');
  }
  return {
    ...credentials,
    signerCert: Buffer.from(certificate.toString()),
    wwdr: Buffer.from(wwdr.toString()),
    signerKey: Buffer.from(key.export({ type: 'pkcs8', format: 'pem' })),
  };
}

export async function loadAppleCredentials(config: Config): Promise<AppleCredentials | null> {
  if (
    !config.APPLE_PASS_TYPE_ID ||
    !config.APPLE_TEAM_ID ||
    (!config.APPLE_SIGNER_CERT_PATH && !config.APPLE_SIGNER_CERT_BASE64) ||
    (!config.APPLE_SIGNER_KEY_PATH && !config.APPLE_SIGNER_KEY_BASE64) ||
    (!config.APPLE_WWDR_CERT_PATH && !config.APPLE_WWDR_CERT_BASE64)
  )
    return null;
  const readCredential = (encoded: string | undefined, path: string | undefined) =>
    encoded ? Promise.resolve(Buffer.from(encoded, 'base64')) : readFile(path!);
  const [signerCert, signerKey, wwdr] = await Promise.all([
    readCredential(config.APPLE_SIGNER_CERT_BASE64, config.APPLE_SIGNER_CERT_PATH),
    readCredential(config.APPLE_SIGNER_KEY_BASE64, config.APPLE_SIGNER_KEY_PATH),
    readCredential(config.APPLE_WWDR_CERT_BASE64, config.APPLE_WWDR_CERT_PATH),
  ]);
  return validateAppleCredentials(
    {
      passTypeId: config.APPLE_PASS_TYPE_ID,
      teamId: config.APPLE_TEAM_ID,
      signerCert,
      signerKey,
      wwdr,
    },
    config.APPLE_SIGNER_KEY_PASSPHRASE,
  );
}

export function appleRgb(hex: string): string {
  return `rgb(${[1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`;
}

export function createAppleSigner(
  credentials: AppleCredentials,
  baseUrl: string,
  cacheDir: string,
  fetchImage: typeof fetch = fetch,
  assets: AssetStore = createAssetStore(cacheDir),
): ApplePassSigner {
  const origin = publicWalletOrigin(baseUrl);
  const logos = new Map<string, { buffer: Buffer; expires: number }>();
  async function logo(url: string | null): Promise<Buffer> {
    if (!url) return Buffer.from(defaultIcon);
    const uploaded = await readUploadedLogo(url, cacheDir, assets);
    if (uploaded) return uploaded;
    const cached = logos.get(url);
    if (cached && cached.expires > Date.now()) return cached.buffer;
    const parsed = z
      .string()
      .url()
      .refine((value) => value.startsWith('https://'))
      .parse(url);
    const response = await fetchImage(parsed, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (
      !response.ok ||
      !response.headers.get('content-type')?.startsWith('image/') ||
      !response.body
    )
      throw new Error('APPLE_LOGO_UNAVAILABLE');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2 * 1024 * 1024) throw new Error('APPLE_LOGO_TOO_LARGE');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    // Rasterize onboarding logos; only PNG buffers enter the pass package.
    const buffer = await sharp(Buffer.concat(chunks), { limitInputPixels: 16000000 })
      .resize(480, 150, { fit: 'inside' })
      .png()
      .toBuffer();
    logos.set(url, { buffer, expires: Date.now() + 3600000 });
    return buffer;
  }
  return {
    passTypeId: credentials.passTypeId,
    async sign(card, identity) {
      card = {
        ...card,
        ...tierState(card.points, card.tiers),
        loyalty: undefined,
      };
      const appearance = membershipPresentation(card.restaurant, card.tiers, card.points, 'en');
      const strip = await assets.read('strip', card.stripHash);
      if (!strip) throw new Error('APPLE_STRIP_MISSING');
      const logoSource = await logo(card.restaurant.logoUrl);
      const buffers: Record<string, Buffer> = {};
      await Promise.all(
        [1, 2, 3].map(async (scale) => {
          const suffix = scale === 1 ? '' : `@${scale}x`;
          buffers[`icon${suffix}.png`] = await sharp(logoSource)
            .resize(29 * scale, 29 * scale, { fit: 'contain', background: card.rank.color })
            .flatten({ background: card.rank.color })
            .png()
            .toBuffer();
          buffers[`logo${suffix}.png`] = await sharp(logoSource)
            .resize(160 * scale, 50 * scale, { fit: 'inside' })
            .png()
            .toBuffer();
          buffers[`strip${suffix}.png`] = await sharp(strip)
            .resize(375 * scale, 123 * scale, { fit: 'contain', background: card.rank.color })
            .png()
            .toBuffer();
        }),
      );
      const pass = new PKPass(
        buffers,
        {
          signerCert: credentials.signerCert,
          signerKey: credentials.signerKey,
          wwdr: credentials.wwdr,
        },
        {
          formatVersion: 1,
          passTypeIdentifier: credentials.passTypeId,
          teamIdentifier: credentials.teamId,
          serialNumber: identity.serial,
          authenticationToken: identity.authenticationToken,
          webServiceURL: origin,
          organizationName: card.restaurant.name,
          logoText: programTitle(card.restaurant),
          description: 'loyalty_description',
          backgroundColor: appleRgb(appearance.background),
          foregroundColor: appleRgb(appearance.foreground),
          labelColor: appleRgb(appearance.foreground),
        },
      );
      const storeCard = new PassType('storeCard');
      storeCard.primaryFields.push({
        key: 'customer',
        label: 'member_label',
        value: card.customerName,
      });
      storeCard.secondaryFields.push(
        { key: 'rank', label: 'rank_label', value: card.rank.name },
        {
          key: 'discount',
          label: 'discount_label',
          value: `${card.rank.discountPct}%`,
        },
      );
      storeCard.auxiliaryFields.push(
        { key: 'points', label: 'points_label', value: card.points },
        {
          key: 'stamps',
          label: 'stamps_label',
          value: 'tier_progress_summary',
        },
      );
      storeCard.backFields.push({
        key: 'website',
        label: 'website_label',
        value: new URL(`/join/${card.restaurant.slug}`, origin).href,
      });
      if (card.service && !card.service.available)
        storeCard.backFields.push({
          key: 'service',
          label: 'service_label',
          value: 'service_unavailable_notice',
        });
      if (card.restaurant.cardTagline)
        storeCard.backFields.push({
          key: 'program',
          label: 'program_message',
          value: card.restaurant.cardTagline,
        });
      pass.types.push(storeCard);
      pass.setBarcodes({
        format: 'PKBarcodeFormatQR',
        message: card.token,
        messageEncoding: 'iso-8859-1',
      });
      for (const lang of ['en', 'ar'] as const) {
        const t = messages[lang];
        pass.localize(lang, {
          loyalty_description: `${t.memberCard} — ${card.restaurant.name}`,
          member_label: t.member,
          rank_label: t.rank,
          discount_label: t.discount,
          points_label: t.points,
          stamps_label: t.stamps,
          website_label: t.restaurantWebsite,
          program_message: t.programMessage,
          service_label: lang === 'ar' ? 'الخدمة غير متاحة' : 'Service unavailable',
          service_unavailable_notice: `${t.serviceUnavailable} ${t.walletServiceNotice}`,
          tier_progress_summary: (() => {
            const model = membershipPresentation(card.restaurant, card.tiers, card.points, lang);
            return model.progressText;
          })(),
        });
      }
      return pass.getAsBuffer();
    },
  };
}
import { tierState } from '../commerce/tiers.js';
import { membershipPresentation } from '../cards/membership.js';
