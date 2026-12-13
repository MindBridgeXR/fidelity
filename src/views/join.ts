import type { Restaurant } from '@prisma/client';
import { messages, type Language } from '../i18n/index.js';
import { enrollmentMessages } from '../enrollment/messages.js';
import type { ProgramRevision } from '../programs/service.js';
import { escapeHtml as e, page } from './html.js';
import { serviceDisclosure } from './service.js';
import {
  countryForCode,
  defaultPhoneCountry,
  phoneCountries,
} from '../catalogue/phoneCountries.js';

export function joinPage(
  restaurant: Restaurant,
  lang: Language,
  options: {
    error?: string;
    field?: 'name' | 'phone' | 'countryCode' | 'email';
    email?: string;
    csrfToken?: string;
    program?: ProgramRevision;
    name?: string;
    phone?: string;
    countryCode?: string;
  } = {},
): string {
  const t = messages[lang];
  const m = enrollmentMessages[lang];
  const selected =
    countryForCode(options.countryCode ?? '') ?? defaultPhoneCountry(restaurant.defaultCountry);
  const stepNumber = new Intl.NumberFormat(lang, { minimumIntegerDigits: 2 });
  return page(
    `${t.enrollmentPage} · ${restaurant.name}`,
    lang,
    `<div class="join-grid enrollment-shell">
<div class="restaurant-label">${restaurant.logoUrl ? `<img class="logo" src="${e(restaurant.logoUrl)}" alt="">` : `<span class="restaurant-dot" style="background:${e(restaurant.brandColor)}" aria-hidden="true"></span>`}<span title="${e(restaurant.name)}">${e(restaurant.name)}</span></div>
<section class="enrollment-hero"><div class="enrollment-heading"><div class="eyebrow">${t.loyalty}</div><h1>${m.benefit.replace('{discount}', new Intl.NumberFormat(lang).format(options.program?.tiers[0]?.discountPct ?? 15))}</h1><p class="intro">${m.intro}</p></div>
${options.program ? `<section class="enrollment-program" aria-label="${m.program}"><h2>${e(options.program.name)}</h2><p>${e(options.program.description)}</p><ul>${options.program.tiers.map((tier) => `<li><strong>${e(tier.name)}</strong> · ${new Intl.NumberFormat(lang).format(tier.minPoints)} ${m.threshold} · ${new Intl.NumberFormat(lang).format(tier.discountPct)}% ${m.discount}</li>`).join('')}</ul></section>` : ''}
<ol class="steps enrollment-steps">${[
      [m.step1, m.step1Detail],
      [m.step2, m.step2Detail],
      [m.step3, m.step3Detail],
    ]
      .map(
        ([title, detail], index) =>
          `<li><span class="step-number" aria-hidden="true">${stepNumber.format(index + 1)}</span><div><strong>${title}</strong><p>${detail}</p></div></li>`,
      )
      .join('')}</ol></section>
<section class="form-panel enrollment-form"><h2>${t.joinFormTitle}</h2><p>${m.intro}</p>${serviceDisclosure(lang, restaurant.name)}
${options.error ? `<div class="form-error" id="form-error" role="alert">${e(options.error)}</div>` : ''}
<form method="post" action="/join/${e(restaurant.slug)}?lang=${lang}">
<input type="hidden" name="csrfToken" value="${e(options.csrfToken ?? '')}">
<label for="name">${m.name}</label><input id="name" name="name" type="text" autocomplete="name" enterkeyhint="next" maxlength="100" required placeholder="${t.namePlaceholder}" value="${e(options.name ?? '')}" ${options.field === 'name' ? 'aria-invalid="true" aria-describedby="form-error"' : ''}>
<fieldset class="enrollment-phone"><legend>${t.phone}</legend><div class="enrollment-phone-row" dir="ltr">
<label class="enrollment-sr-only" for="country-code">${t.countryCallingCode}</label><select id="country-code" name="countryCode" autocomplete="tel-country-code" aria-label="${t.countryCallingCode}" ${options.field === 'countryCode' ? 'aria-invalid="true" aria-describedby="form-error"' : ''}>${options.countryCode && !countryForCode(options.countryCode) ? `<option value="${e(options.countryCode)}" selected>${e(options.countryCode)}</option>` : ''}${phoneCountries.map((country) => `<option value="${country.dialCode}" data-example="${country.example}" ${country.iso === selected.iso ? 'selected' : ''}>${country.dialCode} · ${t[country.nameKey]}</option>`).join('')}</select>
<label class="enrollment-sr-only" for="phone">${t.phone}</label><input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" enterkeyhint="go" dir="ltr" maxlength="40" required placeholder="${selected.example}" value="${e(options.phone ?? '')}" aria-describedby="phone-hint${options.field === 'phone' ? ' form-error' : ''}" ${options.field === 'phone' ? 'aria-invalid="true"' : ''}>
</div></fieldset><p class="enrollment-sr-only" id="phone-hint">${t.localPhoneHint}</p><label for="email">${m.email}</label><input id="email" name="email" type="email" autocomplete="email" dir="ltr" maxlength="254" value="${e(options.email ?? '')}" ${options.field === 'email' ? 'aria-invalid="true" aria-describedby="form-error"' : ''}><button class="primary-button" type="submit">${m.submit}</button></form>
<p class="returning">${m.existing}</p></section><p class="enrollment-privacy">${t.privacy}</p></div>`,
    {
      bodyClass: 'enrollment-page',
      scripts: ['/assets/enrollment.js'],
      head: '<link rel="stylesheet" href="/assets/enrollment.css">',
    },
  );
}
