import type { StaffIdentity } from '../auth/session.js';
import type { Language } from '../i18n/index.js';
import { escapeHtml as e } from './html.js';
import { workspacePage } from './workspace.js';
import { billingLabel as L, billingStatus } from '../billing/messages.js';
import { billingMoney, billingDecimal } from '../billing/domain.js';
import type { Plan, Payment } from '../billing/store.js';
import type { billingDetail } from '../billing/service.js';

type Detail = Awaited<ReturnType<typeof billingDetail>>;
const input = (name: string, label: string, value = '', type = 'text', required = true) =>
  `<label>${label}<input name="${name}" type="${type}" value="${e(value)}" ${required ? 'required' : ''} ${['notes', 'reason'].includes(name) ? 'maxlength="500"' : ''} ${type === 'datetime-local' ? 'step="0.001"' : ''}></label>`;
const hidden = (name: string, value: string | number) =>
  `<input type="hidden" name="${name}" value="${e(value)}">`;
const select = (name: string, label: string, options: { id: string; name: string }[], value = '') =>
  `<label>${label}<select name="${name}" required>${options.map((option) => `<option value="${e(option.id)}" ${value === option.id ? 'selected' : ''}>${e(option.name)}</option>`).join('')}</select></label>`;
const form = (action: string, body: string, label: string, preview?: string) =>
  `<form class="v2-form" data-billing-form action="${action}" ${preview ? `data-preview="${preview}"` : ''}>${body}<p class="billing-result" role="status"></p><button class="secondary-button" type="submit">${label}</button>${preview ? '<button type="button" class="primary-button billing-confirm" hidden></button>' : ''}</form>`;
