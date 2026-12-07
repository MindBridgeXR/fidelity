import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
import { createGoogleClient, retryableGoogleError, type GoogleWalletClient } from './google.js';
import { createGoogleSynchronizer } from './googleSync.js';
import { DeliveryWorker, type DeliveryOptions } from './delivery.js';
import { createAppleUpdates, type AppleProviders } from './appleUpdates.js';
import { retryableApnsError } from './apns.js';
import { requestWalletDelivery } from '../db/walletDelivery.js';
import type { AssetStore } from '../render/assetStore.js';

export type WalletMode = 'mock' | 'live' | 'unavailable';

export async function createWalletUpdates(
  config: Config,
  db: PrismaClient,
  logger: FastifyBaseLogger,
  options: {
    googleClient?: GoogleWalletClient;
    apple?: AppleProviders;
    retry?: DeliveryOptions;
    assets?: AssetStore;
  } = {},
) {
  const apple = await createAppleUpdates(config, db, logger, options.apple, options.assets);
  let client: GoogleWalletClient | null = null;
  let mode: WalletMode = config.WALLET_MOCK ? 'mock' : 'unavailable';
  if (!config.WALLET_MOCK) {
    try {
      client = options.googleClient ?? (await createGoogleClient(config));
    } catch {
      logger.warn({ code: 'GOOGLE_CONFIG_INVALID' }, 'Google Wallet configuration is unavailable');
    }
    if (client) mode = 'live';
  }
  const google = client
    ? createGoogleSynchronizer(db, client, config.BASE_URL, config.STRIP_CACHE_DIR, options.assets)
    : null;

  const worker = new DeliveryWorker(
    db,
    {
      ...(mode === 'live'
        ? {
            GOOGLE: {
              async run(passId: string) {
                const pass = await db.pass.findUnique({
                  where: { id: passId },
                  select: { token: true },
                });
                if (pass) await google!.sync(pass.token);
              },
              retryable: retryableGoogleError,
            },
          }
        : {}),
      ...(apple.mode === 'live'
        ? { APPLE: { run: apple.deliver, retryable: retryableApnsError } }
        : {}),
    },
    logger,
    {
      pollIntervalMs: config.WALLET_POLL_INTERVAL_MS,
      maxAttempts: config.WALLET_MAX_ATTEMPTS,
      concurrency: config.WALLET_CONCURRENCY,
      ...options.retry,
    },
  );

  return {
    mode,
    apple,
    start: () => worker.start(),
    wake: () => worker.wake(),
    drain: (options?: { maxJobs?: number; budgetMs?: number }) => worker.drain(options),
    async saveUrl(token: string): Promise<string> {
      if (!client || !google) throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'googleUnavailable');
      try {
        return client.saveUrl(await google.sync(token));
      } catch {
        try {
          await db.$transaction(async (tx) => {
            const pass = await tx.pass.findUnique({ where: { token }, select: { id: true } });
            if (pass) await requestWalletDelivery(tx, pass.id, ['GOOGLE']);
          });
          worker.wake();
        } catch {
          logger.error({ code: 'WALLET_ENQUEUE_FAILED' }, 'Wallet recovery could not be scheduled');
        }
        logger.warn(
          { code: 'GOOGLE_SAVE_FAILED' },
          'Google Wallet save is temporarily unavailable',
        );
        throw new AppError(503, 'GOOGLE_SAVE_FAILED', 'googleTryAgain');
      }
    },
    async close(): Promise<void> {
      await worker.close();
      await apple.close();
      await google?.close();
    },
  };
}

export type WalletUpdates = Awaited<ReturnType<typeof createWalletUpdates>>;
