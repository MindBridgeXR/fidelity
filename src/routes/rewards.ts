import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { restaurantStaff } from '../auth/session.js';
import { AppError } from '../errors.js';
import { readLoyaltySettings } from '../db/loyaltyPrograms.js';
import { quoteRefund, refundPurchase, refundQuoteSchema, refundSchema } from '../db/refunds.js';
import { resolveLanguage } from '../i18n/index.js';
import { confirmationHistory } from '../cashier/service.js';
import { purchasesPage } from '../views/rewards.js';
import type { WalletUpdates } from '../wallet/update.js';

export function rewardRoutes(app: FastifyInstance, db: PrismaClient, wallets: WalletUpdates) {
  const config = {
    rateLimit: {
      max: 60,
      timeWindow: '1 minute',
      keyGenerator: (r: FastifyRequest) => r.staff!.id,
    },
  };
  const langFor = (r: FastifyRequest) => resolveLanguage(r.query, r.headers['accept-language']);
  const idSchema = z.object({ id: z.string().uuid() });
  app.get('/api/staff/loyalty', { config }, (request) =>
    readLoyaltySettings(db, restaurantStaff(request).restaurantId),
  );
  app.post('/api/staff/loyalty', { config }, async (request) => {
    void request;
    throw new AppError(410, 'LOYALTY_MODES_RETIRED', 'invalidRequest');
  });
  app.get('/staff/purchases', { config }, async (request, reply) => {
    const staff = restaurantStaff(request);
    const { offset, purchaseId, passId, confirmationId } = z
      .object({
        offset: z.coerce.number().int().min(0).max(100000).default(0),
        purchaseId: z.string().uuid().optional(),
        confirmationId: z.string().uuid().optional(),
        passId: z.string().uuid().optional(),
      })
      .parse(request.query);
    const purchases = confirmationId
      ? []
      : await db.purchase.findMany({
          where: {
            restaurantId: staff.restaurantId,
            ...(purchaseId ? { id: purchaseId } : {}),
            ...(passId ? { passId } : {}),
          },
          include: {
            lines: true,
            refunds: { include: { lines: true } },
            pass: { include: { customer: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 25,
          skip: offset,
        });
    return reply
      .type('text/html')
      .send(
        purchasesPage(
          staff,
          langFor(request),
          purchases,
          offset,
          purchaseId
            ? []
            : await confirmationHistory(db, staff.restaurantId, { offset, passId, confirmationId }),
        ),
      );
  });
  app.get('/api/staff/purchases/:id', { config }, async (request) => {
    const purchase = await db.purchase.findFirst({
      where: {
        id: idSchema.parse(request.params).id,
        restaurantId: restaurantStaff(request).restaurantId,
      },
      include: { lines: true, refunds: { include: { lines: true } } },
    });
    if (!purchase) throw new AppError(404, 'NOT_FOUND', 'notFound');
    return {
      id: purchase.id,
      createdAt: purchase.createdAt,
      currency: purchase.currency,
      subtotalMinor: purchase.subtotalMinor,
      discountMinor: purchase.discountMinor,
      totalMinor: purchase.totalMinor,
      lines: purchase.lines,
      refunds: purchase.refunds.map((r) => ({
        id: r.id,
        totalMinor: r.totalMinor,
        reason: r.reason,
        lines: r.lines,
      })),
    };
  });
  app.post('/api/staff/purchases/:id/refund-quote', { config }, (request) => {
    return quoteRefund(
      db,
      restaurantStaff(request).restaurantId,
      idSchema.parse(request.params).id,
      refundQuoteSchema.parse(request.body),
    );
  });
  app.post('/api/staff/purchases/:id/refund', { config }, async (request) => {
    const result = await refundPurchase(
      db,
      restaurantStaff(request),
      idSchema.parse(request.params).id,
      refundSchema.parse(request.body),
    );
    wallets.wake();
    return result;
  });
}
