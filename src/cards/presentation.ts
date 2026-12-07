import type { Restaurant } from '@prisma/client';
import type { Tier } from '../domain/loyalty.js';
import { visibleAccent } from '../render/colors.js';
import { membershipBanner } from '../render/membershipBanner.js';
import { cardThemeSchema } from './themes.js';
import type { AssetStore } from '../render/assetStore.js';

export function programTitle(restaurant: Pick<Restaurant, 'name' | 'programName'>): string {
  return restaurant.programName || restaurant.name;
}

export async function cardStrip(
  restaurant: Pick<Restaurant, 'stampCount' | 'stampIcon' | 'iconSvg' | 'cardTheme'> &
    Partial<Pick<Restaurant, 'cardBackgroundColor' | 'cardAccentColor' | 'heroUrl' | 'brandColor'>>,
  rank: Tier,
  filled: number,
  cacheDir: string,
  assets?: AssetStore,
  progressPercent?: number,
) {
  const background = restaurant.cardBackgroundColor ?? '#F5F2EA';
  const accent = visibleAccent(
    background,
    restaurant.cardAccentColor ?? restaurant.brandColor ?? rank.color,
  );
  return membershipBanner(
    {
      background,
      accent,
      theme: cardThemeSchema.parse(restaurant.cardTheme),
      percent: progressPercent ?? (filled / restaurant.stampCount) * 100,
      heroUrl: restaurant.heroUrl,
    },
    cacheDir,
    assets,
  );
}
