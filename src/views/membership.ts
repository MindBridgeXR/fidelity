import type { Language } from '../i18n/index.js';
import { messages } from '../i18n/index.js';
import type { membershipPresentation } from '../cards/membership.js';
import { escapeHtml as e } from './html.js';

export function membershipCard(
  model: ReturnType<typeof membershipPresentation>,
  lang: Language,
  content: {
    merchantName: string;
    customerName: string;
    tagline?: string | null;
    logoUrl?: string | null;
    artUrl: string;
    qrDataUrl: string;
    theme: string;
    preview?: boolean;
    version?: string;
    token?: string;
  },
) {
  const t = messages[lang];
  const id = (name: string) => (content.preview ? ` id="preview-${name}"` : '');
  const number = new Intl.NumberFormat(lang);
  return `<article ${content.preview ? 'id="preview-card"' : ''} class="loyalty-card membership-card ${content.preview ? 'designer-preview-card' : ''}" data-theme="${e(content.theme)}" ${content.version ? `data-card-version="${e(content.version)}" data-state-url="/api/card/${e(content.token ?? '')}/state"` : ''} style="--member-bg:${model.background};--member-ink:${model.foreground};--member-accent:${model.accent};--tier-color:${model.rank.color};--tier-ink:${model.tierForeground}">
    <header class="membership-header"><div class="membership-merchant"><span class="membership-monogram"${id('monogram')} ${content.logoUrl ? 'hidden' : ''} aria-hidden="true">${e(Array.from(content.merchantName)[0] ?? 'M')}</span><img${id('logo')} class="membership-logo" src="${e(content.logoUrl ?? '/assets/wallet-logo.png')}" alt="" ${content.logoUrl ? '' : 'hidden'}><strong${id('name')}>${e(content.merchantName)}</strong></div><div class="membership-customer"><span class="membership-label">${t.member}</span><strong${id('customer')}>${e(content.customerName)}</strong></div></header>
    <p${id('tagline')} class="membership-tagline" ${content.tagline ? '' : 'hidden'}>${e(content.tagline ?? '')}</p>
    <div class="membership-art" aria-hidden="true"><img${id('strip')} src="${e(content.artUrl)}" width="1125" height="432" alt=""></div>
    <div class="membership-details"><div class="membership-benefit card-data"><span${id('rank')} class="membership-tier">${e(model.rank.name)}</span><strong${id('discount')}>${number.format(model.rank.discountPct)}%</strong><span class="membership-off">${lang === 'ar' ? 'خصم على جميع المشروبات' : 'off all drinks'}</span></div>
    <div${id('meter')} class="membership-meter" role="progressbar" aria-label="${t.stamps}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${model.progressPercent}" aria-valuetext="${e(model.progressText)}"><span${id('meter-fill')} style="width:${model.progressPercent}%"></span></div>
    <div class="membership-counts"><span${id('stamps')} data-tier-progress>${e(model.progressText)}</span><strong${id('total')} data-qualifying-purchases>${e(model.qualifyingText)}</strong></div>
    </div>
    <div class="membership-qr"><div class="membership-qr-paper"><img class="customer-qr" src="${e(content.qrDataUrl)}" width="256" height="256" alt="${content.preview ? t.designerPreviewOnly : t.scan}"></div><p>${content.preview ? t.designerPreviewOnly : t.scan}</p></div>
  </article>`;
}
