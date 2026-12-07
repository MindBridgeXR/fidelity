import type { PrismaClient } from '@prisma/client';
import { compare, hash } from 'bcryptjs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { restaurantStaff, requireAdmin, safeReturnPath, type Sessions } from '../auth/session.js';
import { confirmDrink, lookupPass } from '../db/drinks.js';
import { AppError } from '../errors.js';
import { messages, resolveLanguage } from '../i18n/index.js';
import { loginPage, scannerPage } from '../views/staff.js';
import { pageQuerySchema, tokenParamsSchema } from './validation.js';
import type { WalletUpdates } from '../wallet/update.js';
import { walletStatusRoutes } from './walletStatus.js';
import { restaurantStats } from '../db/stats.js';
import { statsPage } from '../views/stats.js';
import { enrollmentUrl } from '../enrollment/service.js';
import { merchantEnrollmentQr } from '../enrollment/qr.js';
import { cardDesignerRoutes } from './cardDesigner.js';
import type { AssetStore } from '../render/assetStore.js';
import { administrationRoutes, merchantAdministrationRoutes } from './administration.js';
import { confirmPurchase, purchaseSchema, quotePurchase, quoteSchema } from '../db/purchases.js';
import { rewardRoutes } from './rewards.js';
import { requireProgramManager } from '../billing/service.js';
import { cashierRoutes } from '../cashier/routes.js';
import type { Config } from '../config.js';
import { masterRoutes } from './master.js';
import { entitlement } from '../billing/service.js';
import { platformBillingRoutes, merchantBillingRoutes } from './billing.js';

const loginSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((email) => email.toLowerCase()),
    password: z.string().min(1).max(200),
    csrfToken: z.string().max(100),
  })
  .strict();
