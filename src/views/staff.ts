import type { StaffIdentity } from '../auth/session.js';
import { messages, type Language } from '../i18n/index.js';
import { escapeHtml as e, page } from './html.js';
import { icon } from './icons.js';
import { languageSwitcher, workspacePage } from './workspace.js';
import { cashierMessages } from '../cashier/messages.js';
import { serviceDisclosure } from './service.js';

export function loginPage(lang: Language, csrfToken: string, error?: string): string {
  const t = messages[lang];
  return page(
    t.signIn,
    lang,
    `<div class="auth-layout"><section class="auth-story"><a href="/?lang=${lang}" class="workspace-brand"><span class="workspace-brand-mark">f.</span>${t.appName}<span class="brand-dot">●</span></a><div class="auth-story-content"><span class="section-kicker">${t.staffArea}</span><h1>${t.authHeadline}</h1><p>${t.authStory}</p><div class="auth-illustration" aria-hidden="true"><div class="illustration-card"><span>${icon('cup')}</span><div class="illustration-lines"><i></i><i></i></div><div class="illustration-stamps">${Array.from({ length: 8 }, (_, i) => `<i class="${i < 5 ? 'filled' : ''}">${icon('check')}</i>`).join('')}</div></div><span class="floating-check">${icon('check')}</span></div></div><small>${t.tagline}</small></section>
<section class="auth-form-side"><div class="auth-language">${languageSwitcher(lang)}</div><div class="auth-form-card reveal"><span class="auth-icon">${icon('shield')}</span><h2>${t.loginTitle}</h2><p>${t.loginIntro}</p>
${serviceDisclosure(lang)}${error ? `<p class="form-error" role="alert">${e(error)}</p>` : ''}
<form action="/staff/login?lang=${lang}" method="post"><input type="hidden" name="csrfToken" value="${e(csrfToken)}">
<label for="email">${t.email}</label><input id="email" name="email" type="email" dir="ltr" required maxlength="254" autocomplete="username" enterkeyhint="next">
<label for="password">${t.password}</label><div class="password-field"><input id="password" name="password" type="password" required maxlength="200" autocomplete="current-password" enterkeyhint="go"><button id="toggle-password" type="button" class="icon-button" aria-label="${t.showPassword}" data-show="${t.showPassword}" data-hide="${t.hidePassword}">${icon('eye')}</button></div>
<button class="action-button auth-submit" type="submit">${t.signIn}${icon('arrow')}</button></form><p class="auth-note">${icon('shield')}${t.privateWorkspace}</p></div></section></div>`,
    {
      bodyClass: 'staff-app auth-page',
      scripts: ['/assets/staff-ui.js'],
      head: '<link rel="stylesheet" href="/assets/staff.css">',
    },
  );
}

export function scannerPage(staff: StaffIdentity, lang: Language): string {
  const t = cashierMessages[lang];
  const config = e(
    JSON.stringify({
      lang,
      csrfToken: staff.csrfToken,
      staffId: staff.id,
      merchantId: staff.restaurantId,
      messages: t,
    }),
  );
  return workspacePage(
    staff,
    lang,
    'scan',
    `<section id="staff-scanner" data-config="${config}">
 <div class="page-heading"><div><h1>${t.title}</h1><p>${t.intro}</p></div></div><noscript><p>${messages[lang].noScript}</p></noscript>
 <p id="offline-banner" class="form-error" role="status" hidden>${t.offline}</p><p id="scanner-status" role="status" aria-live="polite"></p><a id="relogin" href="/staff/login?lang=${lang}" hidden>${messages[lang].signIn}</a>
 <section id="capture-panel" class="scanner-panel"><div class="camera-frame"><div id="qr-reader"></div><div id="camera-hint" class="camera-placeholder">${icon('scan')}<strong>${t.ready}</strong><span>${t.cameraHint}</span></div></div>
 <div class="camera-controls"><button id="start-camera" type="button" class="primary-button">${icon('scan')}${t.scan}</button><button id="stop-camera" type="button" class="secondary-button" hidden>${t.stop}</button></div>
 <details class="manual-entry"><summary>${t.manual}</summary><form id="lookup-form"><label for="token">${t.token}</label><input id="token" name="token" dir="ltr" maxlength="2048" autocomplete="off" autocapitalize="off" spellcheck="false" required><button id="lookup-button" type="submit" class="secondary-button">${t.lookup}</button></form></details></section>
 <section id="customer-panel" class="customer-panel" hidden><div class="customer-card-heading"><span class="metric-icon mint">${icon('users')}</span><strong id="verification-status" class="status-chip"></strong></div><h2 id="customer-name"></h2><div class="purchase-discount"><strong id="purchase-discount"></strong></div>
 <dl class="staff-details"><div><dt>${t.tier}</dt><dd id="customer-rank"></dd></div><div><dt>${t.progress}</dt><dd id="customer-points"></dd></div></dl><p id="next-tier"></p><p>${t.instructions}</p><p id="cooldown" role="status"></p><button id="confirm-discount" class="primary-button" type="button" disabled>${t.confirm}</button><button id="next-customer" class="secondary-button" type="button">${t.cancel}</button></section>
 <section id="confirmation-result" class="confirmation-result" role="status" hidden><strong>${t.confirmed}</strong><p id="applied-discount"></p><p id="next-discount"></p><p id="confirmed-progress"></p><p id="rank-up"></p></section><p class="dashboard-footnote">${t.attestation}</p></section>`,
    ['/assets/html5-qrcode.js', '/assets/scanner.js'],
  );
}
