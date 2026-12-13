import type { CardData } from '../render/card.js';
import type { Language } from '../i18n/index.js';
import { membershipPresentation } from '../cards/membership.js';
import { page, escapeHtml as e } from './html.js';
import { serviceDisclosure } from './service.js';

export function enrollmentWalletPage(
  card: CardData,
  lang: Language,
  ready: boolean,
  userAgent = '',
) {
  const ar = lang === 'ar',
    android = /Android/i.test(userAgent),
    ios = /iPhone|iPad|iPod|Macintosh.*Mobile/i.test(userAgent);
  const model = membershipPresentation(card.restaurant, card.tiers, card.points, lang);
  const title = ar ? 'بطاقة محفظتك' : 'Your wallet card';
  const apple = ar ? 'إضافة إلى محفظة Apple' : 'Add to Apple Wallet';
  const download = `/join/${card.restaurant.slug}/apple.pkpass?lang=${lang}`;
  return page(
    title,
    lang,
    `<section class="form-panel enrollment-wallet">
    ${card.restaurant.logoUrl ? `<img class="merchant-logo" src="${e(card.restaurant.logoUrl)}" alt="${e(card.restaurant.name)}">` : ''}
    <p class="eyebrow">${e(card.restaurant.name)}</p><h1>${title}</h1><h2>${e(card.customerName)}</h2>
    <p role="status">${ar ? 'تم توثيق رقم هاتفك. إذا انقطع الإجراء، يمكنك العودة من هذا المتصفح خلال سبعة أيام لإكمال إضافة بطاقتك.' : 'Your mobile number is verified. If interrupted, return in this browser within seven days to finish adding your card.'}</p>
    <p><strong>${e(model.rank.name)}</strong> · ${e(model.discountText)}</p>
    <p>${e(model.qualifyingText)}</p><p>${e(model.progressText)}</p>
    ${
      !android && ready
        ? `<a class="apple-wallet-badge" href="${e(download)}" aria-label="${apple}"><img src="/assets/add-to-apple-wallet-${lang}.svg" height="48" alt="${apple}"></a>
      <p>${ar ? 'في معاينة بطاقة Apple، اضغط «إضافة» لحفظ البطاقة في المحفظة.' : 'In Apple’s pass preview, tap Add to save the card in Wallet.'}</p>
      ${!ios ? `<a class="secondary-button" href="${e(download)}">${ar ? 'تنزيل بطاقة Apple Wallet' : 'Download Apple Wallet pass'}</a><p>${ar ? 'افتح رابط تسجيل التاجر على iPhone وتحقق من رقمك لإضافة البطاقة هناك.' : 'Open this merchant’s enrollment link on an iPhone and verify your number to add the card there.'}</p>` : ''}`
        : !android
          ? `<p role="status">${ar ? 'إصدار Apple Wallet غير متاح حالياً. يمكنك استخدام بطاقة الويب.' : 'Apple Wallet issuance is currently unavailable. You can use your web card.'}</p>`
          : ''
    }
    ${android ? `<p role="status">${ar ? 'Google Wallet غير متاح بعد. استخدم بطاقة الويب الخاصة بك.' : 'Google Wallet is not available yet. Use your web card.'}</p>` : ''}
    <a class="${android ? 'primary' : 'secondary'}-button" href="/card/${e(card.token)}?lang=${lang}">${ar ? 'عرض بطاقة الويب' : 'Open web card'}</a>
  ${serviceDisclosure(lang, card.restaurant.name)}</section>`,
    { head: '<link rel="stylesheet" href="/assets/enrollment.css">' },
  );
}
