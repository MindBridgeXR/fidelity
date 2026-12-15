import type { Language } from '../i18n/index.js';
import { messages } from '../i18n/index.js';

export function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character]!;
  });
}

export function page(
  title: string,
  lang: Language,
  content: string,
  options: { scripts?: string[]; head?: string; bodyClass?: string } = {},
): string {
  const t = messages[lang];
  const platformIdentity =
    lang === 'ar' ? 'Fidelity — منصة ولاء التجار' : 'Fidelity — merchant loyalty platform';
  return `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="light">
<title>${escapeHtml(title)} · ${t.appName}</title><link rel="icon" href="/assets/staff-icon-192.png"><link rel="stylesheet" href="/assets/app.css">${options.head ?? ''}${(options.scripts ?? []).map((src) => `<script src="${escapeHtml(src)}" defer></script>`).join('')}</head>
<body${options.bodyClass ? ` class="${escapeHtml(options.bodyClass)}"` : ''}><header class="site-header"><a class="wordmark" href="/?lang=${lang}" aria-label="${platformIdentity}"><span class="brand-mark" aria-hidden="true">f.</span><span class="brand-identity"><span>${t.appName}</span><span class="brand-description">${lang === 'ar' ? 'منصة ولاء التجار' : 'Merchant loyalty platform'}</span></span></a>
<nav aria-label="${t.language}"><a href="?lang=en" lang="en" ${lang === 'en' ? 'aria-current="true"' : ''}>EN</a><span aria-hidden="true">/</span><a href="?lang=ar" lang="ar" ${lang === 'ar' ? 'aria-current="true"' : ''}>العربية</a></nav></header>
<main>${content}</main><footer><span>Fidelity ${lang === 'ar' ? 'من' : 'by'} <a href="https://mindbridgexr.com/" dir="ltr">MindbridgeXR</a></span> · <a href="/about?lang=${lang}">${lang === 'ar' ? 'عن الخدمة' : 'About'}</a> · <a href="/privacy?lang=${lang}">${lang === 'ar' ? 'الخصوصية' : 'Privacy'}</a> · <a href="/contact?lang=${lang}">${lang === 'ar' ? 'تواصل معنا' : 'Contact'}</a></footer></body></html>`;
}

export function errorPage(lang: Language, message: string): string {
  const t = messages[lang];
  return page(
    t.errorTitle,
    lang,
    `<section class="error-page"><div class="eyebrow">${t.appName}</div><h1>${t.errorTitle}</h1><p role="alert">${escapeHtml(message)}</p></section>`,
  );
}
