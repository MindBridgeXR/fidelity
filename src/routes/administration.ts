import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { restaurantStaff, type Sessions } from '../auth/session.js';
import {
  invitationSchema,
  merchantSchema,
  menuSchema,
  passwordSchema,
} from '../commerce/schemas.js';
import {
  acceptInvitation,
  audit,
  createMerchant,
  invitationDigest,
  inviteStaff,
  updateStaff,
} from '../db/administration.js';
import { publishMenu, readMenu } from '../db/menu.js';
import { AppError } from '../errors.js';
import { resolveLanguage } from '../i18n/index.js';
import { v2Messages } from '../i18n/v2.js';
import { invitationPage, menuPage, teamPage } from '../views/administration.js';
import { pageQuerySchema } from './validation.js';

const idSchema = z.object({ id: z.string().uuid() });
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const langFor = (request: FastifyRequest) =>
  resolveLanguage(pageQuerySchema.parse(request.query), request.headers['accept-language']);
const emptyBody = z.object({}).strict();

export async function administrationRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  sessions: Sessions,
) {
  app.get(
    '/staff/accept',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { token } = z.object({ token: tokenSchema }).parse(request.query);
      const invitation = await db.staffInvitation.findUnique({
        where: { tokenHash: invitationDigest(token) },
      });
      if (
        !invitation ||
        invitation.acceptedAt ||
        invitation.revokedAt ||
        invitation.expiresAt <= new Date()
      )
        throw new AppError(410, 'INVITATION_UNAVAILABLE', 'invalidRequest');
      return reply
        .type('text/html')
        .send(invitationPage(langFor(request), token, sessions.issueLoginCsrf(reply), invitation));
    },
  );
  app.post(
    '/staff/accept',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const input = z
        .object({
          token: tokenSchema,
          csrfToken: z.string().max(100),
          password: z.string().max(200),
        })
        .strict()
        .parse(request.body);
      sessions.verifyLoginCsrf(request, input.csrfToken);
      const lang = langFor(request);
      if (!passwordSchema.safeParse(input.password).success)
        return reply
          .code(400)
          .type('text/html')
          .send(
            invitationPage(
              lang,
              input.token,
              sessions.issueLoginCsrf(reply),
              { name: '', email: '' },
              v2Messages[lang].passwordHelp,
            ),
          );
      const staff = await acceptInvitation(db, input.token, input.password);
      await sessions.create(request, reply, staff.id);
      return reply.redirect(`/staff/stats?lang=${lang}`, 303);
    },
  );

  await app.register(async (platform) => {
    platform.addHook('onRequest', async (request, reply) => {
      request.staff = await sessions.load(request);
      if (!request.staff) {
        if (request.url.startsWith('/api/'))
          throw new AppError(401, 'UNAUTHENTICATED', 'loginRequired');
        return reply.redirect(`/staff/login?lang=${langFor(request)}`, 303);
      }
      if (request.staff.role !== 'MASTER_ADMIN') throw new AppError(403, 'FORBIDDEN', 'forbidden');
    });
    platform.addHook('preHandler', async (request) => {
      if (request.method !== 'GET') {
        if (!request.headers['content-type']?.startsWith('application/json'))
          throw new AppError(415, 'JSON_REQUIRED', 'invalidRequest');
        sessions.verifyCsrf(request, request.headers['x-csrf-token']);
      }
    });
    const config = {
      rateLimit: {
        max: 60,
        timeWindow: '1 minute',
        keyGenerator: (r: FastifyRequest) => r.staff!.id,
      },
    };
    platform.post('/api/platform/merchants', { config }, async (request, reply) => {
      const merchant = await createMerchant(
        db,
        request.staff!.id,
        merchantSchema.parse(request.body),
      );
      return reply
        .code(201)
        .send({ redirect: `/platform/merchants/${merchant.id}/menu?lang=${langFor(request)}` });
    });
    platform.post('/api/platform/merchants/:id/open', { config }, async (request) => {
      emptyBody.parse(request.body);
      const { id } = idSchema.parse(request.params);
      if (!(await db.restaurant.findUnique({ where: { id } })))
        throw new AppError(404, 'NOT_FOUND', 'notFound');
      await audit(db, request.staff!.id, id, 'MERCHANT_WORKSPACE_OPENED', id);
      return { redirect: `/platform/merchants/${id}?lang=${langFor(request)}` };
    });
  });
}

