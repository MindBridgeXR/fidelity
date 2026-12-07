import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { resolveLanguage } from '../i18n/index.js';
import { restaurantStaff } from '../auth/session.js';
import type { WalletUpdates } from '../wallet/update.js';
import {
  listPrograms,
  programDetail,
  programStore,
  saveDraft,
  duplicateProgram,
  previewPublication,
  publishProgram,
  previewAssignment,
  assignProgram,
  archiveProgram,
} from './service.js';
import { programsPage, programPage } from './views.js';
const lang = (r: FastifyRequest) => resolveLanguage(r.query, r.headers['accept-language']);
const id = (r: FastifyRequest) => z.object({ id: z.string().uuid() }).parse(r.params).id;
export function programRoutes(app: FastifyInstance, db: PrismaClient, wallets: WalletUpdates) {
  // Registered inside the existing master-authenticated, CSRF-protected plugin.
  app.get('/platform/loyalty', async (r, reply) => {
    const { offset, q } = z
      .object({
        offset: z.coerce.number().int().min(0).max(1000000).default(0),
        q: z.string().trim().max(120).default(''),
      })
      .parse(r.query);
    return reply
      .type('text/html')
      .send(programsPage(r.staff!, lang(r), await listPrograms(db, offset, q), offset, q));
  });
  app.get('/platform/loyalty/:id', async (r, reply) =>
    reply.type('text/html').send(
      programPage(
        r.staff!,
        lang(r),
        await programDetail(db, id(r)),
        await db.restaurant.findMany({
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        await programStore(db).programs.find({ status: 'PUBLISHED' }).sort({ name: 1 }).toArray(),
      ),
    ),
  );
  app.post('/api/platform/programs', async (r) => {
    const p = await saveDraft(db, r.staff!.id, null, r.body);
    return { redirect: `/platform/loyalty/${p._id}?lang=${lang(r)}` };
  });
  app.post('/api/platform/programs/:id/draft', async (r) => {
    await saveDraft(db, r.staff!.id, id(r), r.body);
    return { saved: true };
  });
  app.post('/api/platform/programs/:id/duplicate', async (r) => {
    z.object({}).strict().parse(r.body);
    const p = await duplicateProgram(db, r.staff!.id, id(r));
    return { redirect: `/platform/loyalty/${p._id}?lang=${lang(r)}` };
  });
  app.post('/api/platform/programs/:id/publish/preview', (r) =>
    previewPublication(db, r.staff!.id, id(r), r.body),
  );
  app.post('/api/platform/programs/:id/publish', async (r) => {
    const result = await publishProgram(db, r.staff!.id, id(r), r.body);
    wallets.wake();
    return result;
  });
  app.post('/api/platform/programs/:id/archive', (r) =>
    archiveProgram(
      db,
      r.staff!.id,
      id(r),
      z.object({ expectedDraftRevision: z.number().int().nonnegative() }).strict().parse(r.body)
        .expectedDraftRevision,
    ),
  );
  app.post('/api/platform/program-assignments/preview', (r) =>
    previewAssignment(db, r.staff!.id, r.body),
  );
  app.post('/api/platform/program-assignments', async (r) => {
    const result = await assignProgram(db, r.staff!.id, r.body);
    wallets.wake();
    return result;
  });
  for (const preview of [true, false])
    app.post(
      `/api/platform/merchants/:merchantId/program${preview ? '/preview' : ''}`,
      async (r) => {
        const data = z
            .object({
              programId: z.string().uuid(),
              ...(preview ? {} : { previewToken: z.string().length(64) }),
            })
            .strict()
            .parse(r.body),
          input = { ...data, merchantIds: [restaurantStaff(r).restaurantId] };
        if (preview) return previewAssignment(db, r.staff!.id, input);
        const result = await assignProgram(db, r.staff!.id, input);
        wallets.wake();
        return result;
      },
    );
}
