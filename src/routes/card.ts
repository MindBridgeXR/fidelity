import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { Config } from '../config.js';
import { messages, resolveLanguage } from '../i18n/index.js';
import { loadCard } from '../render/card.js';
import { cardPage } from '../views/card.js';
import { errorPage } from '../views/html.js';
import { pageQuerySchema, tokenParamsSchema } from './validation.js';
import type { WalletUpdates } from '../wallet/update.js';
import type { AssetStore } from '../render/assetStore.js';
import { createCustomerQrRenderer } from '../render/customerQr.js';
import { readCardData } from '../render/card.js';
import { AppError } from '../errors.js';
import { publicWalletOrigin } from '../wallet/origin.js';

export function cardRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  config: Config,
  wallets: WalletUpdates,
  assets?: AssetStore,
) {
  const customerQr = createCustomerQrRenderer(config.STRIP_CACHE_DIR, assets);
  app.get(
    '/card/:token/qr.png',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { token } = tokenParamsSchema.parse(request.params);
      const query = pageQuerySchema.parse(request.query);
      const lang = resolveLanguage(query, request.headers['accept-language']);
      const pass = await db.pass.findUnique({
        where: { token },
        select: {
          token: true,
          customer: { select: { restaurant: { select: { logoUrl: true } } } },
        },
      });
      if (!pass)
        return reply.code(404).type('text/html').send(errorPage(lang, messages[lang].notFound));
      return reply
        .type('image/png')
        .header('Cache-Control', 'private, no-store')
        .header('Content-Disposition', 'attachment; filename="loyalty-qr.png"')
        .send(await customerQr(pass.token, null));
    },
  );
  app.get(
    '/api/card/:token/state',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { token } = tokenParamsSchema.parse(request.params);
      pageQuerySchema.parse(request.query);
      const card = await readCardData(db, token);
      if (!card) return reply.code(404).send({ error: 'CARD_NOT_FOUND' });
      return { version: card.version };
    },
  );
  for (const path of ['/card/:token', '/card/:token/apple.pkpass', '/card/:token/google']) {
    app.get(
      path,
      {
        config: { rateLimit: { max: path.endsWith('/google') ? 20 : 60, timeWindow: '1 minute' } },
      },
      async (request, reply) => {
        const { token } = tokenParamsSchema.parse(request.params);
        const query = pageQuerySchema.parse(request.query);
        const lang = resolveLanguage(query, request.headers['accept-language']);
        if (path.endsWith('/apple.pkpass') && wallets.apple.mode !== 'mock')
          throw new AppError(403, 'VERIFIED_ENROLLMENT_REQUIRED', 'walletVerificationRequired');
        if (path.endsWith('/apple.pkpass') || path.endsWith('/google')) {
          const membership = await db.pass.findUnique({
            where: { token },
            select: { customer: { select: { mobileVerifiedAt: true } } },
          });
          if (!membership)
            return reply.code(404).type('text/html').send(errorPage(lang, messages[lang].notFound));
          const verifiedAt = membership.customer.mobileVerifiedAt;
          if (!(verifiedAt instanceof Date) || verifiedAt > new Date())
            throw new AppError(403, 'MOBILE_VERIFICATION_REQUIRED', 'walletVerificationRequired');
          const live = path.endsWith('/apple.pkpass')
            ? wallets.apple.mode === 'live'
            : wallets.mode === 'live';
          if (live && config.NODE_ENV !== 'test') {
            try {
              const origin = publicWalletOrigin(config.BASE_URL);
              if (/\.(example|test|invalid)$/.test(new URL(origin).hostname))
                throw new Error('PLACEHOLDER_ORIGIN');
            } catch {
              throw new AppError(503, 'WALLET_ORIGIN_UNAVAILABLE', 'walletOriginUnavailable');
            }
          }
        }
        const card = await loadCard(db, token, config.STRIP_CACHE_DIR, assets);
        if (!card)
          return reply.code(404).type('text/html').send(errorPage(lang, messages[lang].notFound));

        if (path.endsWith('/google') && wallets.mode !== 'mock') {
          return reply.redirect(await wallets.saveUrl(token), 303);
        }
        const qr = await customerQr(card.token, null);
        const qrDataUrl = `data:image/png;base64,${qr.toString('base64')}`;
        const html = cardPage({ ...card, qrDataUrl }, lang, {
          googleMode: wallets.mode,
          appleMode: wallets.apple.mode,
          userAgent: request.headers['user-agent'],
          preview: path.endsWith('/google')
            ? 'google'
            : path.endsWith('/apple.pkpass')
              ? 'apple'
              : undefined,
        });
        return reply.type('text/html').send(html);
      },
    );
  }
}
