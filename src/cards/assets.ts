import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { AppError } from '../errors.js';
import { createAssetStore, type AssetStore } from '../render/assetStore.js';

export const maximumLogoBytes = 3 * 1024 * 1024;
export const allowedLogoTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const logoPathPattern = /^\/assets\/logos\/([a-f0-9]{64})\.png$/;

export async function storeRestaurantLogo(
  db: PrismaClient,
  restaurantId: string,
  input: Buffer,
  contentType: string,
  cacheDir: string,
  assets: AssetStore = createAssetStore(cacheDir),
  kind: 'logo' | 'hero' = 'logo',
) {
  if (!allowedLogoTypes.has(contentType))
    throw new AppError(415, 'UNSUPPORTED_LOGO', 'designerLogoFormat');
  if (input.length > maximumLogoBytes)
    throw new AppError(413, 'LOGO_TOO_LARGE', 'designerLogoSize');
  const pngSignature = input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpegSignature =
    input.length >= 3 && input[0] === 255 && input[1] === 216 && input[2] === 255;
  const webpSignature =
    input.subarray(0, 4).toString() === 'RIFF' && input.subarray(8, 12).toString() === 'WEBP';
  if (!pngSignature && !jpegSignature && !webpSignature)
    throw new AppError(400, 'INVALID_LOGO', 'designerLogoInvalid');
  let png: Buffer;
  try {
    const image = sharp(input, { limitInputPixels: 16777216, failOn: 'error' });
    const metadata = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1)
      throw new Error('INVALID_IMAGE');
    png = await image
      .rotate()
      .resize(kind === 'hero' ? 1600 : 512, kind === 'hero' ? 600 : 512, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    throw new AppError(400, 'INVALID_LOGO', 'designerLogoInvalid');
  }
  const storageKey = createHash('sha256').update(restaurantId).update(png).digest('hex');
  await assets.write('logo', storageKey, png);
  const asset = await db.restaurantAsset.upsert({
    where: { storageKey },
    create: { restaurantId, storageKey },
    update: {},
  });
  return { assetId: asset.id, url: `/assets/logos/${storageKey}.png` };
}

export async function readUploadedLogo(
  url: string,
  cacheDir: string,
  assets = createAssetStore(cacheDir),
): Promise<Buffer | null> {
  const match = logoPathPattern.exec(url);
  return match ? assets.read('logo', match[1]!) : null;
}
