import type { Restaurant } from '@prisma/client';
import type { Tier } from '../domain/loyalty.js';
import type { Language } from '../i18n/index.js';
import { tierState, tierText } from '../commerce/tiers.js';
import { contrastingText, visibleAccent } from '../render/colors.js';

export function membershipPresentation(
  restaurant: Pick<Restaurant, 'brandColor'> &
    Partial<Pick<Restaurant, 'cardBackgroundColor' | 'cardAccentColor'>>,
  tiers: readonly Tier[],
  points: number,
  lang: Language,
) {
  const state = tierState(points, tiers);
  const n = (value: number) => new Intl.NumberFormat(lang).format(value);
  const ar = lang === 'ar';
  const onlyTier = tiers.length === 1;
  const background = restaurant.cardBackgroundColor ?? '#F5F2EA';
  const accent = visibleAccent(background, restaurant.cardAccentColor ?? restaurant.brandColor);
  const discountText = ar
    ? `خصم ${n(state.rank.discountPct)}٪ على جميع المشروبات`
    : `${n(state.rank.discountPct)}% off all drinks`;
  const progressText = onlyTier
    ? discountText
    : state.topTier
      ? tierText[lang].top
      : ar
        ? `${n(state.progressPurchases)} من ${n(state.progressTarget)} عملية شراء للوصول إلى ${state.nextTier!.name}`
        : `${n(state.progressPurchases)} of ${n(state.progressTarget)} purchases to ${state.nextTier!.name}`;
  const remainingText = state.nextTier
    ? state.remainingPurchases === 1
      ? `${n(1)} ${ar ? 'عملية شراء للوصول إلى' : 'purchase to'} ${state.nextTier.name}`
      : `${n(state.remainingPurchases)} ${tierText[lang].remaining}: ${state.nextTier.name}`
    : onlyTier
      ? ar
        ? 'مزايا عضويتك منذ اليوم الأول'
        : 'Your membership benefit, from day one'
      : tierText[lang].top;
  return {
    ...state,
    onlyTier,
    background,
    foreground: contrastingText(background),
    accent,
    tierForeground: contrastingText(state.rank.color),
    discountText,
    progressText,
    remainingText,
    qualifyingText: `${tierText[lang].purchases}: ${n(points)}`,
  };
}
