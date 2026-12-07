import { merchantProgramPage } from '../programs/views.js';
import { programDetail, programStore } from '../programs/service.js';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '../db/compat.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { resolveLanguage } from '../i18n/index.js';
import { cardSettingsSchema, designerPreviewSchema } from '../cards/settings.js';
import { designerPreview } from '../cards/preview.js';
import { maximumLogoBytes, storeRestaurantLogo } from '../cards/assets.js';
import { publishCardDesign, restaurantDesign } from '../db/cardDesign.js';
import { designerPage } from '../views/designer.js';
import { loyaltyPage } from '../views/loyalty.js';
import { publishedTiersSchema } from '../commerce/tiers.js';
import { pageQuerySchema } from './validation.js';
import type { WalletUpdates } from '../wallet/update.js';
import type { AssetStore } from '../render/assetStore.js';
import { restaurantStaff } from '../auth/session.js';

export function cardDesignerRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  cacheDir: string,
  wallets: WalletUpdates,
  assets?: AssetStore,
) {
  const keyGenerator = (request: FastifyRequest) => request.staff!.id;
  const readSettings = (restaurantId: string) =>
    db.$transaction((tx) => restaurantDesign(tx, restaurantId), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  const stateResponse = ({
    settings,
    logoUrl,
    heroUrl,
    cardCount,
  }: Awaited<ReturnType<typeof restaurantDesign>>) => ({ settings, logoUrl, heroUrl, cardCount });
  for (const path of ['/staff/design', '/staff/loyalty'])
    app.get(
      path,
      { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator } } },
      async (request, reply) => {
        const lang = resolveLanguage(
          pageQuerySchema.parse(request.query),
          request.headers['accept-language'],
        );
        const state = await readSettings(restaurantStaff(request).restaurantId);
        if (path === '/staff/loyalty' && request.staff!.role === 'MASTER_ADMIN')
          return reply
            .type('text/html')
            .send(
              merchantProgramPage(
                request.staff!,
                lang,
                state.restaurant.activeTierProgramId
                  ? await programDetail(db, state.restaurant.activeTierProgramId)
                  : null,
                await programStore(db)
                  .programs.find({ status: 'PUBLISHED' })
                  .sort({ name: 1 })
                  .toArray(),
              ),
            );
        const readOnly = path === '/staff/loyalty' && request.staff!.role !== 'MASTER_ADMIN';
        if (path === '/staff/loyalty')
          return reply
            .type('text/html')
            .send(loyaltyPage(request.staff!, lang, stateResponse(state), readOnly));
        const preview = await designerPreview(
          db,
          state.restaurant,
          state.settings,
          0,
          cacheDir,
          assets,
          lang,
        );
        const qrDataUrl = await QRCode.toDataURL(
          'Fidelity designer preview - not a customer pass',
          {
            width: 160,
            margin: 3,
          },
        );
        return reply
          .type('text/html')
          .send(
            designerPage(request.staff!, lang, stateResponse(state), preview, qrDataUrl, readOnly),
          );
      },
    );
  const tierInput = z
    .object({ revision: z.number().int().min(0), tiers: publishedTiersSchema })
    .strict();
  for (const previewOnly of [true, false])
    app.post(
      previewOnly ? '/api/staff/tiers/preview' : '/api/staff/tiers',
      { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator } } },
      async (request) => {
        if (!previewOnly) throw new AppError(409, 'USE_REUSABLE_PROGRAM', 'programChanged');
        const input = tierInput.safeParse(request.body);
        if (!input.success) throw new AppError(400, 'INVALID_TIERS', 'designerInvalidSettings');
        const merchantId = restaurantStaff(request).restaurantId;
        const state = await readSettings(merchantId);
        if (input.data.revision !== state.settings.revision)
          throw new AppError(409, 'STALE_CARD_DESIGN', 'designerConflict');
        const settings = cardSettingsSchema.parse({ ...state.settings, tiers: input.data.tiers });
        if (previewOnly) return { tiers: settings.tiers, affectedCards: state.cardCount };
        const result = await publishCardDesign(db, merchantId, settings, request.staff!.id);
        if (result.changed) wallets.wake();
        return result;
      },
    );
  app.get(
    '/api/staff/card-designer',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator } } },
    async (request) => stateResponse(await readSettings(restaurantStaff(request).restaurantId)),
  );
  app.post(
    '/api/staff/card-designer/preview',
    { config: { rateLimit: { max: 180, timeWindow: '1 minute', keyGenerator } } },
    async (request) => {
      const parsed = designerPreviewSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AppError(400, 'INVALID_CARD_SETTINGS', 'designerInvalidSettings');
      const state = await readSettings(restaurantStaff(request).restaurantId);
      return designerPreview(
        db,
        state.restaurant,
        parsed.data.settings,
        parsed.data.points,
        cacheDir,
        assets,
        resolveLanguage(pageQuerySchema.parse(request.query), request.headers['accept-language']),
      );
    },
  );
  app.post(
    '/api/staff/card-designer',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator } } },
    async (request) => {
      const parsed = cardSettingsSchema.safeParse(request.body);
      if (!parsed.success)
        throw new AppError(400, 'INVALID_CARD_SETTINGS', 'designerInvalidSettings');
      const result = await publishCardDesign(
        db,
        restaurantStaff(request).restaurantId,
        parsed.data,
        request.staff!.id,
      );
      if (result.changed) wallets.wake();
      return result;
    },
  );
  for (const kind of ['logo', 'hero'] as const)
    app.post(
      `/api/staff/card-designer/${kind}`,
      {
        bodyLimit: maximumLogoBytes + 65536,
        config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator } },
      },
      async (request) => {
        if (!request.isMultipart())
          throw new AppError(415, 'MULTIPART_REQUIRED', 'designerLogoFormat');
        let upload: { buffer: Buffer; mimetype: string } | undefined;
        try {
          for await (const part of request.parts({
            limits: { fileSize: maximumLogoBytes, files: 1, fields: 0, parts: 1 },
          })) {
            if (part.type !== 'file' || part.fieldname !== kind)
              throw new AppError(400, 'INVALID_LOGO', 'designerLogoMissing');
            upload = { buffer: await part.toBuffer(), mimetype: part.mimetype };
          }
        } catch (error) {
          if (error instanceof AppError) throw error;
          if (error instanceof Error && 'code' in error && error.code === 'FST_REQ_FILE_TOO_LARGE')
            throw new AppError(413, 'LOGO_TOO_LARGE', 'designerLogoSize');
          throw new AppError(400, 'INVALID_LOGO', 'designerLogoInvalid');
        }
        if (!upload) throw new AppError(400, 'INVALID_LOGO', 'designerLogoMissing');
        return storeRestaurantLogo(
          db,
          restaurantStaff(request).restaurantId,
          upload.buffer,
          upload.mimetype,
          cacheDir,
          assets,
          kind,
        );
      },
    );
}
