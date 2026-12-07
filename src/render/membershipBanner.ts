import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createAssetStore, type AssetStore } from './assetStore.js';
import { mixColors } from './colors.js';
import { readUploadedLogo } from '../cards/assets.js';
import { themeDecoration } from '../cards/themes.js';

/** Decorative branding plus a meter; all essential values also remain native text. */
export async function membershipBanner(
  input: {
    background: string;
    accent: string;
    theme: Parameters<typeof themeDecoration>[0];
    percent: number;
    heroUrl?: string | null;
  },
  directory: string,
  assets: AssetStore = createAssetStore(directory),
) {
  const percent = Math.max(0, Math.min(100, input.percent));
  const hero = input.heroUrl ? await readUploadedLogo(input.heroUrl, directory, assets) : null;
  const hash = createHash('sha256')
    .update(
      JSON.stringify({ ...input, heroUrl: undefined, percent, version: 'membership-banner-1' }),
    )
    .update(hero ?? Buffer.alloc(0))
    .digest('hex');
  const cached = await assets.read('strip', hash);
  if (cached) return { hash, buffer: cached };
  const soft = mixColors(input.background, input.accent, 0.12);
  const decoration = themeDecoration(input.theme, input.accent);
  const fallback = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1125" height="432"><rect width="1125" height="432" fill="${input.background}"/><ellipse cx="560" cy="178" rx="400" ry="138" fill="${soft}"/><path d="M90 255Q340 40 558 184T1040 114M122 302Q360 94 580 226T1020 173" fill="none" stroke="${input.accent}" stroke-width="40" opacity=".22"/><path d="M210 268Q405 80 606 192T948 113" fill="none" stroke="${input.accent}" stroke-width="22" opacity=".65"/><circle cx="886" cy="78" r="19" fill="${input.accent}"/><circle cx="246" cy="91" r="8" fill="${input.accent}"/>${decoration ?? ''}</svg>`,
  );
  const base = await sharp(fallback).png().toBuffer();
  const image = hero
    ? await sharp(hero).resize(1125, 320, { fit: 'cover' }).png().toBuffer()
    : null;
  const meter = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1125" height="432"><rect x="65" y="369" width="995" height="18" rx="9" fill="${soft}"/>${percent > 0 ? `<rect x="65" y="369" width="${(995 * percent) / 100}" height="18" rx="9" fill="${input.accent}"/>` : ''}</svg>`,
  );
  const buffer = await sharp(base)
    .composite([
      ...(image ? [{ input: image, left: 0, top: 0 }] : []),
      { input: meter, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();
  await assets.write('strip', hash, buffer);
  return { hash, buffer };
}
