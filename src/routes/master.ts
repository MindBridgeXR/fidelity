import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Document } from 'mongodb';
import { z } from 'zod';
import { merchantEnrollmentQr } from '../enrollment/qr.js';
import { enrollmentUrl } from '../enrollment/service.js';
import { restaurantStaff, type Sessions } from '../auth/session.js';
import { AppError } from '../errors.js';
import { resolveLanguage, type Language } from '../i18n/index.js';
import { v2Messages } from '../i18n/v2.js';
import { workspacePage, type WorkspaceSection } from '../views/workspace.js';
import { escapeHtml as e } from '../views/html.js';
import {
  companyOverview,
  collection,
  directory,
  literalSearch,
  serviceStates,
} from '../platform/data.js';
import { entitlement } from '../billing/service.js';
import { billingStatus } from '../billing/messages.js';
import { billingMoney } from '../billing/domain.js';
import { cardDesignerRoutes } from './cardDesigner.js';
import { merchantAdministrationRoutes } from './administration.js';
import { merchantBillingRoutes } from './billing.js';
import { rewardRoutes } from './rewards.js';
import { walletStatusRoutes } from './walletStatus.js';
import type { WalletUpdates } from '../wallet/update.js';
import type { AssetStore } from '../render/assetStore.js';
import { activateMerchant, audit } from '../db/administration.js';
import { merchantSchema } from '../commerce/schemas.js';
import { cashierRoutes } from '../cashier/routes.js';
import type { Config } from '../config.js';
import { programRoutes } from '../programs/routes.js';
import { changeAccountAccess } from '../auth/accounts.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { mongoContext } from '../db/mongo.js';
import { invalidateRestaurantCards } from '../db/cardDesign.js';
import { tierState, qualifyingCount } from '../commerce/tiers.js';

const querySchema = z.object({
  q: z.string().trim().max(120).default(''),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
  merchantId: z.union([z.string().uuid(), z.literal('')]).default(''),
  merchantQ: z.string().trim().max(120).default(''),
  status: z.string().max(40).default(''),
  kind: z.enum(['purchases', 'refunds', 'confirmations']).default('purchases'),
});
const language = (r: FastifyRequest) => resolveLanguage(r.query, r.headers['accept-language']);
const text = (lang: Language, en: string, ar: string) => (lang === 'ar' ? ar : en);
const select = (name: string, label: string, options: [string, string][], value = '') =>
  `<label>${label}<select name="${name}">${options.map(([id, title]) => `<option value="${e(id)}" ${id === value ? 'selected' : ''}>${e(title)}</option>`).join('')}</select></label>`;
const field = (name: string, label: string, value = '', type = 'text') =>
  `<label>${label}<input name="${name}" type="${type}" value="${e(value)}" required maxlength="120"></label>`;
const form = (action: string, body: string, label: string) =>
  `<form class="v2-form" data-v2-form action="${action}">${body}<p class="v2-result" role="status"></p><button class="primary-button" type="submit">${label}</button></form>`;
function screen(r: FastifyRequest, section: WorkspaceSection, body: string) {
  const lang = language(r);
  return workspacePage(
    r.staff!,
    lang,
    section,
    `<section class="v2-workspace" data-v2-config="${e(JSON.stringify({ csrfToken: r.staff!.csrfToken, lang, messages: v2Messages[lang] }))}">${body}</section>`,
    ['/assets/administration.js'],
  );
}
function pagination(r: FastifyRequest, total: number, offset: number) {
  const lang = language(r),
    params = new URLSearchParams(r.query as Record<string, string>);
  const link = (n: number, label: string) => {
    params.set('offset', String(n));
    return `<a href="?${e(params.toString())}">${label}</a>`;
  };
  return `<nav class="master-pagination" aria-label="${text(lang, 'Pagination', 'الصفحات')}">${offset ? link(Math.max(0, offset - 25), text(lang, 'Previous', 'السابق')) : ''}<span>${Math.min(total, offset + 25)} / ${total}</span>${offset + 25 < total ? link(offset + 25, text(lang, 'Next', 'التالي')) : ''}</nav>`;
}
const empty = (lang: Language) =>
  `<p class="master-empty">${text(lang, 'No matching records.', 'لا توجد سجلات مطابقة.')}</p>`;