// Registered inside the role-protected merchant plugin in staff.ts.
export function merchantAdministrationRoutes(app: FastifyInstance, db: PrismaClient) {
  const config = {
    rateLimit: {
      max: 60,
      timeWindow: '1 minute',
      keyGenerator: (r: FastifyRequest) => r.staff!.id,
    },
  };
  app.get('/staff/menu', { config }, async (request, reply) => {
    const staff = restaurantStaff(request);
    const [merchant, menu, purchases] = await Promise.all([
      db.restaurant.findUniqueOrThrow({ where: { id: staff.restaurantId } }),
      readMenu(db, staff.restaurantId),
      db.purchase.findMany({
        where: { restaurantId: staff.restaurantId },
        include: { lines: true, pass: { include: { customer: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 25,
      }),
    ]);
    return reply.type('text/html').send(
      menuPage(
        staff,
        langFor(request),
        merchant,
        menu.items,
        purchases.map((p) => ({
          customer: p.pass.customer.name,
          totalMinor: p.totalMinor,
          currency: p.currency,
          createdAt: p.createdAt,
          lines: p.lines.map((l) => `${l.quantity} × ${l.name} ${l.variant}`).join(', '),
        })),
      ),
    );
  });
  app.get('/api/staff/catalogue', { config }, async (request) =>
    readMenu(db, restaurantStaff(request).restaurantId),
  );
  app.post('/api/staff/menu', { config, bodyLimit: 65536 }, async (request) => {
    const staff = restaurantStaff(request);
    return publishMenu(db, staff.id, staff.restaurantId, menuSchema.parse(request.body));
  });
  app.get('/staff/team', { config }, async (request, reply) => {
    const staff = restaurantStaff(request);
    const [users, invitations] = await Promise.all([
      db.staffUser.findMany({
        where: { restaurantId: staff.restaurantId },
        select: { id: true, name: true, email: true, role: true, disabled: true },
        orderBy: { name: 'asc' },
        take: 200,
      }),
      db.staffInvitation.findMany({
        where: {
          restaurantId: staff.restaurantId,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    return reply
      .type('text/html')
      .send(teamPage(staff, langFor(request), users, invitations, staff.role !== 'MASTER_ADMIN'));
  });
  app.post('/api/staff/invitations', { config }, async (request) => {
    const staff = restaurantStaff(request);
    const token = await inviteStaff(
      db,
      staff.id,
      staff.restaurantId,
      invitationSchema.parse(request.body),
    );
    return { invitationPath: `/staff/accept?token=${token}&lang=${langFor(request)}` };
  });
  app.post('/api/staff/invitations/:id/revoke', { config }, async (request) => {
    emptyBody.parse(request.body);
    const { id } = idSchema.parse(request.params);
    const staff = restaurantStaff(request);
    await db.$transaction(async (tx) => {
      const updated = await tx.staffInvitation.updateMany({
        where: { id, restaurantId: staff.restaurantId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!updated.count) throw new AppError(404, 'NOT_FOUND', 'notFound');
      await audit(tx, staff.id, staff.restaurantId, 'INVITATION_REVOKED', id);
    });
    return { ok: true };
  });
  app.post('/api/staff/team/:id', { config }, async (request) => {
    const { id } = idSchema.parse(request.params);
    const input = z
      .object({ role: z.enum(['MERCHANT']), disabled: z.boolean() })
      .strict()
      .parse(request.body);
    const staff = restaurantStaff(request);
    await updateStaff(db, staff.id, staff.restaurantId, id, input.role, input.disabled);
    return { ok: true };
  });
}
