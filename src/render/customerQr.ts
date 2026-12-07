import QRCode from 'qrcode';
import sharp from 'sharp';
import { readUploadedLogo } from '../cards/assets.js';
import type { AssetStore } from './assetStore.js';

/** Module-aligned QR with a small central logo plate and high error correction. */
export async function renderCustomerQr(token: string, logo?: Buffer): Promise<Buffer> {
  const options = { errorCorrectionLevel: 'H' as const, margin: 4 };
  const matrix = QRCode.create(token, options);
  const scale = Math.ceil(800 / (matrix.modules.size + 8));
  const size = (matrix.modules.size + 8) * scale;
  const plain = await QRCode.toBuffer(token, { ...options, scale });
  if (!logo) return plain;
  try {
    // Seven modules stay clear of finder/timing/alignment patterns for our
    // short customer tokens. The logo occupies five, with a white border.
    const plateSize = 7 * scale;
    const logoSize = 5 * scale;
    const pixels = await sharp(logo, { limitInputPixels: 16777216 })
      .rotate()
      .resize(logoSize, logoSize, { fit: 'contain', background: '#00000000' })
      .toColourspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let brightness = 0;
    let coverage = 0;
    for (let index = 0; index < pixels.data.length; index += 4) {
      const alpha = pixels.data[index + 3]! / 255;
      coverage += alpha;
      brightness +=
        alpha *
        (pixels.data[index]! * 0.2126 +
          pixels.data[index + 1]! * 0.7152 +
          pixels.data[index + 2]! * 0.0722);
    }
    if (coverage === 0) return plain;
    // White/very light transparent marks get a dark backing, not invisible white-on-white.
    const mark = await sharp(pixels.data, {
      raw: { width: pixels.info.width, height: pixels.info.height, channels: 4 },
    })
      .flatten({ background: brightness / coverage > 205 ? '#284638' : '#FFFFFF' })
      .png()
      .toBuffer();
    const plate = await sharp({
      create: { width: plateSize, height: plateSize, channels: 4, background: '#FFFFFF' },
    })
      .composite([{ input: mark, left: scale, top: scale }])
      .png()
      .toBuffer();
    const offset = (size - plateSize) / 2;
    return sharp(plain)
      .composite([{ input: plate, left: offset, top: offset }])
      .png()
      .toBuffer();
  } catch {
    // Branding is optional; a damaged logo must never prevent getting a QR.
    return plain;
  }
}

export function createCustomerQrRenderer(
  cacheDir: string,
  assets?: AssetStore,
  fetchImage: typeof fetch = fetch,
) {
  const logos = new Map<string, { expires: number; image?: Buffer }>();
  async function loadLogo(url: string): Promise<Buffer | undefined> {
    const cached = logos.get(url);
    if (cached && cached.expires > Date.now()) return cached.image;
    let image: Buffer | undefined;
    try {
      const uploaded = await readUploadedLogo(url, cacheDir, assets);
      if (uploaded) image = uploaded;
      else if (url.startsWith('https://')) {
        const response = await fetchImage(url, {
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        });
        if (
          !response.ok ||
          !response.body ||
          !response.headers.get('content-type')?.startsWith('image/')
        )
          throw new Error('LOGO_UNAVAILABLE');
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            bytes += part.value.byteLength;
            if (bytes > 2 * 1024 * 1024) throw new Error('LOGO_TOO_LARGE');
            chunks.push(part.value);
          }
        } finally {
          await reader.cancel();
        }
        image = Buffer.concat(chunks);
      }
      if (image)
        image = await sharp(image, { limitInputPixels: 16777216 })
          .rotate()
          .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer();
    } catch {
      image = undefined;
    }
    if (logos.size >= 20) logos.clear();
    logos.set(url, { image, expires: Date.now() + (image ? 300000 : 30000) });
    return image;
  }
  return async (token: string, logoUrl: string | null): Promise<Buffer> => {
    // Personalized QR images are generated in memory, never put in the public
    // shared StoredAsset cache (the QR token is a customer bearer credential).
    return renderCustomerQr(token, logoUrl ? await loadLogo(logoUrl) : undefined);
  };
}
