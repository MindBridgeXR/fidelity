import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { restaurantStaff } from '../auth/session.js';
import { resolveLanguage } from '../i18n/index.js';
import { AppError } from '../errors.js';
import { cashierError } from './messages.js';
import { scanMembership, confirmLoyaltyVisit, voidLoyaltyVisit } from './service.js';
import type { WalletUpdates } from '../wallet/update.js';
import { scannerPage } from '../views/staff.js';
export function cashierRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  wallets: WalletUpdates,
  includePage = false,
) {
  if (includePage)
    app.get('/staff/scan', (r, reply) =>
      reply
        .type('text/html')
        .send(
          scannerPage(restaurantStaff(r), resolveLanguage(r.query, r.headers['accept-language'])),
        ),
    );
  for (const operation of ['scan', 'confirm', 'void'] as const)
    app.post(
      operation === 'scan'
        ? '/api/staff/scan-session'
        : operation === 'confirm'
          ? '/api/staff/loyalty-confirmations'
          : '/api/staff/loyalty-confirmations/:id/void',
      {
        config: {
          rateLimit: {
            max: 120,
            timeWindow: '1 minute',
            keyGenerator: (r: FastifyRequest) => `${r.staff!.id}:${r.staff!.restaurantId}`,
          },
        },
      },
      async (r, reply) => {
        const actor = restaurantStaff(r),
          lang = resolveLanguage(r.query, r.headers['accept-language']);
        try {
          if (operation === 'scan') return await scanMembership(db, actor, r.body);
          if (operation === 'void') {
            const result = await voidLoyaltyVisit(
              db,
              actor,
              z.object({ id: z.string().uuid() }).parse(r.params).id,
              r.body,
            );
            wallets.wake();
            return result;
          }
          const result = await confirmLoyaltyVisit(db, actor, r.body);
          if (result.kind === 'refresh')
            return reply.code(409).send({
              error: result.error,
              message: cashierError(result.error, lang),
              refreshed: result.refreshed,
            });
          wallets.wake();
          return result.result;
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          return reply.code(error.statusCode).send({
            error: error.code,
            message: cashierError(error.code, lang, error.details.cooldownRemainingSeconds),
            ...error.details,
          });
        }
      },
    );
}
