import type { Language } from '../i18n/index.js';
export const cashierMessages = {
  en: {
    testing: 'Historical test confirmation',
    scan: 'Scan',
    title: 'Scan. Apply the discount. Confirm.',
    intro: 'Read the customer’s wallet QR. Apply their discount in your POS, then confirm.',
    cameraHint:
      'Allow camera access; the rear camera is preferred. Manual token entry is available below.',
    verified: 'Verified',
    unverified: 'Mobile verification required',
    apply: 'Apply {discount}% off all drinks',
    instructions: 'Apply this discount in your POS, then confirm.',
    confirm: 'Confirm discount granted',
    confirming: 'Confirming…',
    retry: 'Retry confirmation',
    ready: 'Ready to scan',
    manual: 'Enter a token instead',
    lookup: 'Look up customer',
    token: 'Customer QR token',
    tier: 'Current tier',
    progress: 'Qualifying purchases',
    confirmed: 'Discount granted — loyalty visit confirmed',
    applied: 'Discount granted: {discount}%',
    next: 'Current discount for the next purchase: {discount}%',
    unlocked: 'New tier unlocked: {tier}',
    top: 'Highest tier reached',
    remaining: '{count} purchases to {tier}',
    cancel: 'Scan a different customer',
    stop: 'Stop camera',
    offline: 'You are offline. Reconnect to scan or confirm.',
    uncertain:
      'Confirmation outcome unknown. Retry the same confirmation; do not record another visit.',
    expired: 'Scan expired or details changed. Review the refreshed discount and confirm again.',
    cameraDenied:
      'Camera unavailable or permission denied. Allow camera access or use manual token entry.',
    invalid: 'Invalid QR. Scan this customer’s Fidelity wallet QR or enter its token.',
    service: 'Merchant service is unavailable. Contact the platform.',
    missing: 'Card not found for this merchant.',
    mobile: 'Mobile verification required. Confirmation is disabled.',
    program: 'The published loyalty program is unavailable. Contact the platform.',
    migration:
      'This card’s qualifying purchase history needs migration before it can be scanned. Ask the platform administrator to run the tier-progress backfill. No points have been awarded.',
    cooldown: 'A purchase was recently confirmed. Wait {seconds} seconds.',
    consumed: 'This scan has already been confirmed. Scan again only for a new completed purchase.',
    scanMissing: 'This scan is no longer available. Scan the customer again.',
    failed: 'Unable to complete the request. Please try again.',
    void: 'Void loyalty confirmation',
    voidReason: 'Reason for voiding',
    voided: 'Voided — its qualifying purchase point was reversed.',
    voidNote:
      'This corrects loyalty progress only. Refund or cancel any payment separately in your POS.',
    voidRetry: 'Retry pending void',
    visitHistory: 'Loyalty confirmations — no financial amounts',
    attestation:
      'Fidelity relies on your confirmation and cannot independently prove a sale occurred.',
    lookupBusy: 'Looking up customer…',
    financial: 'Detailed purchase and refund history',
  },
  ar: {
    testing: 'تأكيد اختبار سابق',
    scan: 'مسح',
    title: 'امسح البطاقة. طبّق الخصم. أكّد.',
    intro: 'امسح رمز بطاقة العميل. طبّق الخصم في نظام نقاط البيع ثم أكّد.',
    cameraHint: 'اسمح بالوصول إلى الكاميرا؛ تُفضّل الخلفية. يمكن إدخال الرمز يدوياً أدناه.',
    verified: 'موثّق',
    unverified: 'التحقق من الهاتف مطلوب',
    apply: 'طبّق خصم {discount}٪ على جميع المشروبات',
    instructions: 'طبّق هذا الخصم في نظام نقاط البيع ثم أكّد.',
    confirm: 'تأكيد منح الخصم',
    confirming: 'جارٍ التأكيد…',
    retry: 'إعادة محاولة التأكيد',
    ready: 'جاهز للمسح',
    manual: 'إدخال الرمز يدوياً',
    lookup: 'البحث عن العميل',
    token: 'رمز بطاقة العميل',
    tier: 'المستوى الحالي',
    progress: 'المشتريات المؤهلة',
    confirmed: 'تم منح الخصم وتأكيد زيارة الولاء',
    applied: 'الخصم الممنوح: {discount}٪',
    next: 'الخصم الحالي للشراء التالي: {discount}٪',
    unlocked: 'تم فتح مستوى جديد: {tier}',
    top: 'تم بلوغ أعلى مستوى',
    remaining: '{count} مشتريات للوصول إلى {tier}',
    cancel: 'مسح عميل آخر',
    stop: 'إيقاف الكاميرا',
    offline: 'أنت غير متصل. أعد الاتصال للمسح أو التأكيد.',
    uncertain: 'نتيجة التأكيد غير معروفة. أعد محاولة التأكيد نفسه ولا تسجّل زيارة أخرى.',
    expired: 'انتهت صلاحية المسح أو تغيّرت البيانات. راجع الخصم المحدّث ثم أكّد مجدداً.',
    cameraDenied: 'الكاميرا غير متاحة أو لم يُسمح بها. اسمح بالوصول أو أدخل الرمز يدوياً.',
    invalid: 'رمز غير صالح. امسح رمز بطاقة فيديليتي للعميل أو أدخل رمزه.',
    service: 'خدمة التاجر غير متاحة. تواصل مع المنصة.',
    missing: 'لم يتم العثور على البطاقة لدى هذا التاجر.',
    mobile: 'التحقق من الهاتف مطلوب. التأكيد غير متاح.',
    program: 'برنامج الولاء المنشور غير متاح. تواصل مع المنصة.',
    migration:
      'يجب ترحيل سجل المشتريات المؤهلة لهذه البطاقة قبل مسحها. اطلب من مسؤول المنصة تشغيل ترحيل تقدم المستويات. لم تُمنح أي نقاط.',
    cooldown: 'تم تأكيد شراء مؤخراً. انتظر {seconds} ثانية.',
    consumed: 'تم تأكيد هذا المسح بالفعل. امسح مجدداً فقط لعملية شراء مكتملة جديدة.',
    scanMissing: 'هذا المسح لم يعد متاحاً. امسح بطاقة العميل مجدداً.',
    failed: 'تعذر إكمال الطلب. حاول مجدداً.',
    void: 'إلغاء تأكيد الولاء',
    voidReason: 'سبب الإلغاء',
    voided: 'ملغى — تم عكس نقطة الشراء المؤهلة.',
    voidNote:
      'هذا يصحح تقدم الولاء فقط. عالج أي استرداد أو إلغاء للدفع في نظام نقاط البيع بشكل منفصل.',
    voidRetry: 'إعادة محاولة الإلغاء المعلق',
    visitHistory: 'تأكيدات الولاء — دون مبالغ مالية',
    attestation: 'تعتمد فيديليتي على تأكيدك ولا يمكنها إثبات حدوث عملية بيع بصورة مستقلة.',
    lookupBusy: 'جارٍ البحث عن العميل…',
    financial: 'سجل المشتريات المالية والاستردادات',
  },
} as const;
export function cashierError(code: string, lang: Language, seconds?: number) {
  const t = cashierMessages[lang];
  const message =
    code === 'CARD_NOT_FOUND' || code === 'NOT_FOUND'
      ? t.missing
      : code === 'MOBILE_VERIFICATION_REQUIRED'
        ? t.mobile
        : code === 'SERVICE_UNAVAILABLE' || code === 'MERCHANT_INACTIVE'
          ? t.service
          : code === 'TIER_MIGRATION_REQUIRED'
            ? t.migration
            : code === 'PROGRAM_UNAVAILABLE'
              ? t.program
              : code === 'COOLDOWN'
                ? t.cooldown
                : code === 'SCAN_CONSUMED'
                  ? t.consumed
                  : code === 'SCAN_NOT_FOUND'
                    ? t.scanMissing
                    : code === 'SCAN_STALE' || code === 'SCAN_EXPIRED'
                      ? t.expired
                      : code === 'CONFIRMATION_ALREADY_VOIDED'
                        ? t.voided
                        : t.failed;
  return message.replace('{seconds}', String(seconds ?? 0));
}
