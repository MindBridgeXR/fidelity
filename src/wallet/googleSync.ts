import type { PrismaClient } from '@prisma/client';
import { loadCard } from '../render/card.js';
import { GoogleRequestError, type GoogleWalletClient } from './google.js';
import { googlePayload, type LoyaltyClass } from './payload.js';
import { requirePublishedMerchantProgram } from '../programs/service.js';
import type { AssetStore } from '../render/assetStore.js';

/** Remote upserts and per-card ordering, independent of provider setup and job scheduling. */
export function createGoogleSynchronizer(
  db: PrismaClient,
  client: GoogleWalletClient,
  baseUrl: string,
  cacheDir: string,
  assets?: AssetStore,
) {
  const classes = new Map<string, string>();
  const classJobs = new Map<string, Promise<void>>();
  const passJobs = new Map<string, Promise<string>>();

  async function ensureClass(value: LoyaltyClass) {
    const id = value.id!;
    const fingerprint = JSON.stringify(value);
    const previous = classJobs.get(id);
    if (previous) await previous.catch(() => {});
    if (classes.get(id) === fingerprint) return;
    const job = (async () => {
      try {
        await client.getClass(id);
      } catch (error) {
        if (!(error instanceof GoogleRequestError) || error.status !== 404) throw error;
        try {
          await client.insertClass(value);
          classes.set(id, fingerprint);
          return;
        } catch (conflict) {
          if (!(conflict instanceof GoogleRequestError) || conflict.status !== 409) throw conflict;
        }
      }
      const { reviewStatus: _review, ...updates } = value;
      void _review;
      await client.patchClass(id, updates);
      classes.set(id, fingerprint);
    })();
    classJobs.set(id, job);
    try {
      await job;
    } finally {
      if (classJobs.get(id) === job) classJobs.delete(id);
    }
  }

  async function sync(token: string): Promise<string> {
    const pass = await db.pass.findUnique({ where: { token }, include: { customer: true } });
    if (!pass) throw new GoogleRequestError(404);
    const queueKey = pass.customer.restaurantId;
    const previous = passJobs.get(queueKey) ?? Promise.resolve('');
    const job = previous
      .catch(() => '')
      .then(async () => {
        // Read after earlier writes finish; an old retry must not replay an old snapshot.
        const card = await loadCard(db, token, cacheDir, assets);
        if (!card) throw new GoogleRequestError(404);
        const published = await requirePublishedMerchantProgram(db, card.restaurant);
        const { loyaltyClass, loyaltyObject, objectId } = googlePayload(
          { ...card, restaurant: { ...card.restaurant, programName: published.name } },
          client.issuerId,
          baseUrl,
        );
        await ensureClass(loyaltyClass);
        const { id: _id, ...fields } = loyaltyObject;
        void _id;
        try {
          await client.patchObject(objectId, fields);
        } catch (error) {
          if (!(error instanceof GoogleRequestError) || error.status !== 404) throw error;
          try {
            await client.insertObject(loyaltyObject);
          } catch (conflict) {
            if (!(conflict instanceof GoogleRequestError) || conflict.status !== 409)
              throw conflict;
            await client.patchObject(objectId, fields);
          }
        }
        return objectId;
      });
    passJobs.set(queueKey, job);
    const cleanup = () => {
      if (passJobs.get(queueKey) === job) passJobs.delete(queueKey);
    };
    void job.then(cleanup, cleanup);
    return job;
  }
  return {
    sync,
    async close() {
      await Promise.allSettled(passJobs.values());
    },
  };
}
