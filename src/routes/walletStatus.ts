import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { restaurantStaff } from '../auth/session.js';
import { resolveLanguage } from '../i18n/index.js';
import { AppError } from '../errors.js';
import { acquireTransactionLock } from '../db/mongo.js';
import { audit } from '../db/administration.js';
import { workspacePage } from '../views/workspace.js';
import { escapeHtml as e } from '../views/html.js';
import type { WalletUpdates } from '../wallet/update.js';

export function walletStatusRoutes(app: FastifyInstance, db: PrismaClient, wallets: WalletUpdates) {
  app.get('/staff/wallets', async (request, reply) => {
    const staff = restaurantStaff(request);
    const lang = resolveLanguage(request.query, request.headers['accept-language']);
    const ar = lang === 'ar';
    const title = ar ? 'تحديثات المحافظ' : 'Wallet updates';
    const retry = ar ? 'إعادة محاولة التحديث الفاشل' : 'Retry failed update';
    const jobs = await db.walletDelivery.findMany({
      where: { pass: { customer: { restaurantId: staff.restaurantId } } },
      include: { pass: { include: { customer: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    const note = ar
      ? 'التحديثات غير متزامنة. تعني حالة النجاح اكتمال مهمة العامل ولا تثبت تثبيت البطاقة أو تحديث الجهاز. يتطلب الاختبار الحقيقي إصدار بطاقة وإعداد بيانات المزود.'
      : 'Updates are asynchronous. Succeeded means the worker completed the job; it does not prove a pass was installed or a device refreshed. Real-device testing requires provider credentials and an issued pass.';
    const config = e(
      JSON.stringify({
        csrfToken: request.staff!.csrfToken,
        lang,
        failed: ar
          ? 'تعذرت إعادة المحاولة. أعد تحميل الصفحة وحاول مجدداً.'
          : 'Retry failed. Reload and try again.',
      }),
    );
    return reply
      .type('text/html')
      .send(
        workspacePage(
          request.staff!,
          lang,
          'wallets',
          `<section data-wallet-status="${config}"><h1>${title}</h1><p>${note}</p><p>Google: ${wallets.mode} · Apple: ${wallets.apple.mode}</p><p>${ar ? 'في وضع المعاينة أو عند غياب بيانات المزود تبقى المهام معلقة، ولا يُدّعى تسليمها.' : 'Mock or unavailable providers leave jobs pending; no live delivery is claimed.'}</p><p id="wallet-feedback" role="status"></p>${jobs.map((job) => `<article class="v2-panel"><h2>${e(job.pass.customer.name)} · ${job.provider}</h2><p>${job.status} · ${ar ? 'المحاولات' : 'Attempts'}: ${job.attempts} · ${e(job.updatedAt.toISOString())}</p>${job.lastErrorCode ? `<p>${e(job.lastErrorCode.replace(/[^A-Z_]/g, '').slice(0, 80))}</p>` : ''}${job.status === 'FAILED' ? `<button type="button" class="secondary-button" data-retry-wallet="${job.id}">${retry}</button>` : ''}</article>`).join('') || `<p>${ar ? 'لا توجد تحديثات.' : 'No updates yet.'}</p>`}</section>`,
          ['/assets/wallet-status.js'],
        ),
      );
  });
  app.post('/api/staff/wallets/:id/retry', async (request) => {
    const actor = restaurantStaff(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    z.object({}).strict().parse(request.body);
    await db.$transaction(async (tx) => {
      const job = await tx.walletDelivery.findFirst({
        where: { id, pass: { customer: { restaurantId: actor.restaurantId } } },
      });
      if (!job) throw new AppError(404, 'NOT_FOUND', 'notFound');
      await acquireTransactionLock(tx, `pass:${job.passId}`);
      const changed = await tx.walletDelivery.updateMany({
        where: { id, status: 'FAILED' },
        data: {
          status: 'PENDING',
          attempts: 0,
          availableAt: new Date(),
          lastErrorCode: null,
          leaseToken: null,
          lockedUntil: null,
          revision: { increment: 1n },
        },
      });
      if (changed.count !== 1) throw new AppError(409, 'DELIVERY_NOT_FAILED', 'invalidRequest');
      await audit(tx, actor.id, actor.restaurantId, 'WALLET_DELIVERY_RETRIED', id);
    });
    wallets.wake();
    return { queued: true };
  });
}