const csrfBody = z.object({ csrfToken: z.string().max(100) }).strict();
const lookupSchema = tokenParamsSchema.strict();
const confirmSchema = lookupSchema
  .extend({
    idempotencyKey: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();

export async function staffRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  sessions: Sessions,
  wallets: WalletUpdates,
  cacheDir: string,
  assets?: AssetStore,
  billingGraceDays = 7,
  appConfig?: Pick<Config, 'BASE_URL'>,
) {
  // A real bcrypt comparison on unknown accounts avoids a cheap account-existence oracle.
  const dummyHash = await hash(randomBytes(32).toString('hex'), 12);
  const langFor = (request: FastifyRequest) =>
    resolveLanguage(pageQuerySchema.parse(request.query), request.headers['accept-language']);

  app.get(
    '/staff/login',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const lang = langFor(request);
      return reply.type('text/html').send(loginPage(lang, sessions.issueLoginCsrf(reply)));
    },
  );
  app.post(
    '/staff/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const lang = langFor(request);
      const input = loginSchema.safeParse(request.body);
      if (!input.success)
        return reply
          .code(400)
          .type('text/html')
          .send(loginPage(lang, sessions.issueLoginCsrf(reply), messages[lang].invalidCredentials));
      sessions.verifyLoginCsrf(request, input.data.csrfToken);
      const staff = await db.staffUser.findUnique({ where: { email: input.data.email } });
      const valid = await compare(input.data.password, staff?.passwordHash ?? dummyHash);
      if (!staff || staff.disabled || !valid || Buffer.byteLength(input.data.password) > 72) {
        return reply
          .code(401)
          .type('text/html')
          .send(loginPage(lang, sessions.issueLoginCsrf(reply), messages[lang].invalidCredentials));
      }
      await sessions.create(request, reply, staff.id);
      return reply.redirect(
        `${safeReturnPath((request.query as { returnTo?: string }).returnTo, staff.role) ?? (staff.role === 'MASTER_ADMIN' ? '/platform' : '/staff/stats')}?lang=${lang}`,
        303,
      );
    },
  );

  await administrationRoutes(app, db, sessions);
  await platformBillingRoutes(app, db, sessions, billingGraceDays);
  await masterRoutes(app, db, sessions, wallets, cacheDir, assets, billingGraceDays, appConfig);
  await app.register(async (protectedApp) => {
    protectedApp.addHook('onRequest', async (request, reply) => {
      request.staff = await sessions.load(request);
      if (!request.staff) {
        if (request.url.startsWith('/api/'))
          throw new AppError(401, 'UNAUTHENTICATED', 'loginRequired');
        const lang = resolveLanguage(request.query, request.headers['accept-language']);
        return reply.redirect(`/staff/login?lang=${lang}`, 303);
      }
      const route = request.routeOptions.url;
      if (request.staff.role === 'MASTER_ADMIN' && route !== '/staff/logout') {
        if (request.method === 'GET' && !request.url.startsWith('/api/'))
          return reply.redirect(`/platform/merchants?lang=${langFor(request)}`, 303);
        throw new AppError(403, 'MERCHANT_CONTEXT_REQUIRED', 'forbidden');
      }
      if (route !== '/staff/logout') {
        restaurantStaff(request);
        const operatorRoutes = [
          '/staff/stats',
          '/api/staff/stats',
          '/staff/scan',
          '/api/staff/lookup',
          '/api/staff/confirm-drink',
          '/api/staff/catalogue',
          '/api/staff/quote-purchase',
          '/api/staff/confirm-purchase',
        ];
        if (!operatorRoutes.includes(route ?? '')) requireAdmin(request);
        if (
          request.method !== 'GET' &&
          [
            '/api/staff/menu',
            '/api/staff/tiers',
            '/api/staff/invitations',
            '/api/staff/invitations/:id/revoke',
            '/api/staff/team/:id',
          ].includes(route ?? '')
        )
          await requireProgramManager(db, restaurantStaff(request));
      }
    });
    const pageRateLimit = {
      max: 60,
      timeWindow: '1 minute',
      keyGenerator: (request: FastifyRequest) => request.staff!.id,
    };
    protectedApp.get(
      '/staff/scan',
      { config: { rateLimit: pageRateLimit } },
      async (request, reply) => {
        return reply.type('text/html').send(scannerPage(request.staff!, langFor(request)));
      },
    );
    protectedApp.get(
      '/staff/stats',
      { config: { rateLimit: pageRateLimit } },
      async (request, reply) => {
        const lang = langFor(request);
        return reply
          .type('text/html')
          .send(
            statsPage(
              request.staff!,
              await restaurantStats(db, restaurantStaff(request).restaurantId),
              lang,
              await entitlement(db, restaurantStaff(request).restaurantId),
              enrollmentUrl(
                appConfig?.BASE_URL ?? 'http://localhost:3000',
                restaurantStaff(request).restaurantSlug,
              ),
            ),
          );
      },
    );
    protectedApp.post(
      '/staff/logout',
      { config: { rateLimit: pageRateLimit } },
      async (request, reply) => {
        const lang = langFor(request);
        const { csrfToken } = csrfBody.parse(request.body);
        sessions.verifyCsrf(request, csrfToken);
        await sessions.destroy(request, reply);
        return reply.redirect(`/staff/login?lang=${lang}`, 303);
      },
    );
    protectedApp.get('/staff/enrollment-qr.png', async (request, reply) => {
      const merchant = restaurantStaff(request);
      return reply
        .type('image/png')
        .header(
          'Content-Disposition',
          `attachment; filename="${merchant.restaurantSlug}-enrollment.png"`,
        )
        .send(
          await merchantEnrollmentQr(
            appConfig?.BASE_URL ?? 'http://localhost:3000',
            merchant.restaurantSlug,
          ),
        );
    });

    const apiRateLimit = {
      max: 120,
      timeWindow: '1 minute',
      keyGenerator: (request: FastifyRequest) => request.staff!.id,
    };
    protectedApp.get(
      '/api/staff/stats',
      { config: { rateLimit: apiRateLimit } },
      async (request) => {
        pageQuerySchema.parse(request.query);
        return restaurantStats(db, restaurantStaff(request).restaurantId);
      },
    );
    protectedApp.addHook('preHandler', async (request) => {
      if (request.url.startsWith('/api/staff/')) {
        pageQuerySchema.parse(request.query);
        if (request.method !== 'GET') {
          const uploadingLogo = [
            '/api/staff/card-designer/logo',
            '/api/staff/card-designer/hero',
          ].includes(request.routeOptions.url ?? '');
          if (!uploadingLogo && !request.headers['content-type']?.startsWith('application/json'))
            throw new AppError(415, 'JSON_REQUIRED', 'invalidRequest');
          sessions.verifyCsrf(request, request.headers['x-csrf-token']);
        }
      }
    });
    protectedApp.post(
      '/api/staff/lookup',
      { config: { rateLimit: apiRateLimit } },
      async (request) => {
        const { token } = lookupSchema.parse(request.body);
        return lookupPass(db, restaurantStaff(request).restaurantId, token);
      },
    );
    protectedApp.post(
      '/api/staff/confirm-drink',
      { config: { rateLimit: apiRateLimit } },
      async (request) => {
        const { token, idempotencyKey, expectedRevision } = confirmSchema.parse(request.body);
        const result = await confirmDrink(
          db,
          restaurantStaff(request),
          token,
          idempotencyKey,
          expectedRevision,
        );
        // confirmDrink resolves only after commit. Wallet outages cannot undo or
        // block a purchase; retries reconcile from the latest ledger state.
        wallets.wake();
        return result;
      },
    );
    protectedApp.post(
      '/api/staff/quote-purchase',
      { config: { rateLimit: apiRateLimit } },
      async (request) =>
        quotePurchase(db, restaurantStaff(request).restaurantId, quoteSchema.parse(request.body)),
    );
    protectedApp.post(
      '/api/staff/confirm-purchase',
      { config: { rateLimit: apiRateLimit } },
      async (request) => {
        const result = await confirmPurchase(
          db,
          restaurantStaff(request),
          purchaseSchema.parse(request.body),
        );
        wallets.wake();
        return result;
      },
    );
    cashierRoutes(protectedApp, db, wallets, false);
    merchantAdministrationRoutes(protectedApp, db);
    merchantBillingRoutes(protectedApp, db);
    rewardRoutes(protectedApp, db, wallets);
    walletStatusRoutes(protectedApp, db, wallets);
    cardDesignerRoutes(protectedApp, db, cacheDir, wallets, assets);
  });
}
