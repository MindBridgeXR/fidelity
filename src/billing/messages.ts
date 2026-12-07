import type { Language } from '../i18n/index.js';
export function billingLabel(lang: Language, en: string, ar: string) {
  return lang === 'ar' ? ar : en;
}
const en = {
  LEGACY: 'Existing merchant — rollout pending',
  UNPAID: 'No paid coverage',
  PAID: 'Paid service',
  GRACE: 'Renewal grace period',
  CANCELLATION_SCHEDULED: 'Cancellation scheduled',
  CANCELED: 'Service ended',
  SUSPENDED: 'Coverage expired',
  COMPLIMENTARY: 'Complimentary access — not a payment',
  OVERRIDE: 'Support override — not a payment',
  SCHEDULED: 'Future coverage scheduled',
  ACTIVE: 'Active',
  ARCHIVED: 'Archived',
  MONTHLY: 'Monthly',
  ANNUAL: 'Annual',
  BANK_TRANSFER: 'Bank transfer',
  CASH: 'Cash',
  OTHER: 'Other external payment',
};
const ar: Record<keyof typeof en, string> = {
  LEGACY: 'مطعم سابق — بانتظار تطبيق السياسة',
  UNPAID: 'لا توجد تغطية مدفوعة',
  PAID: 'خدمة مدفوعة',
  GRACE: 'مهلة تجديد',
  CANCELLATION_SCHEDULED: 'تمت جدولة الإلغاء',
  CANCELED: 'انتهت الخدمة',
  SUSPENDED: 'انتهت التغطية',
  COMPLIMENTARY: 'وصول مجاني — ليس دفعة',
  OVERRIDE: 'استثناء دعم — ليس دفعة',
  SCHEDULED: 'تغطية مستقبلية مجدولة',
  ACTIVE: 'نشط',
  ARCHIVED: 'مؤرشف',
  MONTHLY: 'شهري',
  ANNUAL: 'سنوي',
  BANK_TRANSFER: 'تحويل بنكي',
  CASH: 'نقداً',
  OTHER: 'دفعة خارجية أخرى',
};
export function billingStatus(value: string, lang: Language) {
  return (lang === 'ar' ? ar : en)[value as keyof typeof en] ?? value;
}