function scopedRouter(app: FastifyInstance) {
  return new Proxy(app, {
    get(target, key) {
      if (key === 'get' || key === 'post')
        return (path: string, ...args: unknown[]) =>
          Reflect.apply(target[key], target, [
            path
              .replace(/^\/api\/staff/, '/api/platform/merchants/:merchantId')
              .replace(/^\/staff/, '/platform/merchants/:merchantId'),
            ...args,
          ]);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
export async function masterRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  sessions: Sessions,
  wallets: WalletUpdates,
  cacheDir: string,
  assets?: AssetStore,
  graceDays = 7,
  appConfig?: Pick<Config, 'BASE_URL'>,
) {
  await app.register(async (master) => {
    master.addHook('onRequest', async (request, reply) => {
      request.staff = await sessions.load(request);
      if (!request.staff) {
        if (request.url.startsWith('/api/'))
          throw new AppError(401, 'UNAUTHENTICATED', 'loginRequired');
        return reply.redirect(`/staff/login?lang=${language(request)}`, 303);
      }
      if (request.staff.role !== 'MASTER_ADMIN') throw new AppError(403, 'FORBIDDEN', 'forbidden');
      const params = (request.params ?? {}) as { merchantId?: string };
      if (params.merchantId) {
        const id = z.string().uuid().parse(params.merchantId);
        const merchant = await db.restaurant.findUnique({ where: { id } });
        if (!merchant) throw new AppError(404, 'NOT_FOUND', 'notFound');
        request.staff = sessions.forMerchant(request, merchant);
      }
    });
    master.addHook('preHandler', async (request) => {
      if (request.method === 'GET') return;
      if (
        !request.headers['content-type']?.startsWith('application/json') &&
        !request.headers['content-type']?.startsWith('multipart/form-data')
      )
        throw new AppError(415, 'JSON_REQUIRED', 'invalidRequest');
      sessions.verifyCsrf(request, request.headers['x-csrf-token']);
    });
    master.get('/platform', async (request, reply) => {
      const lang = language(request),
        raw = z
          .object({
            start: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .optional(),
            end: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .optional(),
          })
          .parse(request.query);
      const now = new Date(),
        startString =
          raw.start ?? new Date(now.getTime() - 29 * 86400000).toISOString().slice(0, 10),
        endString = raw.end ?? now.toISOString().slice(0, 10);
      const start = new Date(startString + 'T00:00:00Z'),
        end = new Date(endString + 'T00:00:00Z');
      end.setUTCDate(end.getUTCDate() + 1);
      if (
        !Number.isFinite(start.getTime()) ||
        !Number.isFinite(end.getTime()) ||
        start >= end ||
        end.getTime() - start.getTime() > 366 * 86400000
      )
        throw new AppError(400, 'INVALID_RANGE', 'invalidRequest');
      const data = await companyOverview(db, start, end, now),
        L = (en: string, ar: string) => text(lang, en, ar);
      const metric = (title: string, value: number, href: string) =>
        `<article class="v2-panel"><a href="${href}?lang=${lang}">${title}</a><strong class="master-count">${value}</strong></article>`;
      const totals = (rows: typeof data.purchaseTotals) =>
        rows
          .map(
            (row) =>
              `<article class="v2-panel"><h3>${e(row._id)}</h3><p>${row.count} ${L('records', 'سجلات')}</p><strong>${e(billingMoney(row.totalMinor, row._id, lang))}</strong></article>`,
          )
          .join('') || empty(lang);
      return reply.type('text/html').send(
        screen(
          request,
          'platform',
          `<div class="page-heading"><div><div class="section-kicker">Fidelity</div><h1>${L('Company overview', 'نظرة عامة للشركة')}</h1><p>${L('Merchants are platform clients. End users hold separate memberships at each merchant.', 'التجار عملاء المنصة. يحتفظ المستخدمون بعضويات منفصلة لدى كل تاجر.')}</p></div></div><form class="master-filters" method="get"><input type="hidden" name="lang" value="${lang}">${field('start', L('From (UTC)', 'من (UTC)'), startString, 'date')}${field('end', L('Through (UTC)', 'حتى (UTC)'), endString, 'date')}<button class="primary-button">${L('Apply range', 'تطبيق الفترة')}</button></form><div class="master-grid">${metric(L('Total merchants', 'إجمالي التجار'), data.merchants, '/platform/merchants')}${metric(L('Operational merchants', 'التجار النشطون تشغيلياً'), data.operational, '/platform/merchants')}${metric(L('Merchant memberships — not unique people', 'عضويات التجار — ليست أشخاصاً فريدين'), data.memberships, '/platform/end-users')}${metric(
            L('Confirmed purchases in range', 'المشتريات المؤكدة في الفترة'),
            data.purchaseTotals.reduce((n, r) => n + r.count, 0),
            '/platform/purchases',
          )}${metric(
            L('Recorded refunds in range', 'الاستردادات المسجلة في الفترة'),
            data.refundTotals.reduce((n, r) => n + r.count, 0),
            '/platform/purchases',
          )}${metric(L('Subscriptions expiring within 7 days', 'اشتراكات تنتهي خلال 7 أيام'), data.nearingExpiry, '/platform/subscriptions')}${metric(L('Merchants in grace', 'التجار في المهلة'), data.grace, '/platform/subscriptions')}${metric(L('Loyalty confirmations (no amounts)', 'تأكيدات الولاء (دون مبالغ)'), data.loyaltyConfirmations, '/platform/purchases')}${metric(L('Failed wallet deliveries', 'تحديثات المحافظ الفاشلة'), data.failedWallets, '/platform/wallets')}</div><h2>${L('Merchants by current service entitlement', 'التجار حسب استحقاق الخدمة الحالي')}</h2><div class="master-grid">${Object.entries(
            data.statusCounts,
          )
            .map(([status, count]) =>
              metric(billingStatus(status, lang), count, '/platform/merchants'),
            )
            .join(
              '',
            )}</div><h2>${L('Confirmed purchase totals by currency', 'إجمالي المشتريات المؤكدة حسب العملة')}</h2><div class="master-currency">${totals(data.purchaseTotals)}</div><h2>${L('Recorded refund totals by currency', 'إجمالي الاستردادات المسجلة حسب العملة')}</h2><div class="master-currency">${totals(data.refundTotals)}</div><p>${L('Refunds are shown separately; purchase totals retain original confirmed prices. External subscription payments are recorded receipts, not bank-verified revenue.', 'تعرض الاستردادات بشكل منفصل وتحتفظ المشتريات بأسعارها المؤكدة. دفعات الاشتراك إيصالات مسجلة وليست إيرادات متحققة بنكياً.')}</p>`,
        ),
      );
    });
    programRoutes(master, db, wallets);
    master.post('/api/platform/accounts/:id/access', (r) =>
      changeAccountAccess(
        db,
        r.staff!.id,
        z.object({ id: z.string().uuid() }).parse(r.params).id,
        r.body,
      ),
    );
    const sections = [
      ['merchants', 'merchants'],
      ['end-users', 'customers'],
      ['purchases', 'purchases'],
      ['staff', 'team'],
      ['wallets', 'wallets'],
      ['audit', 'audit'],
    ] as const;
    for (const [path, section] of sections)
      master.get(`/platform/${path}`, async (request, reply) => {
        const lang = language(request),
          L = (en: string, ar: string) => text(lang, en, ar),
          q = querySchema.parse(request.query);
        const names = await collection(db, 'Restaurant')
          .find({}, { projection: { id: 1, name: 1 } })
          .sort({ name: 1, id: 1 })
          .limit(200)
          .toArray();
        if (q.merchantId && !names.some((m) => m.id === q.merchantId)) {
          const selected = await collection(db, 'Restaurant').findOne(
            { id: q.merchantId },
            { projection: { id: 1, name: 1 } },
          );
          if (selected) names.push(selected);
        }
        const byId = new Map(names.map((m) => [m.id, m.name as string]));
        let merchantIds: string[] | null = q.merchantId ? [q.merchantId] : null;
        if (q.merchantQ) {
          const matches = await collection(db, 'Restaurant')
            .find(
              { $or: [{ name: literalSearch(q.merchantQ) }, { slug: literalSearch(q.merchantQ) }] },
              { projection: { id: 1 } },
            )
            .toArray();
          const ids = matches.map((m) => String(m.id));
          merchantIds = merchantIds ? merchantIds.filter((id) => ids.includes(id)) : ids;
        }
        const filter: Document = {};
        if (merchantIds) filter.restaurantId = { $in: merchantIds };
        let title = '',
          rows = '',
          total = 0;
        const merchantLink = (id: string, suffix = '') =>
          `<a href="/platform/merchants/${e(id)}${suffix}?lang=${lang}">${e(byId.get(id) ?? id)}</a>`;
        if (section === 'merchants') {
          title = L('Merchants', 'التجار');
          const merchantFilter: Document = {};
          if (merchantIds) merchantFilter.id = { $in: merchantIds };
          if (q.q)
            merchantFilter.$or = [{ name: literalSearch(q.q) }, { slug: literalSearch(q.q) }];
          if (q.status) {
            if (['ACTIVE', 'DRAFT'].includes(q.status)) merchantFilter.status = q.status;
            else
              merchantFilter.id = {
                $in: (await serviceStates(db))
                  .filter(
                    (m) =>
                      m.service.status === q.status && (!merchantIds || merchantIds.includes(m.id)),
                  )
                  .map((m) => m.id),
              };
          }
          const merchantCollection = collection(db, 'Restaurant');
          total = await merchantCollection.countDocuments(merchantFilter);
          const page = await merchantCollection
            .find(merchantFilter, { projection: { id: 1, name: 1, status: 1 } })
            .sort({ name: 1, id: 1 })
            .skip(q.offset)
            .limit(25)
            .toArray();
          for (const row of page) {
            const m = {
              id: String(row.id),
              name: String(row.name),
              status: String(row.status),
              service: await entitlement(db, row.id),
            };
            byId.set(m.id, m.name);
            rows += `<article class="v2-panel master-record"><h2>${merchantLink(m.id)}</h2><p>${L('Operational', 'التشغيل')}: ${e(m.status)} · ${L('Service', 'الخدمة')}: ${billingStatus(m.service.status, lang)}</p></article>`;
          }
          if (section === 'merchants')
            rows += `<details class="v2-panel"><summary>${L('Create merchant', 'إنشاء تاجر')}</summary>${form(
              '/api/platform/merchants',
              field('name', L('Business name', 'اسم النشاط')) +
                field('slug', L('Permanent enrollment slug', 'معرّف التسجيل الدائم')) +
                select('defaultCountry', L('Country', 'الدولة'), [
                  ['QA', 'Qatar'],
                  ['TN', 'Tunisia'],
                  ['DZ', 'Algeria'],
                ]) +
                select('currency', L('Currency', 'العملة'), [
                  ['QAR', 'QAR'],
                  ['TND', 'TND'],
                  ['DZD', 'DZD'],
                ]) +
                field('timeZone', L('Time zone', 'المنطقة الزمنية'), 'Asia/Qatar'),
              L('Create merchant', 'إنشاء تاجر'),
            )}</details>`;
        } else {
          const spec =
            section === 'customers'
              ? ['Customer', { id: 1, name: 1, phoneE164: 1, restaurantId: 1, createdAt: 1 }]
              : section === 'purchases'
                ? q.kind === 'confirmations'
                  ? [
                      'LoyaltyConfirmation',
                      {
                        id: 1,
                        merchantId: 1,
                        discountPct: 1,
                        createdAt: 1,
                        customerName: 1,
                        staffName: 1,
                      },
                    ]
                  : q.kind === 'refunds'
                    ? [
                        'PurchaseRefund',
                        { id: 1, purchaseId: 1, totalMinor: 1, createdAt: 1, reason: 1 },
                      ]
                    : [
                        'Purchase',
                        { id: 1, restaurantId: 1, totalMinor: 1, currency: 1, createdAt: 1 },
                      ]
                : section === 'team'
                  ? [
                      'StaffUser',
                      { id: 1, name: 1, email: 1, role: 1, disabled: 1, restaurantId: 1 },
                    ]
                  : section === 'wallets'
                    ? [
                        'WalletDelivery',
                        { id: 1, passId: 1, provider: 1, status: 1, attempts: 1, updatedAt: 1 },
                      ]
                    : [
                        'AuditEvent',
                        {
                          id: 1,
                          actorId: 1,
                          restaurantId: 1,
                          action: 1,
                          subjectId: 1,
                          createdAt: 1,
                        },
                      ];
          title =
            section === 'customers'
              ? L('End users — merchant memberships', 'المستخدمون النهائيون — عضويات التجار')
              : section === 'purchases'
                ? L('Purchases and refunds', 'المشتريات والاستردادات')
                : section === 'team'
                  ? L('Staff and access', 'الموظفون والصلاحيات')
                  : section === 'wallets'
                    ? L('Wallet operations', 'عمليات المحافظ')
                    : L('Audit log', 'سجل التدقيق');
          const name = spec[0] as string,
            projection = spec[1] as Document;
          if (section === 'purchases' && q.kind === 'confirmations' && merchantIds) {
            delete filter.restaurantId;
            filter.merchantId = { $in: merchantIds };
          }
          if (q.q)
            filter.$or = (
              section === 'customers'
                ? ['name', 'phoneE164']
                : section === 'team'
                  ? ['name', 'email']
                  : section === 'audit'
                    ? ['action', 'actorId', 'subjectId']
                    : ['id']
            ).map((key) => ({ [key]: literalSearch(q.q) }));
          if (q.status && (section === 'wallets' || section === 'team'))
            filter[section === 'wallets' ? 'status' : 'role'] = q.status;
          if (
            (section === 'wallets' || (section === 'purchases' && q.kind === 'refunds')) &&
            merchantIds
          ) {
            delete filter.restaurantId;
            const ids =
              section === 'wallets'
                ? await collection(db, 'Customer')
                    .aggregate<{ id: string }>([
                      { $match: { restaurantId: { $in: merchantIds } } },
                      {
                        $lookup: {
                          from: 'Pass',
                          localField: 'id',
                          foreignField: 'customerId',
                          as: 'passes',
                        },
                      },
                      { $unwind: '$passes' },
                      { $project: { id: '$passes.id' } },
                    ])
                    .toArray()
                : await collection(db, 'Purchase')
                    .find({ restaurantId: { $in: merchantIds } }, { projection: { id: 1 } })
                    .toArray();
            filter[section === 'wallets' ? 'passId' : 'purchaseId'] = { $in: ids.map((i) => i.id) };
          }
          const result = await directory(db, name, filter, q.offset, projection);
          total = result.total;
          const missingIds = [
            ...new Set(
              result.rows
                .map((row) => (row.restaurantId ?? row.merchantId) as string)
                .filter((id) => id && !byId.has(id)),
            ),
          ];
          if (missingIds.length)
            for (const merchant of await collection(db, 'Restaurant')
              .find({ id: { $in: missingIds } }, { projection: { id: 1, name: 1 } })
              .toArray())
              byId.set(merchant.id, String(merchant.name));
          for (const row of result.rows) {
            if (section === 'customers')
              rows += `<article class="v2-panel master-record"><h2><a href="/platform/end-users/${row.id}?lang=${lang}">${e(row.name)}</a></h2><p>${merchantLink(row.restaurantId, '/customers')} · <bdi>${e(row.phoneE164)}</bdi></p><small>${L('Membership ID', 'معرّف العضوية')}: ${e(row.id)}</small></article>`;
            if (section === 'purchases' && q.kind === 'confirmations') {
              rows += `<article class="v2-panel master-record"><h2>${e(row.customerName)}</h2><p>${e(row.discountPct)}% · ${e(row.createdAt.toISOString())} · ${L('No financial amounts', 'دون مبالغ مالية')}</p><a href="/platform/merchants/${row.merchantId}/purchases?confirmationId=${row.id}&lang=${lang}">${L('Open confirmation / void history', 'فتح سجل التأكيد والإلغاء')}</a></article>`;
            }
            if (section === 'purchases' && q.kind !== 'confirmations') {
              const purchase =
                q.kind === 'refunds'
                  ? await collection(db, 'Purchase').findOne(
                      { id: row.purchaseId },
                      { projection: { id: 1, restaurantId: 1, currency: 1 } },
                    )
                  : row;
              if (purchase)
                rows += `<article class="v2-panel master-record"><h2>${merchantLink(purchase.restaurantId, '/purchases')}</h2><p>${e(billingMoney(row.totalMinor, purchase.currency, lang))} · ${e(row.createdAt.toISOString())}</p><a href="/platform/merchants/${purchase.restaurantId}/purchases?purchaseId=${purchase.id}&lang=${lang}">${L('Open purchase and refunds', 'فتح الشراء والاستردادات')} · ${e(purchase.id)}</a>${row.reason ? `<p>${e(row.reason)}</p>` : ''}</article>`;
            }
            if (section === 'team')
              rows += `<article class="v2-panel master-record"><h2>${e(row.name)}</h2><p>${e(row.email)} · ${e(row.role)} · ${row.disabled ? L('Disabled', 'معطل') : L('Enabled', 'مفعل')}</p>${row.restaurantId ? merchantLink(row.restaurantId, '/team') : `<p>${L('Master administrator', 'المدير الرئيسي')}</p>`}${form(
                `/api/platform/accounts/${row.id}/access`,
                select(
                  'role',
                  L('Role', 'الدور'),
                  [
                    ['MASTER_ADMIN', 'MASTER_ADMIN'],
                    ['MERCHANT', 'MERCHANT'],
                  ],
                  row.role,
                ) +
                  select(
                    'merchantId',
                    L('Merchant (required for MERCHANT)', 'التاجر (مطلوب لحساب التاجر)'),
                    [
                      ['', L('No merchant ownership', 'دون ملكية تاجر')],
                      ...names.map((m) => [String(m.id), String(m.name)] as [string, string]),
                    ],
                    row.restaurantId ?? '',
                  ) +
                  `<label><input type="checkbox" name="disabled" ${row.disabled ? 'checked' : ''}>${L('Disabled', 'معطل')}</label>`,
                L('Update access and revoke sessions', 'تحديث الصلاحيات وإلغاء الجلسات'),
              )}</article>`;
            if (section === 'audit') {
              const detail = await collection(db, 'PlatformAuditDetail').findOne(
                { eventId: row.id },
                { projection: { reason: 1 } },
              );
              rows += `<article class="v2-panel master-record"><h2>${e(row.action)}</h2><p>${row.restaurantId ? merchantLink(row.restaurantId, '/audit') : L('Platform', 'المنصة')} · ${e(row.createdAt.toISOString())}</p><p>${L('Actor', 'المنفذ')}: ${e(row.actorId)} · ${L('Subject', 'السجل')}: ${e(row.subjectId)}</p>${detail ? `<p>${e(detail.reason)}</p>` : ''}</article>`;
            }
            if (section === 'wallets') {
              const pass = await collection(db, 'Pass').findOne(
                  { id: row.passId },
                  { projection: { customerId: 1 } },
                ),
                customer = pass
                  ? await collection(db, 'Customer').findOne(
                      { id: pass.customerId },
                      { projection: { restaurantId: 1, name: 1, id: 1 } },
                    )
                  : null;
              rows += `<article class="v2-panel master-record"><h2>${e(row.provider)} · ${e(row.status)}</h2><p>${L('Attempts', 'المحاولات')}: ${row.attempts}</p>${customer ? `<p>${e(customer.name)} · ${merchantLink(customer.restaurantId, '/wallets')}</p>` : ''}</article>`;
            }
          }
        }
        const merchantOptions: [string, string][] = [
          ['', L('All merchants', 'جميع التجار')],
          ...names.map((m) => [m.id, String(m.name)] as [string, string]),
        ];
        const statuses =
          section === 'merchants'
            ? [
                'ACTIVE',
                'DRAFT',
                'LEGACY',
                'UNPAID',
                'PAID',
                'GRACE',
                'SUSPENDED',
                'CANCELED',
                'COMPLIMENTARY',
                'OVERRIDE',
                'SCHEDULED',
                'CANCELLATION_SCHEDULED',
              ]
            : section === 'wallets'
              ? ['PENDING', 'PROCESSING', 'FAILED', 'SUCCEEDED']
              : section === 'team'
                ? ['MASTER_ADMIN', 'MERCHANT']
                : [];
        return reply.type('text/html').send(
          screen(
            request,
            section,
            `<h1>${title}</h1><form class="master-filters" method="get"><input type="hidden" name="lang" value="${lang}"><label>${L('Search', 'بحث')}<input name="q" value="${e(q.q)}" maxlength="120"></label><label>${L('Merchant name or enrollment slug (all merchants)', 'اسم التاجر أو معرّف التسجيل (جميع التجار)')}<input name="merchantQ" value="${e(q.merchantQ)}" maxlength="120"></label>${select('merchantId', L('Merchant', 'التاجر'), merchantOptions, q.merchantId)}${statuses.length ? select('status', L('Status', 'الحالة'), [['', L('All', 'الكل')], ...statuses.map((s) => [s, billingStatus(s, lang)] as [string, string])], q.status) : ''}${
              section === 'purchases'
                ? select(
                    'kind',
                    L('Records', 'السجلات'),
                    [
                      ['purchases', L('Purchases', 'المشتريات')],
                      ['refunds', L('Refunds', 'الاستردادات')],
                      ['confirmations', L('Loyalty confirmations', 'تأكيدات الولاء')],
                    ],
                    q.kind,
                  )
                : ''
            }<button class="primary-button">${L('Search', 'بحث')}</button></form>${rows || empty(lang)}${pagination(request, total, q.offset)}`,
          ),
        );
      });
    master.get('/platform/end-users/:id', async (request, reply) => {
      const id = z.object({ id: z.string().uuid() }).parse(request.params).id;
      const customer = await collection(db, 'Customer').findOne(
        { id },
        { projection: { restaurantId: 1 } },
      );
      if (!customer) throw new AppError(404, 'NOT_FOUND', 'notFound');
      return reply.redirect(
        `/platform/merchants/${customer.restaurantId}/customers/${id}?lang=${language(request)}`,
        303,
      );
    });
    master.get('/platform/merchants/:merchantId', async (request, reply) => {
      const staff = restaurantStaff(request),
        lang = language(request),
        L = (en: string, ar: string) => text(lang, en, ar);
      const merchant = await db.restaurant.findUniqueOrThrow({ where: { id: staff.restaurantId } });
      const enrollment = enrollmentUrl(
        appConfig?.BASE_URL ?? 'http://localhost:3000',
        merchant.slug,
      );
      return reply.type('text/html').send(
        screen(
          request,
          'merchants',
          `<h1>${L('Business profile', 'الملف التجاري')}</h1><p>${L('Operational status', 'الحالة التشغيلية')}: <strong>${e(merchant.status)}</strong> · ${L('Drink currency', 'عملة المشروبات')}: ${e(merchant.currency ?? '—')}</p><p><a href="${e(enrollment)}" target="_blank" rel="noopener">${L('Enrollment URL', 'رابط التسجيل')}: ${e(enrollment)}</a></p><p><a href="/platform/merchants/${merchant.id}/enrollment-qr.png">${L('Download merchant enrollment QR', 'تنزيل رمز تسجيل التاجر')}</a></p>${form(
            `/api/platform/merchants/${merchant.id}/profile`,
            field('name', L('Business name', 'اسم النشاط'), merchant.name) +
              field('timeZone', L('Time zone', 'المنطقة الزمنية'), merchant.timeZone) +
              select(
                'defaultCountry',
                L('Country', 'الدولة'),
                [
                  ['QA', 'Qatar'],
                  ['TN', 'Tunisia'],
                  ['DZ', 'Algeria'],
                ],
                merchant.defaultCountry,
              ) +
              field('reason', L('Audit reason', 'سبب التغيير')),
            L('Save profile', 'حفظ الملف'),
          )}${merchant.status === 'DRAFT' ? form(`/api/platform/merchants/${merchant.id}/activate`, '', L('Activate after readiness checks', 'التفعيل بعد فحص الجاهزية')) : ''}<p>${L('Enrollment slug and membership identifiers are preserved. Operational activation is separate from subscription entitlement.', 'يُحفظ معرّف التسجيل ومعرّفات العضويات. التفعيل التشغيلي منفصل عن استحقاق الاشتراك.')}</p>`,
        ),
      );
    });
    master.post('/api/platform/merchants/:merchantId/activate', async (request) => {
      z.object({}).strict().parse(request.body);
      const actor = restaurantStaff(request);
      await activateMerchant(db, actor.id, actor.restaurantId);
      return { ok: true };
    });
    master.post('/api/platform/merchants/:merchantId/profile', async (request) => {
      const actor = restaurantStaff(request),
        input = merchantSchema
          .pick({ name: true, timeZone: true, defaultCountry: true })
          .extend({ reason: z.string().trim().min(3).max(120) })
          .strict()
          .parse(request.body);
      await db.$transaction(async (tx) => {
        await lockRestaurantProgram(tx, actor.restaurantId, 'write');
        const before = await tx.restaurant.findUniqueOrThrow({ where: { id: actor.restaurantId } });
        await tx.restaurant.update({
          where: { id: actor.restaurantId },
          data: {
            name: input.name,
            timeZone: input.timeZone,
            defaultCountry: input.defaultCountry,
          },
        });
        const event = await audit(
          tx,
          actor.id,
          actor.restaurantId,
          'MERCHANT_PROFILE_UPDATED',
          actor.restaurantId,
        );
        const { database, session } = mongoContext(tx);
        await database.collection('PlatformAuditDetail').insertOne(
          {
            eventId: event.id,
            merchantId: actor.restaurantId,
            actorId: actor.id,
            reason: input.reason,
            before: {
              name: before.name,
              timeZone: before.timeZone,
              defaultCountry: before.defaultCountry,
            },
            after: {
              name: input.name,
              timeZone: input.timeZone,
              defaultCountry: input.defaultCountry,
            },
            createdAt: new Date(),
          },
          { session },
        );
        await invalidateRestaurantCards(tx, actor.restaurantId);
      });
      wallets.wake();
      return { ok: true };
    });
    master.get('/platform/merchants/:merchantId/enrollment-qr.png', async (request, reply) => {
      const merchant = restaurantStaff(request);
      return reply
        .type('image/png')
        .header(
          'Content-Disposition',
          `attachment; filename="${merchant.restaurantSlug}-enrollment.png"`,
        )
        .send(
          await merchantEnrollmentQr(
            appConfig?.BASE_URL ?? 'http://localhost:3000',
            merchant.restaurantSlug,
          ),
        );
    });
    master.get('/platform/merchants/:merchantId/audit', async (request, reply) => {
      const staff = restaurantStaff(request),
        lang = language(request),
        { offset } = querySchema.parse(request.query);
      const { rows, total } = await directory(
        db,
        'AuditEvent',
        { restaurantId: staff.restaurantId },
        offset,
        { action: 1, actorId: 1, subjectId: 1, createdAt: 1 },
      );
      return reply
        .type('text/html')
        .send(
          screen(
            request,
            'audit',
            `<h1>${text(lang, 'Merchant audit log', 'سجل تدقيق التاجر')}</h1>${rows.map((row) => `<article class="v2-panel master-record"><h2>${e(row.action)}</h2><p>${e(row.createdAt.toISOString())}</p><p>${text(lang, 'Actor', 'المنفذ')}: ${e(row.actorId)} · ${e(row.subjectId)}</p></article>`).join('') || empty(lang)}${pagination(request, total, offset)}`,
          ),
        );
    });
    master.get('/platform/merchants/:merchantId/customers/:id', async (request, reply) => {
      const actor = restaurantStaff(request),
        id = z.object({ id: z.string().uuid() }).parse(request.params).id,
        lang = language(request),
        L = (en: string, ar: string) => text(lang, en, ar);
      const customer = await db.customer.findFirst({
        where: { id, restaurantId: actor.restaurantId },
        include: { pass: true, restaurant: { include: { tiers: true } } },
      });
      if (!customer) throw new AppError(404, 'NOT_FOUND', 'notFound');
      const pass = customer.pass,
        state = pass ? tierState(qualifyingCount(pass), customer.restaurant.tiers) : null;
      const jobs = pass
        ? await db.walletDelivery.findMany({
            where: { passId: pass.id },
            select: { provider: true, status: true, attempts: true, updatedAt: true },
          })
        : [];
      return reply
        .type('text/html')
        .send(
          screen(
            request,
            'customers',
            `<h1>${e(customer.name)}</h1><p>${L('Membership ID', 'معرّف العضوية')}: ${customer.id}</p><p><bdi>${e(customer.phoneE164)}</bdi></p>${state && pass ? `<article class="v2-panel"><h2>${e(state.rank.name)} · ${state.rank.discountPct}%</h2><p>${L('Qualifying purchases', 'المشتريات المؤهلة')}: ${qualifyingCount(pass)}</p><p>${state.nextTier ? `${Math.max(0, state.nextTier.minPoints - qualifyingCount(pass))} ${L('purchases to', 'مشتريات إلى')} ${e(state.nextTier.name)}` : L('Highest tier reached', 'تم بلوغ أعلى مستوى')}</p><a href="/platform/merchants/${actor.restaurantId}/purchases?passId=${pass.id}&lang=${lang}">${L('Purchase and refund history', 'سجل الشراء والاسترداد')}</a></article>` : ''}<h2>${L('Wallet delivery', 'تحديثات المحافظ')}</h2>${jobs.map((j) => `<p>${j.provider} · ${j.status} · ${j.attempts} · ${e(j.updatedAt.toISOString())}</p>`).join('') || empty(lang)}<p><a href="/platform/merchants/${actor.restaurantId}/wallets?lang=${lang}">${L('Wallet operations', 'عمليات المحافظ')}</a></p>`,
          ),
        );
    });
    const scoped = scopedRouter(master);
    cashierRoutes(scoped, db, wallets, true);
    merchantAdministrationRoutes(scoped, db);
    merchantBillingRoutes(scoped, db, graceDays);
    rewardRoutes(scoped, db, wallets);
    walletStatusRoutes(scoped, db, wallets);
    cardDesignerRoutes(scoped, db, cacheDir, wallets, assets);
  });
}
