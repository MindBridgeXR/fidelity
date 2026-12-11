import type { PrismaClient } from '@prisma/client';
import { Prisma } from '../db/compat.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import { lockAppleDevice } from '../db/passUpdates.js';
import { AppError } from '../errors.js';
import { readCardData, renderCardData } from '../render/card.js';
import type { AssetStore } from '../render/assetStore.js';
import { createAppleSigner, loadAppleCredentials, type ApplePassSigner } from './apple.js';
import { createApnsClient, ApnsError, retryableApnsError, type ApnsClient } from './apns.js';
import { appleValidators, type PassConditions } from './appleValidators.js';
import type { WalletMode } from './update.js';
import { issuanceOrigin } from './origin.js';

export interface AppleProviders {
  signer: ApplePassSigner;
  apns: ApnsClient;
}

export async function createAppleUpdates(
  config: Config,
  db: PrismaClient,
  logger: FastifyBaseLogger,
  providers?: AppleProviders,
  assets?: AssetStore,
) {
  let signer: ApplePassSigner | null = null;
  let apns: ApnsClient | null = null;
  let mode: WalletMode = config.WALLET_MOCK ? 'mock' : 'unavailable';
  if (!config.WALLET_MOCK) {
    try {
      if (providers) {
        signer = providers.signer;
        apns = providers.apns;
      } else {
        issuanceOrigin(config.BASE_URL);
        const credentials = await loadAppleCredentials(config);
        if (credentials) {
          signer = createAppleSigner(
            credentials,
            config.BASE_URL,
            config.STRIP_CACHE_DIR,
            fetch,
            assets,
          );
          apns = createApnsClient(credentials);
        }
      }
      if (signer && apns) mode = 'live';
    } catch {
      logger.warn({ code: 'APPLE_CONFIG_INVALID' }, 'Apple Wallet configuration is unavailable');
    }
  }
  async function deliver(passId: string) {
    const pass = await db.pass.findUnique({
      where: { id: passId },
      include: { appleRegistrations: { include: { device: true } } },
    });
    if (!pass || !pass.appleRegistrations.length) return;
    const results = await Promise.allSettled(
      pass.appleRegistrations.map(async ({ device }) => {
        const result = await apns!.send(device.pushToken);
        if (result === 'invalid-token') {
          // Do not remove a registration refreshed while this APNs call was in flight.
          await db.$transaction(async (tx) => {
            await lockAppleDevice(tx, device.deviceLibraryId);
            await tx.appleDevice.deleteMany({
              where: { id: device.id, pushToken: device.pushToken, updatedAt: device.updatedAt },
            });
          });
        }
      }),
    );
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failures.length) {
      const transient = failures.find((failure) => retryableApnsError(failure.reason));
      throw transient?.reason ?? new ApnsError(false);
    }
  }

  return {
    mode,
    passTypeId: signer?.passTypeId,
    deliver,
    async download(token: string, conditions: PassConditions = {}) {
      if (mode !== 'live' || !signer)
        throw new AppError(503, 'APPLE_UNAVAILABLE', 'appleUnavailable');
      const snapshot = await db.$transaction(
        async (tx) => {
          const card = await readCardData(tx, token);
          if (!card) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
          const identity = await tx.pass.findUniqueOrThrow({
            where: { token },
            select: {
              appleSerial: true,
              appleAuthToken: true,
              lastUpdated: true,
            },
          });
          return { card, identity };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 },
      );
      const validators = appleValidators(
        snapshot.card.version,
        snapshot.identity.lastUpdated,
        conditions,
      );
      if (validators.notModified) return { ...validators, buffer: undefined };
      let generationStage: 'render' | 'sign' = 'render';
      try {
        const rendered = await renderCardData(snapshot.card, config.STRIP_CACHE_DIR, assets);
        generationStage = 'sign';
        const buffer = await signer.sign(rendered, {
          serial: snapshot.identity.appleSerial,
          authenticationToken: snapshot.identity.appleAuthToken,
        });
        return { ...validators, buffer };
      } catch (error) {
        const candidate = error instanceof Error && 'code' in error ? error.code : undefined;
        const failureCode =
          typeof candidate === 'string' &&
          /^(ERR_INVALID_ARG_TYPE|ENOENT|EACCES|ETIMEDOUT)$/.test(candidate)
            ? candidate
            : undefined;
        logger.warn(
          { code: 'APPLE_SIGN_FAILED', generationStage, failureCode },
          'Apple Wallet pass generation is unavailable',
        );
        throw new AppError(503, 'APPLE_SIGN_FAILED', 'appleTryAgain');
      }
    },
    async close() {
      await apns?.close();
    },
  };
}

export type AppleUpdates = Awaited<ReturnType<typeof createAppleUpdates>>;
export type AppleDownload = Awaited<ReturnType<AppleUpdates['download']>>;