function shell(staff: StaffIdentity, lang: Language, content: string, merchantId?: string) {
  return workspacePage(
    staff,
    lang,
    'billing',
    `<section class="v2-workspace" data-billing-config="${e(JSON.stringify({ csrfToken: staff.csrfToken, staffId: staff.id, merchantId, lang, confirm: L(lang, 'Confirm externally received payment', 'تأكيد استلام الدفعة خارجياً'), retry: L(lang, 'Retry the same request', 'إعادة محاولة الطلب نفسه'), uncertain: L(lang, 'Request outcome unknown. Retry the same saved request; do not record another payment.', 'نتيجة الطلب غير معروفة. أعد محاولة الطلب المحفوظ نفسه ولا تسجل دفعة أخرى.'), saved: L(lang, 'Saved. Reloading…', 'تم الحفظ. جار إعادة التحميل…') }))}">${content}</section>`,
    ['/assets/billing.js'],
  );
}
function dates(value: Date | null | undefined, lang: Language) {
  return value
    ? e(
        new Intl.DateTimeFormat(lang, {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'UTC',
        }).format(value),
      ) + ' UTC'
    : '—';
}
export function plansPage(staff: StaffIdentity, lang: Language, plans: Plan[]) {
  const fields = (plan?: Plan) =>
    `${plan ? hidden('id', plan._id) + hidden('revision', plan.revision) : ''}${input('name', L(lang, 'Plan name', 'اسم الخطة'), plan?.name ?? '')}${input('currency', L(lang, 'ISO currency', 'رمز العملة'), plan?.currency ?? '', 'text')}${input('monthly', L(lang, 'Monthly price (blank disables this interval)', 'السعر الشهري (اتركه فارغاً لتعطيله)'), plan?.monthlyMinor ? billingDecimal(plan.monthlyMinor, plan.currency) : '', 'text', false)}${input('annual', L(lang, 'Annual price (blank disables this interval)', 'السعر السنوي (اتركه فارغاً لتعطيله)'), plan?.annualMinor ? billingDecimal(plan.annualMinor, plan.currency) : '', 'text', false)}${select(
      'status',
      L(lang, 'Status', 'الحالة'),
      ['ACTIVE', 'ARCHIVED'].map((id) => ({ id, name: billingStatus(id, lang) })),
      plan?.status ?? 'ACTIVE',
    )}`;
  return shell(
    staff,
    lang,
    `<h1>${L(lang, 'Subscription plans', 'خطط الاشتراك')}</h1><p>${L(lang, 'No prices are preconfigured. Archived plans cannot be newly assigned. Existing agreements and payment snapshots retain their prices.', 'لا توجد أسعار افتراضية. لا يمكن تعيين الخطط المؤرشفة حديثاً. تحتفظ الاتفاقيات والدفعات السابقة بأسعارها.')}</p><a href="/platform/subscriptions?lang=${lang}">${L(lang, 'Merchant subscriptions', 'اشتراكات المطاعم')}</a>${plans.map((plan) => `<article class="v2-panel"><h2>${e(plan.name)}</h2>${form('/api/platform/billing/plans', fields(plan), L(lang, 'Save plan', 'حفظ الخطة'))}</article>`).join('')}<article class="v2-panel"><h2>${L(lang, 'Create plan', 'إنشاء خطة')}</h2>${form('/api/platform/billing/plans', fields(), L(lang, 'Create plan', 'إنشاء خطة'))}</article>`,
  );
}
export function subscriptionsPage(
  staff: StaffIdentity,
  lang: Language,
  rows: Detail[],
  offset: number,
) {
  return shell(
    staff,
    lang,
    `<h1>${L(lang, 'Merchant subscriptions', 'اشتراكات المطاعم')}</h1><p><a href="/platform/plans?lang=${lang}">${L(lang, 'Manage plans', 'إدارة الخطط')}</a></p>${rows.map((row) => `<article class="v2-panel"><h2><a href="/platform/subscriptions/${row.restaurant.id}?lang=${lang}">${e(row.restaurant.name)}</a></h2><p>${e(row.agreement?.planName ?? L(lang, 'No plan assigned', 'لم تُعيّن خطة'))}${row.agreement ? ` · ${billingMoney(row.agreement.priceMinor, row.agreement.currency, lang)} · ${billingStatus(row.agreement.interval, lang)}` : ''}</p><p>${L(lang, 'Operational status', 'الحالة التشغيلية')}: ${e(row.restaurant.status)}</p><p>${L(lang, 'Subscription', 'الاشتراك')}: ${billingStatus(row.subscriptionStatus, lang)} · ${L(lang, 'Service', 'الخدمة')}: ${billingStatus(row.service.status, lang)}</p><p>${L(lang, 'Paid through', 'مدفوع حتى')}: ${dates(row.service.paidThrough, lang)} · ${L(lang, 'Grace deadline', 'نهاية المهلة')}: ${dates(row.service.graceDeadline, lang)}</p></article>`).join('') || '<p>—</p>'}<nav>${offset ? `<a href="?offset=${offset - 25}&lang=${lang}">${L(lang, 'Previous', 'السابق')}</a>` : ''} ${rows.length === 25 ? `<a href="?offset=${offset + 25}&lang=${lang}">${L(lang, 'Next', 'التالي')}</a>` : ''}</nav>`,
  );
}
function paymentFields(row: Detail, lang: Language, payment?: Payment) {
  const agreement = row.agreement!;
  const today = new Date().toISOString().slice(0, 10);
  const start =
    payment?.coverageStart ??
    (agreement.paidThrough && agreement.paidThrough > new Date()
      ? agreement.paidThrough
      : new Date());
  return `${hidden('expectedRevision', agreement.revision)}${input('amount', L(lang, 'Amount received', 'المبلغ المستلم'), billingDecimal(agreement.priceMinor, agreement.currency))}${input('currency', L(lang, 'Currency', 'العملة'), agreement.currency)}${input('receivedAt', L(lang, 'Payment received date (UTC)', 'تاريخ استلام الدفعة (UTC)'), payment?.receivedAt.toISOString().slice(0, 10) ?? today, 'date')}${input('coverageStart', L(lang, 'Coverage starts (UTC)', 'بداية التغطية (UTC)'), start.toISOString().slice(0, -1), 'datetime-local')}${select(
    'method',
    L(lang, 'External payment method', 'طريقة الدفع الخارجي'),
    ['BANK_TRANSFER', 'CASH', 'OTHER'].map((id) => ({ id, name: billingStatus(id, lang) })),
    payment?.method ?? 'BANK_TRANSFER',
  )}${input('externalReference', L(lang, 'External reference (optional)', 'مرجع خارجي (اختياري)'), payment?.externalReference ?? '', 'text', false)}${input('notes', L(lang, 'Notes — no bank/card credentials', 'ملاحظات — دون بيانات الحساب أو البطاقة'), payment?.notes ?? '', 'text', false)}`;
}
export function subscriptionDetailPage(
  staff: StaffIdentity,
  lang: Language,
  row: Detail,
  plans: Plan[],
  manage: boolean,
  graceDays = 7,
) {
  const id = row.restaurant.id,
    base = `/api/platform/billing/merchants/${id}`;
  const policies = `<p>${L(lang, 'Customer membership is free. These are merchant-to-platform subscription records for payments received externally. This page does not collect payments, bank credentials or card details and does not issue tax invoices. A billing reversal corrects this ledger; it does not transfer or refund money.', 'عضوية العملاء مجانية. هذه سجلات اشتراك المطعم لدى المنصة لدفعات مستلمة خارجياً. لا تجمع هذه الصفحة المدفوعات أو بيانات الحسابات والبطاقات ولا تصدر فواتير ضريبية. عكس القيد يصحح السجل ولا يحول الأموال أو يعيدها.')}</p>`;
  const notice =
    row.service.status === 'GRACE'
      ? L(
          lang,
          'Renewal is overdue. Service remains available only until the grace deadline below. Contact the platform to confirm renewal.',
          'التجديد متأخر. تتاح الخدمة فقط حتى نهاية المهلة أدناه. تواصل مع المنصة لتأكيد التجديد.',
        )
      : row.service.available &&
          row.service.expiresAt &&
          row.service.expiresAt.getTime() - Date.now() <= 7 * 86400000
        ? L(
            lang,
            'Service coverage expires within seven days. Contact the platform to arrange renewal.',
            'تنتهي تغطية الخدمة خلال سبعة أيام. تواصل مع المنصة لترتيب التجديد.',
          )
        : !row.service.available
          ? L(
              lang,
              'New enrollments and purchases are unavailable. Contact the platform to activate or renew service. Existing cards and records remain available.',
              'التسجيل والمشتريات الجديدة غير متاحة. تواصل مع المنصة لتفعيل الخدمة أو تجديدها. تبقى البطاقات والسجلات السابقة متاحة.',
            )
          : '';
  const status = `<article class="v2-panel"><h2>${e(row.agreement?.planName ?? L(lang, 'No plan assigned', 'لم تُعيّن خطة'))}</h2>${row.agreement ? `<p>${billingMoney(row.agreement.priceMinor, row.agreement.currency, lang)} · ${billingStatus(row.agreement.interval, lang)}</p>` : ''}<p>${L(lang, 'Operational status', 'الحالة التشغيلية')}: ${e(row.restaurant.status)}</p><p>${L(lang, 'Subscription', 'الاشتراك')}: ${billingStatus(row.subscriptionStatus, lang)}</p>${notice ? `<p role="status"><strong>${notice}</strong></p>` : ''}<p>${L(lang, 'Service access', 'الوصول للخدمة')}: <strong>${billingStatus(row.service.status, lang)}</strong></p><p>${L(lang, 'Paid through', 'مدفوع حتى')}: ${dates(row.service.paidThrough, lang)}</p><p>${L(lang, 'Grace deadline', 'نهاية المهلة')}: ${dates(row.service.graceDeadline, lang)}</p><p>${L(lang, 'Access expiry', 'انتهاء الوصول')}: ${dates(row.service.expiresAt, lang)}</p><p>${L(lang, 'Contact the platform before expiry to arrange and confirm external renewal. Billing/history and authorized refunds remain accessible after expiry.', 'تواصل مع المنصة قبل انتهاء الخدمة لترتيب التجديد الخارجي وتأكيده. تبقى الفوترة والسجل والاستردادات المصرح بها متاحة بعد الانتهاء.')}</p>${!row.service.enforced ? `<p>${L(lang, 'Legacy access is preserved until an explicit rollout. No payment is implied.', 'الوصول السابق محفوظ حتى تطبيق السياسة صراحةً. لا يعني ذلك وجود دفعة.')}</p>` : ''}</article>`;
  const assignment = manage
    ? `<details class="v2-panel"><summary>${L(lang, 'Assign or change agreed plan', 'تعيين الخطة المتفق عليها أو تغييرها')}</summary>${form(
        `${base}/assign`,
        `${hidden('expectedRevision', row.agreement?.revision ?? 0)}${select(
          'planId',
          L(lang, 'Plan', 'الخطة'),
          plans
            .filter((plan) => plan.status === 'ACTIVE')
            .map((plan) => ({ id: plan._id, name: plan.name })),
          row.agreement?.planId,
        )}${select(
          'interval',
          L(lang, 'Interval', 'الفترة'),
          ['MONTHLY', 'ANNUAL'].map((id) => ({ id, name: billingStatus(id, lang) })),
          row.agreement?.interval ?? 'MONTHLY',
        )}${input('agreedPrice', L(lang, 'Agreed price override (blank uses listed price)', 'سعر متفق عليه خاص (فارغ للسعر المعلن)'), '', 'text', false)}${input('graceDays', L(lang, 'Renewal grace days', 'أيام مهلة التجديد'), String(row.agreement?.graceDays ?? graceDays), 'number')}${input('reason', L(lang, 'Reason', 'السبب'))}<label><input type="checkbox" name="applyRollout" required>${L(lang, 'Apply enforced policy now. Assigning a plan alone grants no paid access.', 'تطبيق السياسة الآن. تعيين الخطة وحده لا يمنح وصولاً مدفوعاً.')}</label>`,
        L(lang, 'Save agreement', 'حفظ الاتفاقية'),
      )}</details>`
    : '';
  const payment =
    manage && row.agreement
      ? `<article class="v2-panel"><h2>${L(lang, 'Record payment / renew coverage', 'تسجيل دفعة / تجديد التغطية')}</h2><p>${L(lang, 'Review dates first. One complete monthly/annual period is recorded at the agreed price. Valid renewed coverage clears scheduled cancellation; future coverage does not start early.', 'راجع التواريخ أولاً. تسجّل فترة شهرية أو سنوية كاملة بالسعر المتفق عليه. يلغي التجديد الصالح الإلغاء المجدول ولا تبدأ التغطية المستقبلية قبل موعدها.')}</p>${form(`${base}/payments`, paymentFields(row, lang), L(lang, 'Preview coverage dates', 'معاينة تواريخ التغطية'), `${base}/payments/preview`)}</article><article class="v2-panel"><h2>${L(lang, 'Cancel at paid coverage end', 'إلغاء عند انتهاء التغطية المدفوعة')}</h2>${form(`${base}/cancel`, hidden('expectedRevision', row.agreement.revision) + input('reason', L(lang, 'Reason', 'السبب')), L(lang, 'Schedule cancellation', 'جدولة الإلغاء'))}<p>${L(lang, 'No grace period is added after scheduled cancellation.', 'لا تضاف مهلة بعد الإلغاء المجدول.')}</p></article>`
      : '';
  const grants = manage
    ? `<details class="v2-panel"><summary>${L(lang, 'Complimentary or support access', 'وصول مجاني أو استثناء دعم')}</summary>${form(
        `${base}/grants`,
        `${select(
          'kind',
          L(lang, 'Access type — never recorded as payment', 'نوع الوصول — لا يسجّل كدفعة'),
          ['COMPLIMENTARY', 'OVERRIDE'].map((id) => ({ id, name: billingStatus(id, lang) })),
        )}${input('expiresAt', L(lang, 'Expires at UTC midnight (no grace)', 'ينتهي عند منتصف الليل UTC (دون مهلة)'), '', 'date')}${input('reason', L(lang, 'Mandatory reason', 'السبب الإلزامي'))}<label><input name="applyRollout" type="checkbox" required>${L(lang, 'Apply enforced policy and this time-limited grant', 'تطبيق السياسة وهذا الوصول المؤقت')}</label>`,
        L(lang, 'Grant temporary access', 'منح وصول مؤقت'),
      )}</details>`
    : '';
  const history = row.payments
    .map((p) => {
      const reversed = row.reversals.find((reversal) => reversal.paymentId === p._id);
      return `<article class="v2-panel"><h3>${billingMoney(p.amountMinor, p.currency, lang)}</h3><p>${billingStatus(p.method, lang)} · ${dates(p.receivedAt, lang)}</p><p>${dates(p.coverageStart, lang)} → ${dates(p.coverageEnd, lang)}</p><p>${e(p.agreement.planName)} · ${billingStatus(p.agreement.interval, lang)} · ${L(lang, 'Agreed price snapshot', 'السعر المحفوظ')}: ${billingMoney(p.agreement.priceMinor, p.agreement.currency, lang)}</p><p>${e(p.externalReference ?? '')} ${e(p.notes)}</p>${reversed ? `<p>${L(lang, 'Reversed / corrected', 'معكوس / مصحح')}: ${e(reversed.reason)}</p>` : manage ? `<details><summary>${L(lang, 'Reverse or correct this entry', 'عكس هذا القيد أو تصحيحه')}</summary>${form(`${base}/payments/${p._id}/reverse`, input('reason', L(lang, 'Mandatory reversal reason', 'سبب العكس الإلزامي')), L(lang, 'Record reversal', 'تسجيل العكس'))}${row.agreement ? form(`${base}/payments/${p._id}/correct`, paymentFields(row, lang, p) + input('reason', L(lang, 'Mandatory correction reason', 'سبب التصحيح الإلزامي')), L(lang, 'Preview corrected coverage', 'معاينة التغطية المصححة'), `${base}/payments/${p._id}/preview`) : ''}</details>` : ''}</article>`;
    })
    .join('');
  return shell(
    staff,
    lang,
    `<h1>${L(lang, 'Subscription & external billing', 'الاشتراك والفوترة الخارجية')} · ${e(row.restaurant.name)}</h1>${policies}${status}${manage ? `<p><a href="/platform/subscriptions?lang=${lang}">${L(lang, 'Subscription directory', 'دليل الاشتراكات')}</a> · <a href="/platform/plans?lang=${lang}">${L(lang, 'Plans', 'الخطط')}</a></p>` : `<p><a href="/api/staff/billing/export?lang=${lang}">${L(lang, 'Export payment records (CSV)', 'تصدير سجلات الدفع (CSV)')}</a></p>`}${assignment}${payment}${grants}<h2>${L(lang, 'External payment and coverage history', 'سجل الدفعات والتغطية')}</h2>${history || `<p>${L(lang, 'No externally received payments recorded.', 'لم تسجّل دفعات مستلمة خارجياً.')}</p>`}<h2>${L(lang, 'Temporary grants — separate from payment', 'وصول مؤقت — منفصل عن الدفع')}</h2>${row.grants.map((grant) => `<p>${billingStatus(grant.kind, lang)} · ${dates(grant.startsAt, lang)} → ${dates(grant.expiresAt, lang)} · ${e(grant.reason)}</p>`).join('')}${manage ? `<h2>${L(lang, 'Administrative audit reasons', 'أسباب الإجراءات الإدارية')}</h2>${row.notes.map((note) => `<p>${e(note.action)} · ${dates(note.createdAt, lang)} · ${e(note.reason)}</p>`).join('')}` : ''}`,
    id,
  );
}
