import { qualifyingCount, tierState, compatibleTiers } from '../commerce/tiers.js';
import type { PrismaClient } from '@prisma/client';

import { cardStrip } from '../cards/presentation.js';
import type { AssetStore } from './assetStore.js';
import { entitlement, serviceVersion } from '../billing/service.js';
import { evaluateEntitlement } from '../billing/domain.js';

export async function readCardData(db: Pick<PrismaClient, 'pass'>, token: string) {
  const pass = await db.pass.findUnique({
    where: { token },
    include: {
      customer: {
        include: { restaurant: { include: { tiers: true, currentLoyaltyProgram: true } } },
      },
      _count: { select: { drinkEvents: true } },
    },
  });
  if (!pass) return null;
  const restaurant = pass.customer.restaurant;
  const display = tierState(qualifyingCount(pass), restaurant.tiers);
  const service =
    restaurant.billingPolicy === 'ENFORCED'
      ? await entitlement(db as PrismaClient, restaurant.id)
      : evaluateEntitlement(false, null, [], []);
  return {
    restaurant,
    tiers: compatibleTiers(restaurant.tiers),
    loyalty: undefined as
      ReturnType<typeof import('../commerce/rewards.js').rewardSummary> | undefined,
    customerName: pass.customer.name,
    membershipVerified: Boolean(
      pass.customer.mobileVerifiedAt && pass.customer.mobileVerifiedAt <= new Date(),
    ),
    ...display,
    token: pass.token,
    version: serviceVersion(pass.updateTag.toString(), service),
    service,
    googleObjectId: pass.googleObjectId,
  };
}

export type CardData = NonNullable<Awaited<ReturnType<typeof readCardData>>>;
export async function renderCardData(card: CardData, cacheDir: string, assets?: AssetStore) {
  const { hash } = await cardStrip(
    { ...card.restaurant, stampCount: card.progressIconCount },
    card.rank,
    card.iconsFilled,
    cacheDir,
    assets,
    card.progressPercent,
  );
  return { ...card, stripHash: hash };
}
export async function loadCard(
  db: Pick<PrismaClient, 'pass'>,
  token: string,
  cacheDir: string,
  assets?: AssetStore,
) {
  const card = await readCardData(db, token);
  return card ? renderCardData(card, cacheDir, assets) : null;
}
type LoadedCard = NonNullable<Awaited<ReturnType<typeof loadCard>>>;
export type RenderedCard = Omit<
  LoadedCard,
  | 'qualifyingPurchases'
  | 'nextTier'
  | 'remainingPurchases'
  | 'topTier'
  | 'loyalty'
  | 'progressPurchases'
  | 'progressTarget'
  | 'progressIconCount'
  | 'progressPercent'
  | 'service'
  | 'membershipVerified'
> &
  Partial<
    Pick<
      LoadedCard,
      | 'qualifyingPurchases'
      | 'nextTier'
      | 'remainingPurchases'
      | 'topTier'
      | 'loyalty'
      | 'progressPurchases'
      | 'progressTarget'
      | 'progressIconCount'
      | 'progressPercent'
      | 'service'
      | 'membershipVerified'
    >
  >;
