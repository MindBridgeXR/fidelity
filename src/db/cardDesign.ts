import { compatibleTiers } from '../commerce/tiers.js';
import type { Prisma, PrismaClient, Restaurant, Tier } from '@prisma/client';
import type { CardSettings } from '../cards/settings.js';
import { cardThemeSchema, stampIconSchema } from '../cards/themes.js';
import { AppError } from '../errors.js';
import { nextPassUpdateTag } from './passUpdates.js';
import { lockRestaurantProgram } from './programLocks.js';
import { requestRestaurantWalletDelivery } from './walletDelivery.js';
import { audit } from './administration.js';

type RestaurantWithTiers = Restaurant & { tiers: Tier[] };
type DesignDb = Pick<PrismaClient, 'restaurant' | 'pass' | 'restaurantAsset'>;

export function settingsFromRestaurant(restaurant: RestaurantWithTiers): CardSettings {
  return {
    revision: restaurant.cardRevision,
    programName: restaurant.programName ?? restaurant.name,
    cardTagline: restaurant.cardTagline ?? '',
    cardBackgroundColor: restaurant.cardBackgroundColor ?? '#F5F2EA',
    cardAccentColor: restaurant.cardAccentColor ?? restaurant.brandColor,
    hero: { action: 'keep' },
    cardTheme: cardThemeSchema.parse(restaurant.cardTheme),
    stampIcon: restaurant.iconSvg ? 'custom' : stampIconSchema.parse(restaurant.stampIcon),
    stampCount: restaurant.stampCount,
    tiers: compatibleTiers(restaurant.tiers)
      .sort((a, b) => a.minPoints - b.minPoints)
      .map(({ name, minPoints, discountPct, color }) => ({
        name,
        minPoints,
        discountPct,
        color: color.toUpperCase(),
      })),
    logo: { action: 'keep' },
  };
}

export async function restaurantDesign(db: DesignDb, restaurantId: string) {
  const restaurant = await db.restaurant.findUnique({
    where: { id: restaurantId },
    include: { tiers: true },
  });
  if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'notFound');
  const cardCount = await db.pass.count({ where: { customer: { restaurantId } } });
  return {
    restaurant,
    settings: settingsFromRestaurant(restaurant),
    logoUrl: restaurant.logoUrl,
    heroUrl: restaurant.heroUrl ?? null,
    cardCount,
  };
}

export async function resolveDesignLogo(
  db: Pick<DesignDb, 'restaurantAsset'>,
  restaurant: Restaurant,
  change: CardSettings['logo'],
) {
  if (change.action === 'keep') return restaurant.logoUrl;
  if (change.action === 'remove') return null;
  const asset = await db.restaurantAsset.findFirst({
    where: { id: change.assetId, restaurantId: restaurant.id },
  });
  if (!asset) throw new AppError(400, 'INVALID_LOGO', 'designerLogoUnavailable');
  return `/assets/logos/${asset.storageKey}.png`;
}

/** Caller holds the exclusive restaurant program lock, before locking passes/clock. */
export async function invalidateRestaurantCards(
  tx: Prisma.TransactionClient,
  restaurantId: string,
): Promise<number> {
  const cards = await tx.pass.findMany({
    where: { customer: { restaurantId } },
    select: { id: true, lastUpdated: true },
    orderBy: { id: 'asc' },
  });
  if (!cards.length) return 0;
  const tag = await nextPassUpdateTag(tx);
  const now = Date.now();
  for (const card of cards) {
    await tx.pass.update({
      where: { id: card.id },
      data: {
        updateTag: tag,
        lastUpdated: new Date(
          Math.max(now, (Math.floor(card.lastUpdated.getTime() / 1000) + 1) * 1000),
        ),
      },
    });
    await requestRestaurantWalletDelivery(tx, restaurantId, [card.id]);
  }
  return cards.length;
}

