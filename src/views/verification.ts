import { page, escapeHtml as e } from './html.js';
import type { Language } from '../i18n/index.js';
import { enrollmentMessages } from '../enrollment/messages.js';
import { verificationMessages, verificationProblem } from '../enrollment/verificationMessages.js';
import type { EnrollmentVerification } from '../enrollment/verification.js';
import type { VerificationNotice } from '../enrollment/notice.js';
import { serviceDisclosure } from './service.js';
export function verificationPage(
  merchantName: string,
  slug: string,
  lang: Language,
  csrfToken: string,
  state: Awaited<ReturnType<EnrollmentVerification['state']>>,
  notice?: VerificationNotice,
) {
  const t = verificationMessages[lang],
    m = enrollmentMessages[lang],
    problem =
      (notice && typeof notice === 'object' ? verificationProblem(notice.problem) : undefined) ??
      state.problem ??
      (!state.configured ? 'UNAVAILABLE' : !state.allowed ? 'COUNTRY' : undefined);
  const enabled = state.configured && state.allowed;
  const reference = notice?.correlationId ?? state.correlationId;
  const hidden = `<input type="hidden" name="csrfToken" value="${e(csrfToken)}">`;
  return page(
    enabled ? t.title : m.pending,
    lang,
    `<section class="form-panel verification-panel"><p>${e(merchantName)}</p><h1>${enabled ? t.title : m.pending}</h1><p>${state.sent ? t.sent : t.destination} <bdi>${e(state.maskedPhone)}</bdi></p>${problem ? `<p class="form-error" role="alert">${e(t[problem])}</p>${reference && /^[0-9a-f-]{36}$/i.test(reference) ? `<p>${t.reference}: <bdi>${e(reference)}</bdi></p>` : ''}` : ''}<p>${t.notice}</p>
 <form method="post" action="/join/${slug}/verify?lang=${lang}" data-verification-check>${hidden}<label for="code">${t.code}</label><p id="code-purpose">${e(t.codePurpose.replace('{merchant}', merchantName))}</p><input id="code" name="code" aria-describedby="code-purpose" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" dir="ltr" required ${!state.canCheck ? 'disabled' : ''}><button class="primary-button" type="submit" ${!state.canCheck && !state.canResume ? 'disabled' : ''}>${state.canResume ? t.resume : t.verify}</button></form>
 <form method="post" action="/join/${slug}/send?lang=${lang}" data-verification-resend>${hidden}<button type="submit" class="secondary-button" data-resend-seconds="${state.retrySeconds}" data-wait="${e(t.wait)}" data-ready="${e(t.resend)}" data-allowed="${enabled && state.sendsLeft > 0 && !state.busy && !state.canResume}" ${!enabled || state.sendsLeft < 1 || state.busy || state.canResume || state.retrySeconds > 0 ? 'disabled' : ''}>${state.retrySeconds ? t.wait.replace('{seconds}', String(state.retrySeconds)) : t.resend}</button></form>
 <form method="post" action="/join/${slug}/change-number?lang=${lang}">${hidden}<button class="secondary-button" type="submit">${t.change}</button></form>${serviceDisclosure(lang, merchantName)}</section>`,
    {
      scripts: ['/assets/verification.js'],
      head: '<link rel="stylesheet" href="/assets/enrollment.css">',
    },
  );
}
