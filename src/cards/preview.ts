import type { PrismaClient, Restaurant } from '@prisma/client';
import type { CardSettings } from './settings.js';
import { tierState } from '../commerce/tiers.js';
import { resolveDesignLogo } from '../db/cardDesign.js';
import { cardStrip } from './presentation.js';
import { AppError } from '../errors.js';
import type { AssetStore } from '../render/assetStore.js';
import { membershipPresentation } from './membership.js';
import type { Language } from '../i18n/index.js';

export async function designerPreview(
  db: Pick<PrismaClient, 'restaurantAsset'>,
  restaurant: Restaurant,
  draft: CardSettings,
  points: number,
  cacheDir: string,
  assets?: AssetStore,
  lang: Language = 'en',
) {
  if (draft.stampIcon === 'custom' && !restaurant.iconSvg)
    throw new AppError(400, 'INVALID_CARD_SETTINGS', 'designerInvalidSettings');
  const state = tierState(points, draft.tiers);
  const rank = state.rank;
  const filled = state.iconsFilled;
  const logoUrl = await resolveDesignLogo(db, restaurant, draft.logo);
  const heroUrl = await resolveDesignLogo(
    db,
    { ...restaurant, logoUrl: restaurant.heroUrl ?? null },
    draft.hero ?? { action: 'keep' },
  );
  const appearance = { ...restaurant, ...draft, heroUrl };
  const presentation = membershipPresentation(appearance, draft.tiers, points, lang);
  const { hash } = await cardStrip(
    {
      ...restaurant,
      ...draft,
      heroUrl,
      stampCount: state.progressIconCount,
      iconSvg: draft.stampIcon === 'custom' ? restaurant.iconSvg : null,
    },
    rank,
    filled,
    cacheDir,
    assets,
    state.progressPercent,
  );
  return {
    programName: draft.programName,
    cardTagline: draft.cardTagline,
    theme: draft.cardTheme,
    logoUrl,
    heroUrl,
    ...presentation,
    tier: presentation.rank,
    points,
    rank: rank.name,
    discountPct: rank.discountPct,
    color: presentation.background,
    foreground: presentation.foreground,
    iconsFilled: filled,
    progressPurchases: state.progressPurchases,
    progressTarget: state.progressTarget,
    topTier: state.topTier,
    stampCount: state.progressIconCount,
    stripUrl: `/assets/strip/${hash}.png`,
  };
}
