import type { VerifyProblem } from './provider.js';
export const verificationMessages = {
  en: {
    title: 'Verify your mobile number',
    sent: 'Enter the six-digit code sent to',
    destination: 'Mobile number',
    code: 'Verification code',
    codePurpose:
      'This code verifies your mobile number for your loyalty membership with {merchant} on Fidelity. Enter only the SMS code you requested for this enrollment, not a code for another service.',
    verify: 'Verify mobile',
    resend: 'Resend code',
    wait: 'Resend available in {seconds} seconds',
    change: 'Change number',
    resume: 'Complete verified enrollment',
    notice:
      'Sending a code does not complete enrollment. Your phone is verified only after the code is approved.',
    UNAVAILABLE: 'SMS verification is not available yet. Please try later.',
    COUNTRY: 'SMS verification is not approved for this destination. Contact the merchant.',
    FRAUD_BLOCK:
      'The SMS provider temporarily blocked this number’s prefix for fraud protection. Wait up to 12 hours before trying again. Contact the platform if this continues.',
    // TRIAL is retained only to display older stored failures without asserting account type.
    TRIAL: 'The SMS provider restricted this request. Contact the platform for assistance.',
    ACCOUNT_RESTRICTION:
      'The SMS provider restricted this request. Contact the platform for assistance.',
    reference: 'Support reference',
    DESTINATION: 'SMS is unavailable for this number. Check that it is a supported mobile number.',
    THROTTLED: 'Too many requests. Wait before requesting or checking another code.',
    EXPIRED:
      'This code has expired or is no longer available. Request a new code if attempts remain.',
    ATTEMPTS:
      'Five incorrect checks or the provider limit was reached. This challenge cannot be checked again.',
    UNKNOWN:
      'The provider response is uncertain. No verification has been assumed. Do not automatically resend; wait and explicitly request another code, or restart after it expires.',
    INCORRECT: 'The code is incorrect. Please check the SMS and try again.',
    BUSY: 'A request is already in progress. Wait, then refresh this page.',
    SEND_LIMIT: 'The send limit for this enrollment has been reached. Please try later.',
    CONFIGURATION:
      'SMS verification is unavailable because the provider configuration needs attention.',
  },
  ar: {
    title: 'تحقق من رقم هاتفك',
    sent: 'أدخل الرمز المكوّن من ستة أرقام المُرسل إلى',
    destination: 'رقم الهاتف',
    code: 'رمز التحقق',
    codePurpose:
      'يُستخدم هذا الرمز للتحقق من رقم هاتفك لعضوية الولاء لدى {merchant} على منصة Fidelity. أدخل فقط رمز الرسالة الذي طلبته لهذا التسجيل، وليس رمزاً لخدمة أخرى.',
    verify: 'التحقق من الهاتف',
    resend: 'إعادة إرسال الرمز',
    wait: 'إعادة الإرسال متاحة خلال {seconds} ثانية',
    change: 'تغيير الرقم',
    resume: 'إكمال التسجيل الموثّق',
    notice: 'إرسال الرمز لا يُكمل التسجيل. يتم توثيق الهاتف فقط بعد اعتماد الرمز.',
    UNAVAILABLE: 'التحقق عبر الرسائل غير متاح بعد. حاول لاحقاً.',
    COUNTRY: 'التحقق عبر الرسائل غير معتمد لهذه الوجهة. تواصل مع التاجر.',
    FRAUD_BLOCK:
      'حظر مزود الرسائل بادئة هذا الرقم مؤقتاً للحماية من الاحتيال. انتظر حتى 12 ساعة قبل المحاولة مجدداً. تواصل مع المنصة إذا استمر الحظر.',
    TRIAL: 'قيّد مزود الرسائل هذا الطلب. تواصل مع المنصة للمساعدة.',
    ACCOUNT_RESTRICTION: 'قيّد مزود الرسائل هذا الطلب. تواصل مع المنصة للمساعدة.',
    reference: 'مرجع الدعم',
    DESTINATION: 'الرسائل غير متاحة لهذا الرقم. تأكد من أنه رقم هاتف محمول مدعوم.',
    THROTTLED: 'طلبات كثيرة. انتظر قبل طلب رمز أو التحقق مجدداً.',
    EXPIRED: 'انتهت صلاحية الرمز أو لم يعد متاحاً. اطلب رمزاً جديداً إذا بقيت محاولات.',
    ATTEMPTS: 'تم بلوغ خمس محاولات خاطئة أو حدّ المزود. لا يمكن التحقق من هذا الرمز مجدداً.',
    UNKNOWN:
      'نتيجة طلب المزود غير مؤكدة. لم يُفترض نجاح التحقق. لا تُعد الإرسال تلقائياً؛ انتظر ثم اطلب رمزاً صراحةً أو ابدأ بعد انتهاء الصلاحية.',
    INCORRECT: 'الرمز غير صحيح. راجع الرسالة وحاول مجدداً.',
    BUSY: 'هناك طلب قيد التنفيذ. انتظر ثم حدّث الصفحة.',
    SEND_LIMIT: 'تم بلوغ حد إرسال الرموز لهذا التسجيل. حاول لاحقاً.',
    CONFIGURATION: 'التحقق غير متاح لأن إعدادات مزود الرسائل تحتاج إلى مراجعة.',
  },
} as const;
export function verificationProblem(value: unknown): VerifyProblem | undefined {
  return typeof value === 'string' &&
    /^[A-Z_]+$/.test(value) &&
    Object.hasOwn(verificationMessages.en, value)
    ? (value as VerifyProblem)
    : undefined;
}
