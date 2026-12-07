import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { createCustomerQrRenderer, renderCustomerQr } from '../../src/render/customerQr.js';
import type { AssetStore } from '../../src/render/assetStore.js';

const decode = createRequire(import.meta.url)('jsqr') as typeof import('jsqr').default;
async function contents(image: Buffer, width?: number) {
  const pipeline = sharp(image);
  if (width) pipeline.resize(width, width);
  const raw = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return decode(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height)?.data;
}

describe('downloadable customer QR', () => {
  it('creates a high-resolution PNG containing only the opaque token', async () => {
    const token = randomBytes(16).toString('base64url');
    const png = await renderCustomerQr(token);
    const info = await sharp(png).metadata();
    expect(info.format).toBe('png');
    expect(info.width).toBeGreaterThanOrEqual(800);
    expect(info.height).toBe(info.width);
    expect(await contents(png)).toBe(token);
  });
  it('keeps branded QR codes decodable at download and phone-display sizes', async () => {
    const logos = [
      await sharp({ create: { width: 160, height: 160, channels: 4, background: '#000000' } })
        .png()
        .toBuffer(),
      await sharp({ create: { width: 240, height: 60, channels: 4, background: '#B52F37' } })
        .png()
        .toBuffer(),
      await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="55" fill="#12677B"/><path d="m28 62 20 20 45-50" fill="none" stroke="white" stroke-width="12"/></svg>',
        ),
      )
        .png()
        .toBuffer(),
      await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><path d="m25 60 25 25 45-55" fill="none" stroke="white" stroke-width="14"/></svg>',
        ),
      )
        .png()
        .toBuffer(),
    ];
    for (let i = 0; i < 18; i++) {
      const token = randomBytes(16).toString('base64url');
      const png = await renderCustomerQr(token, logos[i % logos.length]);
      expect(png.equals(await renderCustomerQr(token))).toBe(false);
      expect(await contents(png)).toBe(token);
      expect(await contents(png, 240)).toBe(token);
    }
  }, 60000); // Multiple full-resolution decodes are CPU-heavy under coverage.
  it('uses a plain code if a supplied logo cannot be decoded', async () => {
    const token = randomBytes(16).toString('base64url');
    const fallback = await renderCustomerQr(token, Buffer.from('not an image'));
    expect(await contents(fallback)).toBe(token);
    expect(fallback.equals(await renderCustomerQr(token))).toBe(true);
  });
  it('reads uploaded logos without storing personalized QR images', async () => {
    const logo = await sharp({
      create: { width: 64, height: 64, channels: 4, background: '#12677B' },
    })
      .png()
      .toBuffer();
    const assets: AssetStore = { read: vi.fn().mockResolvedValue(logo), write: vi.fn() };
    const fetchImage = vi.fn();
    const renderer = createCustomerQrRenderer('unused', assets, fetchImage);
    const token = randomBytes(16).toString('base64url');
    expect(await contents(await renderer(token, `/assets/logos/${'a'.repeat(64)}.png`))).toBe(
      token,
    );
    expect(assets.read).toHaveBeenCalledWith('logo', 'a'.repeat(64));
    expect(assets.write).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
  });
  it('falls back cleanly when an external logo is unavailable', async () => {
    const fetching = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
    const renderer = createCustomerQrRenderer('unused', undefined, fetching);
    const token = randomBytes(16).toString('base64url');
    expect(await contents(await renderer(token, 'https://images.example/logo.png'))).toBe(token);
    await renderer(token, 'https://images.example/logo.png');
    expect(fetching).toHaveBeenCalledTimes(1);
  });
});
