// Application factory used by the persistent server.
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { pino, type Logger } from 'pino';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import { messages, resolveLanguage } from './i18n/index.js';
import { googleAssetRoutes } from './routes/googleAssets.js';
import { assetRoutes } from './routes/assets.js';
import { cardRoutes } from './routes/card.js';
import { joinRoutes } from './routes/join.js';
import { errorPage } from './views/html.js';
import { loginPage } from './views/staff.js';
import { createSessions } from './auth/session.js';
import { AppError } from './errors.js';
import { staffRoutes } from './routes/staff.js';
import { pwaRoutes } from './routes/pwa.js';
import { createWalletUpdates } from './wallet/update.js';
import type { GoogleWalletClient } from './wallet/google.js';
import type { DeliveryOptions } from './wallet/delivery.js';
import type { AppleProviders } from './wallet/appleUpdates.js';
import { appleWebService } from './routes/appleWebService.js';
import { pageQuerySchema } from './routes/validation.js';
import { createAssetStore } from './render/assetStore.js';
import { pingMongo } from './db/mongo.js';
import { createEnrollmentVerification } from './enrollment/verification.js';
import type { VerificationProvider } from './enrollment/provider.js';
import { publicServiceRoutes } from './routes/service.js';

declare module 'fastify' {
  interface FastifyInstance {
    drainWalletDeliveries(options?: { maxJobs?: number; budgetMs?: number }): Promise<number>;
  }
}

export async function buildApp(options: {
  config: Config;
  db: PrismaClient;
  logger?: Logger;
  googleClient?: GoogleWalletClient;
  walletRetry?: DeliveryOptions;
  apple?: AppleProviders;
  verificationProvider?: VerificationProvider;
}) {
  const { config, db } = options;
  const logger: FastifyBaseLogger = options.logger ?? pino({ level: config.LOG_LEVEL });
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 8192,
    trustProxy: config.TRUST_PROXY_HOPS ? (_address, hop) => hop < config.TRUST_PROXY_HOPS : false,
    // Do not log request URLs, headers, bodies or database messages: they contain PII/tokens.
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        scriptSrc: ["'self'"],
        workerSrc: ["'self'"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.NODE_ENV === 'production' ? [] : null,
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(formbody);
  await app.register(multipart);
  await app.register(rateLimit, { global: false, hook: 'preHandler' });
  const sessionSecret = config.SESSION_SECRET ?? randomBytes(32).toString('hex');
  await app.register(cookie, { secret: sessionSecret });
  app.decorateRequest('staff', null);
  const sessions = createSessions(db, config, sessionSecret);
  const assets = createAssetStore(
    config.STRIP_CACHE_DIR,
    config.ASSET_STORAGE === 'database' ? db : undefined,
  );
  const wallets = await createWalletUpdates(config, db, logger, {
    googleClient: options.googleClient,
    retry: options.walletRetry,
    apple: options.apple,
    assets,
  });
  app.decorate('drainWalletDeliveries', wallets.drain);
  app.addHook('onClose', async () => {
    await wallets.close();
  });
  app.addHook('onReady', async () => {
    wallets.start();
  });

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unmatched',
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
      },
      'request completed',
    );
  });
  app.setErrorHandler((error, request, reply) => {
    const lang = resolveLanguage(request.query, request.headers['accept-language']);
    const t = messages[lang];
    const statusCode =
      error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;
    const status =
      error instanceof ZodError
        ? 400
        : error instanceof AppError
          ? error.statusCode
          : statusCode >= 400 && statusCode < 500
            ? statusCode
            : 500;
    if (status >= 500) {
      const candidate = error instanceof Error && 'code' in error ? error.code : undefined;
      const diagnosticCode =
        typeof candidate === 'string' &&
        /^(P\d{4}|FST_[A-Z0-9_]+|ECONN[A-Z]+|ETIMEDOUT)$/.test(candidate)
          ? candidate
          : undefined;
      request.log.error({ code: 'REQUEST_FAILED', diagnosticCode }, 'Request failed');
    }
    let message = status === 429 ? t.rateLimited : status < 500 ? t.invalidRequest : t.unavailable;
    if (error instanceof AppError) {
      message = t[error.messageKey].replace(
        '{seconds}',
        String(error.details.cooldownRemainingSeconds ?? ''),
      );
    }
    if (request.routeOptions.url === '/staff/login' && request.method === 'POST') {
      const loginMessage =
        error instanceof AppError
          ? message
          : status === 429
            ? t.rateLimited
            : status < 500
              ? t.invalidCredentials
              : t.loginUnavailable;
      return reply
        .code(status)
        .type('text/html')
        .send(loginPage(lang, sessions.issueLoginCsrf(reply), loginMessage));
    }
    if (request.url.startsWith('/api/') || request.url.startsWith('/v1/')) {
      return reply.code(status).send({
        error:
          error instanceof AppError
            ? error.code
            : status === 429
              ? 'RATE_LIMITED'
              : status < 500
                ? 'INVALID_REQUEST'
                : 'INTERNAL_ERROR',
        message,
        ...(error instanceof AppError ? error.details : {}),
      });
    }
    return reply.code(status).type('text/html').send(errorPage(lang, message));
  });
  app.setNotFoundHandler((request, reply) => {
    const lang = resolveLanguage(request.query, request.headers['accept-language']);
    if (request.url.startsWith('/api/') || request.url.startsWith('/v1/'))
      return reply.code(404).send({ error: 'NOT_FOUND', message: messages[lang].notFound });
    return reply.code(404).type('text/html').send(errorPage(lang, messages[lang].notFound));
  });
  const ready = async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      await pingMongo(db);
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  };
  app.get('/livez', async () => ({ status: 'ok' }));
  app.get('/readyz', ready);
  app.get('/healthz', ready);
  publicServiceRoutes(app);
  for (const path of ['/staff']) {
    app.get(path, async (request, reply) => {
      const lang = resolveLanguage(
        pageQuerySchema.parse(request.query),
        request.headers['accept-language'],
      );
      return reply.redirect(`/staff/login?lang=${lang}`, 303);
    });
  }
  assetRoutes(app, config.STRIP_CACHE_DIR, assets);
  googleAssetRoutes(app, db, config.STRIP_CACHE_DIR, assets);
  joinRoutes(
    app,
    db,
    wallets,
    config,
    sessionSecret,
    createEnrollmentVerification(db, config, options.verificationProvider, (event) =>
      logger.info(event, 'Enrollment verification'),
    ),
  );
  cardRoutes(app, db, config, wallets, assets);
  appleWebService(app, db, wallets);
  await pwaRoutes(app, config.NODE_ENV === 'development');
  await staffRoutes(
    app,
    db,
    sessions,
    wallets,
    config.STRIP_CACHE_DIR,
    assets,
    config.BILLING_GRACE_DAYS,
    config,
  );
  return app;
}
