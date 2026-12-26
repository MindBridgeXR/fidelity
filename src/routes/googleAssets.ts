import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import sharp from 'sharp';
import type { AssetStore } from '../render/assetStore.js';
import { defaultIcon } from '../render/defaultIcon.js';
import { cardStrip } from '../cards/presentation.js';
import { logoPathPattern } from '../cards/assets.js';

/** Public, merchant-only artwork. Never reads memberships, tokens or progress. */
export function googleAssetRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  cacheDir: string,
  assets: AssetStore,
) {
  app.get('/assets/google-wallet.js', async (_request, reply) =>
    reply
      .type('application/javascript')
      .header('Cache-Control', 'public, max-age=3600')
      .send(await readFile(new URL('../../public/google-wallet.js', import.meta.url))),
  );
  for (const lang of ['en', 'ar'])
    app.get(`/assets/add-to-google-wallet-${lang}.svg`, async (_request, reply) =>
      reply
        .type('image/svg+xml')
        .header('Cache-Control', 'public, max-age=86400')
        .send(
          await readFile(new URL(`../../public/add-to-google-wallet-${lang}.svg`, import.meta.url)),
        ),
    );
  app.get(
    '/assets/google/merchants/:id/:kind',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { id, kind } = z
        .object({ id: z.string().uuid(), kind: z.enum(['logo.png', 'hero.png']) })
        .parse(request.params);
      const merchant = await db.restaurant.findUnique({ where: { id } });
      if (!merchant) return reply.callNotFound();
      let bytes: Buffer;
      if (kind === 'logo.png') {
        const key = merchant.logoUrl?.match(logoPathPattern)?.[1];
        const uploaded = key ? await assets.read('logo', key) : null;
        bytes = uploaded
          ? await sharp(uploaded)
              .resize(660, 660, { fit: 'contain', background: merchant.brandColor })
              .png()
              .toBuffer()
          : await sharp(Buffer.from(defaultIcon))
              .resize(440, 440)
              .extend({
                top: 110,
                bottom: 110,
                left: 110,
                right: 110,
                background: merchant.brandColor,
              })
              .flatten({ background: merchant.brandColor })
              .png()
              .toBuffer();
      } else {
        // Public hero never renders a customer's tier/progress or fetches external artwork.
        const { hash } = await cardStrip(
          {
            ...merchant,
            heroUrl:
              merchant.heroUrl && logoPathPattern.test(merchant.heroUrl) ? merchant.heroUrl : null,
          },
          { name: '', minPoints: 0, discountPct: 15, color: merchant.brandColor },
          0,
          cacheDir,
          assets,
          0,
        );
        const image = await assets.read('strip', hash);
        if (!image) return reply.callNotFound();
        bytes = image;
      }
      return reply
        .type('image/png')
        .header('Cache-Control', 'public, max-age=300')
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .send(bytes);
    },
  );
}