export async function publishCardDesign(
  db: PrismaClient,
  restaurantId: string,
  draft: CardSettings,
  actorId?: string,
) {
  return db.$transaction(
    async (tx) => {
      await lockRestaurantProgram(tx, restaurantId, 'write');
      const current = await restaurantDesign(tx, restaurantId);
      if (actorId) {
        const actor = await tx.staffUser.findFirst({
          where: {
            id: actorId,
            disabled: false,
            OR: [{ role: 'MASTER_ADMIN' }, { role: 'MERCHANT', restaurantId }],
          },
        });
        if (
          !actor ||
          (actor.role !== 'MASTER_ADMIN' &&
            JSON.stringify(draft.tiers) !== JSON.stringify(current.settings.tiers))
        )
          throw new AppError(403, 'MANAGED_SERVICE_ONLY', 'managedServiceOnly');
      }
      if (
        (actorId || current.restaurant.activeTierProgramId) &&
        JSON.stringify(draft.tiers) !== JSON.stringify(current.settings.tiers)
      )
        throw new AppError(409, 'USE_REUSABLE_PROGRAM', 'programChanged');
      draft = {
        ...draft,
        cardBackgroundColor: draft.cardBackgroundColor ?? current.settings.cardBackgroundColor,
        cardAccentColor: draft.cardAccentColor ?? current.settings.cardAccentColor,
      };
      if (draft.stampIcon === 'custom' && !current.restaurant.iconSvg)
        throw new AppError(400, 'INVALID_CARD_SETTINGS', 'designerInvalidSettings');
      const logoUrl = await resolveDesignLogo(tx, current.restaurant, draft.logo);
      const heroUrl = await resolveDesignLogo(
        tx,
        { ...current.restaurant, logoUrl: current.heroUrl },
        draft.hero ?? { action: 'keep' },
      );
      const compare = ({
        revision: _revision,
        logo: _logo,
        hero: _hero,
        ...settings
      }: CardSettings) => {
        void _revision;
        void _logo;
        void _hero;
        return JSON.stringify(settings);
      };
      const persistedTiers = [...current.restaurant.tiers]
        .sort((a, b) => a.minPoints - b.minPoints)
        .map(({ name, minPoints, discountPct, color }) => ({
          name,
          minPoints,
          discountPct,
          color,
        }));
      if (
        compare(current.settings) === compare(draft) &&
        current.logoUrl === logoUrl &&
        current.heroUrl === heroUrl &&
        JSON.stringify(persistedTiers) === JSON.stringify(current.settings.tiers)
      ) {
        return {
          settings: current.settings,
          logoUrl,
          heroUrl,
          cardCount: current.cardCount,
          affectedCards: 0,
          changed: false,
        };
      }
      if (current.settings.revision !== draft.revision)
        throw new AppError(409, 'DESIGN_CONFLICT', 'designerConflict');
      await tx.restaurant.update({
        where: { id: restaurantId },
        data: {
          programName: draft.programName,
          cardTagline: draft.cardTagline || null,
          cardBackgroundColor: draft.cardBackgroundColor,
          cardAccentColor: draft.cardAccentColor,
          heroUrl,
          cardTheme: draft.cardTheme,
          stampCount: draft.stampCount,
          stampIcon: draft.stampIcon,
          iconSvg: draft.stampIcon === 'custom' ? current.restaurant.iconSvg : null,
          logoUrl,
          cardRevision: { increment: 1 },
        },
      });
      if (!current.restaurant.activeTierProgramId) {
        await tx.tier.deleteMany({ where: { restaurantId } });
        await tx.tier.createMany({ data: draft.tiers.map((tier) => ({ ...tier, restaurantId })) });
      }
      const affectedCards = await invalidateRestaurantCards(tx, restaurantId);
      if (actorId) await audit(tx, actorId, restaurantId, 'CARD_DESIGN_PUBLISHED', restaurantId);
      return {
        settings: {
          ...draft,
          revision: draft.revision + 1,
          logo: { action: 'keep' as const },
          hero: { action: 'keep' as const },
        },
        logoUrl,
        heroUrl,
        cardCount: affectedCards,
        affectedCards,
        changed: true,
      };
    },
    { maxWait: 15000, timeout: 30000 },
  );
}
