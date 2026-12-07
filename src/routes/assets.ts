import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { stripHashSchema } from '../render/strip.js';
import { createAssetStore } from '../render/assetStore.js';
import sharp from 'sharp';
import { defaultIcon } from '../render/defaultIcon.js';
import { cardThemeSchema, cardThemes } from '../cards/themes.js';
import { renderStrip } from '../render/strip.js';
import { contrastingText, mixColors } from '../render/colors.js';

export function assetRoutes(
  app: FastifyInstance,
  cacheDir: string,
  assets = createAssetStore(cacheDir),
) {
  // Unmodified Apple-provided artwork; Arabic uses the official English badge with a localized label.
  for (const language of ['en', 'ar'])
    app.get(`/assets/add-to-apple-wallet-${language}.svg`, async (_request, reply) =>
      reply
        .type('image/svg+xml')
        .header('Cache-Control', 'public, max-age=86400')
        .send(await readFile(new URL('../../public/add-to-apple-wallet-en.svg', import.meta.url))),
    );
  const themeImages = new Map<string, Promise<Buffer>>();
  app.get('/assets/themes/:theme.png', async (request, reply) => {
    const { theme } = z.object({ theme: cardThemeSchema }).parse(request.params);
    let image = themeImages.get(theme);
    if (!image) {
      const color = cardThemes.find((entry) => entry.id === theme)!.palette[0];
      const ink = contrastingText(color);
      image = renderStrip({
        stampCount: 8,
        filled: 4,
        bgColor: color,
        filledColor: ink,
        emptyColor: mixColors(color, ink),
        theme,
      });
      themeImages.set(theme, image);
    }
    return reply
      .type('image/png')
      .header('Cache-Control', 'public, max-age=86400')
      .send(await image);
  });
  app.get('/assets/logos/:key.png', async (request, reply) => {
    const { key } = z.object({ key: stripHashSchema }).parse(request.params);
    const image = await assets.read('logo', key);
    if (!image) return reply.callNotFound();
    const etag = `"${key}"`;
    reply
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('ETag', etag);
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type('image/png').send(image);
  });
  let stylesheet: Promise<string> | undefined;
  let logo: Promise<Buffer> | undefined;
  app.get('/assets/wallet-logo.png', async (_request, reply) => {
    logo ??= sharp(Buffer.from(defaultIcon))
      .resize(440, 440)
      .extend({ top: 110, bottom: 110, left: 110, right: 110, background: '#284638' })
      .flatten({ background: '#284638' })
      .png()
      .toBuffer();
    return reply
      .type('image/png')
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .header('Cache-Control', 'public, max-age=86400')
      .send(await logo);
  });
  app.get('/assets/app.css', async (_request, reply) => {
    stylesheet ??= readFile(new URL('../../public/app.css', import.meta.url), 'utf8');
    return reply
      .type('text/css')
      .header('Cache-Control', 'public, max-age=3600')
      .send(await stylesheet);
  });

  app.get('/assets/strip/:hash.png', async (request, reply) => {
    const { hash } = z.object({ hash: stripHashSchema }).parse(request.params);
    const buffer = await assets.read('strip', hash);
    if (!buffer) return reply.callNotFound();
    const etag = `"${hash}"`;
    reply
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('ETag', etag);
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type('image/png').send(buffer);
  });
}
