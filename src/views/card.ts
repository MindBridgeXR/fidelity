import type { Restaurant } from '@prisma/client';
import type { Tier } from '../domain/loyalty.js';
import { messages, type Language } from '../i18n/index.js';
import { escapeHtml as e, page } from './html.js';
import type { CardWalletOptions } from './wallet.js';
import { walletPanel } from './wallet.js';
import { programTitle } from '../cards/presentation.js';
import type { rewardSummary } from '../commerce/rewards.js';
import { membershipPresentation } from '../cards/membership.js';
import { membershipCard } from './membership.js';
import type { Entitlement } from '../billing/domain.js';
import { serviceDisclosure } from './service.js';

export { contrastingText } from '../render/colors.js';

export interface CardView {
  restaurant: Restaurant;
  tiers: Tier[];
  customerName: string;
  rank: Tier;
  points: number;
  iconsFilled: number;
  stripHash: string;
  qrDataUrl: string;
  token: string;
  version: string;
  service?: Entitlement;
  loyalty?: ReturnType<typeof rewardSummary>;
}

export function cardPage(card: CardView, lang: Language, wallet: CardWalletOptions): string {
  const { restaurant } = card;
  const t = messages[lang];
  const model = membershipPresentation(restaurant, card.tiers, card.points, lang);
  const number = new Intl.NumberFormat(lang);
  return page(
    `${t.cardTitle} · ${restaurant.name}`,
    lang,
    `
    ${serviceDisclosure(lang, restaurant.name)}
    <section class="card-heading"><div class="eyebrow">${wallet.preview === 'google' ? t.googlePreview : wallet.preview === 'apple' ? t.applePreview : t.memberCard}</div><h1>${t.cardTitle}</h1></section>
    ${card.service && !card.service.available ? `<div class="service-unavailable" role="status"><p>${t.serviceUnavailable}</p><p>${t.walletServiceNotice}</p></div>` : ''}
    ${membershipCard(model, lang, { merchantName: programTitle(restaurant), customerName: card.customerName, tagline: restaurant.cardTagline, logoUrl: restaurant.logoUrl, artUrl: `/assets/strip/${card.stripHash}.png`, qrDataUrl: card.qrDataUrl, theme: restaurant.cardTheme, version: card.version, token: card.token })}
    <section class="membership-actions"><a id="download-qr" class="qr-download-button" href="/card/${e(card.token)}/qr.png?lang=${lang}" download="loyalty-qr.png">${t.downloadCustomerQr}</a>${walletPanel(card.token, lang, { ...wallet, merchantSlug: restaurant.slug })}${wallet.preview ? `<p class="wallet-mock-note">${t.walletMockNotice}</p>` : ''}</section>
    <details class="membership-tiers"><summary>${t.allRanks}</summary>${card.tiers.map((tier) => `<div class="tier-row ${tier.minPoints === model.rank.minPoints ? 'current' : ''}"><span class="tier-name"><i class="tier-dot" style="background:${e(tier.color)}"></i>${e(tier.name)}</span><span>${number.format(tier.minPoints)} ${t.drinks} · ${number.format(tier.discountPct)}% ${t.off}</span></div>`).join('')}</details>`,
    {
      scripts: ['/assets/card.js'],
      bodyClass: 'customer-card-page',
      head: '<link rel="stylesheet" href="/assets/membership.css?v=2">',
    },
  );
}
