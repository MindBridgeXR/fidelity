import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { restaurantStaff, type Sessions } from '../auth/session.js';
import { AppError } from '../errors.js';
import { resolveLanguage, messages } from '../i18n/index.js';
import { billingStore } from '../billing/store.js';
import {
  billingDetail,
  savePlan,
  assignPlan,
  previewPayment,
  recordPayment,
  previewCorrection,
  reversePayment,
  grantAccess,
  scheduleCancellation,
} from '../billing/service.js';
import { plansPage, subscriptionsPage, subscriptionDetailPage } from '../views/billing.js';
import { workspacePage } from '../views/workspace.js';
import { escapeHtml as e } from '../views/html.js';
import { billingDecimal } from '../billing/domain.js';
import { tierState, qualifyingCount } from '../commerce/tiers.js';
import { audit } from '../db/administration.js';

const lang = (r: FastifyRequest) => resolveLanguage(r.query, r.headers['accept-language']);
const id = (r: FastifyRequest) => z.object({ id: z.string().uuid() }).parse(r.params).id;
const paymentId = (r: FastifyRequest) =>
  z.object({ paymentId: z.string().uuid() }).parse(r.params).paymentId;
const pagination = z.object({
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
  q: z.string().trim().max(100).default(''),
});
export async function platformBillingRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  sessions: Sessions,
  graceDays: number,
) {
  await app.register(async (platform) => {
    platform.addHook('onRequest', async (request, reply) => {
      request.staff = await sessions.load(request);
      if (!request.staff) {
        if (request.url.startsWith('/api/'))
          throw new AppError(401, 'UNAUTHENTICATED', 'loginRequired');
        return reply.redirect(`/staff/login?lang=${lang(request)}`, 303);
      }
      if (request.staff.role !== 'MASTER_ADMIN') throw new AppError(403, 'FORBIDDEN', 'forbidden');
      if (request.url.startsWith('/api/platform/billing/merchants/')) {
        const merchant = await db.restaurant.findUnique({ where: { id: id(request) } });
        if (!merchant) throw new AppError(404, 'NOT_FOUND', 'notFound');
        request.staff = sessions.forMerchant(request, merchant);
      }
    });
    platform.addHook('preHandler', async (request) => {
      if (request.method !== 'GET') {
        if (!request.headers['content-type']?.startsWith('application/json'))
          throw new AppError(415, 'JSON_REQUIRED', 'invalidRequest');
        sessions.verifyCsrf(request, request.headers['x-csrf-token']);
      }
    });
    const options = {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => request.staff!.id,
        },
      },
    };
    platform.get('/platform/plans', options, async (request, reply) =>
      reply
        .type('text/html')
        .send(
          plansPage(
            request.staff!,
            lang(request),
            await billingStore(db).plans.find({}).sort({ name: 1 }).toArray(),
          ),
        ),
    );
    platform.post('/api/platform/billing/plans', options, (request) =>
      savePlan(db, request.staff!.id, request.body),
    );
    platform.get('/platform/subscriptions', options, async (request, reply) => {
      const { offset } = pagination.parse(request.query);
      const merchants = await db.restaurant.findMany({
        orderBy: { name: 'asc' },
        skip: offset,
        take: 25,
      });
      return reply
        .type('text/html')
        .send(
          subscriptionsPage(
            request.staff!,
            lang(request),
            await Promise.all(merchants.map((merchant) => billingDetail(db, merchant.id))),
            offset,
          ),
        );
    });
    platform.get('/platform/subscriptions/:id', options, async (request, reply) =>
      reply.redirect(`/platform/merchants/${id(request)}/billing?lang=${lang(request)}`, 303),
    );
    platform.get('/api/platform/billing/merchants/:id', options, (request) =>
      billingDetail(db, id(request)),
    );
    platform.post('/api/platform/billing/merchants/:id/assign', options, (request) =>
      assignPlan(db, request.staff!.id, id(request), request.body, graceDays),
    );
    platform.post('/api/platform/billing/merchants/:id/payments/preview', options, (request) =>
      previewPayment(db, request.staff!.id, id(request), request.body),
    );
    platform.post('/api/platform/billing/merchants/:id/payments', options, (request) =>
      recordPayment(db, request.staff!.id, id(request), request.body),
    );
    platform.post(
      '/api/platform/billing/merchants/:id/payments/:paymentId/preview',
      options,
      (request) =>
        previewCorrection(db, request.staff!.id, id(request), paymentId(request), request.body),
    );
    platform.post(
      '/api/platform/billing/merchants/:id/payments/:paymentId/reverse',
      options,
      (request) =>
        reversePayment(db, request.staff!.id, id(request), paymentId(request), request.body),
    );
    platform.post(
      '/api/platform/billing/merchants/:id/payments/:paymentId/correct',
      options,
      (request) => {
        const body = z
          .object({ reversal: z.unknown(), replacement: z.unknown() })
          .strict()
          .parse(request.body);
        return reversePayment(
          db,
          request.staff!.id,
          id(request),
          paymentId(request),
          body.reversal,
          body.replacement,
        );
      },
    );
    platform.post('/api/platform/billing/merchants/:id/grants', options, (request) =>
      grantAccess(db, request.staff!.id, id(request), request.body),
    );
    platform.post('/api/platform/billing/merchants/:id/cancel', options, (request) =>
      scheduleCancellation(db, request.staff!.id, id(request), request.body),
    );
  });
}
export function merchantBillingRoutes(app: FastifyInstance, db: PrismaClient, graceDays = 7) {
  app.get('/staff/billing', async (request, reply) =>
    reply
      .type('text/html')
      .send(
        subscriptionDetailPage(
          request.staff!,
          lang(request),
          await billingDetail(db, restaurantStaff(request).restaurantId),
          request.staff!.role === 'MASTER_ADMIN'
            ? await billingStore(db).plans.find({}).sort({ name: 1 }).toArray()
            : [],
          request.staff!.role === 'MASTER_ADMIN',
          graceDays,
        ),
      ),
  );
  app.get('/api/staff/billing', (request) =>
    billingDetail(db, restaurantStaff(request).restaurantId),
  );
  app.get('/api/staff/billing/:id', (request) => {
    if (id(request) !== restaurantStaff(request).restaurantId)
      throw new AppError(404, 'NOT_FOUND', 'notFound');
    return billingDetail(db, id(request));
  });
  app.get('/api/staff/billing/export', async (request, reply) => {
    const staff = restaurantStaff(request),
      detail = await billingDetail(db, staff.restaurantId);
    const rows = [
      [
        'record_id',
        'received_at_UTC',
        'coverage_start_UTC',
        'coverage_end_UTC',
        'amount',
        'currency',
        'method',
        'external_reference',
        'reversed',
        'notes',
      ],
      ...detail.payments.map((p) => [
        p._id,
        p.receivedAt.toISOString(),
        p.coverageStart.toISOString(),
        p.coverageEnd.toISOString(),
        billingDecimal(p.amountMinor, p.currency),
        p.currency,
        p.method,
        p.externalReference ?? '',
        String(detail.reversals.some((r) => r.paymentId === p._id)),
        p.notes,
      ]),
    ];
    await audit(db, staff.id, staff.restaurantId, 'BILLING_RECORDS_EXPORTED', staff.restaurantId);
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="external-payment-records.csv"')
      .send(csv(rows));
  });
  app.get('/staff/customers', async (request, reply) => {
    const staff = restaurantStaff(request),
      { q, offset } = pagination.parse(request.query),
      language = lang(request);
    const customers = await db.customer.findMany({
      where: {
        restaurantId: staff.restaurantId,
        ...(q
          ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phoneE164: { contains: q } }] }
          : {}),
      },
      include: { pass: true, restaurant: { include: { tiers: true } } },
      orderBy: { name: 'asc' },
      skip: offset,
      take: 25,
    });
    const ar = language === 'ar';
    const heading =
      staff.role === 'MASTER_ADMIN'
        ? ar
          ? 'المستخدمون النهائيون'
          : 'End users'
        : ar
          ? 'عضويات العملاء'
          : 'Customer memberships';
    return reply
      .type('text/html')
      .send(
        workspacePage(
          request.staff!,
          language,
          'customers',
          `<h1>${heading}</h1><form method="get"><label>${ar ? 'بحث' : 'Search'}<input name="q" value="${e(q)}"></label><input name="lang" type="hidden" value="${language}"><button type="submit">${ar ? 'بحث' : 'Search'}</button></form><p><a href="/api/staff/customers/export?q=${encodeURIComponent(q)}&offset=${offset}&lang=${language}">${ar ? 'تصدير الصفحة (CSV)' : 'Export this page (CSV)'}</a></p>${customers.map((customer) => `<article class="v2-panel"><h2>${e(customer.name)}</h2><p dir="ltr">${e(customer.phoneE164)}</p>${customer.pass ? `<p>${messages[language].points}: ${qualifyingCount(customer.pass)} · ${e(tierState(qualifyingCount(customer.pass), customer.restaurant.tiers).rank.name)}</p><a href="${staff.role === 'MASTER_ADMIN' ? `/platform/merchants/${staff.restaurantId}/customers/${customer.id}` : `/card/${customer.pass.token}`}?lang=${language}">${ar ? 'عرض العضوية' : 'View membership'}</a>` : ''}</article>`).join('')}<nav>${offset ? `<a href="?q=${encodeURIComponent(q)}&offset=${offset - 25}&lang=${language}">${ar ? 'السابق' : 'Previous'}</a>` : ''} ${customers.length === 25 ? `<a href="?q=${encodeURIComponent(q)}&offset=${offset + 25}&lang=${language}">${ar ? 'التالي' : 'Next'}</a>` : ''}</nav>`,
        ),
      );
  });
  app.get('/api/staff/customers/export', async (request, reply) => {
    const staff = restaurantStaff(request),
      { offset, q } = pagination.parse(request.query);
    const customers = await db.customer.findMany({
      where: {
        restaurantId: staff.restaurantId,
        ...(q
          ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phoneE164: { contains: q } }] }
          : {}),
      },
      include: { pass: true },
      orderBy: { name: 'asc' },
      skip: offset,
      take: 25,
    });
    await audit(db, staff.id, staff.restaurantId, 'CUSTOMER_PAGE_EXPORTED', staff.restaurantId);
    return reply
      .type('text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="customer-page.csv"')
      .send(
        csv([
          ['name', 'phone', 'qualifying_purchases'],
          ...customers.map((c) => [
            c.name,
            c.phoneE164,
            String(c.pass ? qualifyingCount(c.pass) : 0),
          ]),
        ]),
      );
  });
}
function csv(rows: string[][]) {
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map(
            (value) => `"${(/^[=+@\-\t\r]/.test(value) ? "'" : '') + value.replaceAll('"', '""')}"`,
          )
          .join(','),
      )
      .join('\r\n')
  );
}
