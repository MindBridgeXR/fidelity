import type { PrismaClient } from '@prisma/client';
import { Prisma } from './compat.js';
import type { z } from 'zod';
import { menuSchema, minorUnits } from '../commerce/schemas.js';
import { AppError } from '../errors.js';
import { audit } from './administration.js';
import { lockRestaurantProgram } from './programLocks.js';

export function readMenu(db: PrismaClient, restaurantId: string) {
  return db.$transaction(
    async (tx) => {
      const restaurant = await tx.restaurant.findUniqueOrThrow({ where: { id: restaurantId } });
      const items = await tx.menuItem.findMany({
        where: { restaurantId, active: true },
        orderBy: [{ category: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      });
      return {
        revision: restaurant.menuRevision,
        currency: restaurant.currency,
        enabled: restaurant.purchaseMode,
        items,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function publishMenu(
  db: PrismaClient,
  actorId: string,
  restaurantId: string,
  input: z.infer<typeof menuSchema>,
) {
  const data = menuSchema.parse(input);
  let items: (Omit<(typeof data.items)[number], 'price'> & { priceMinor: number })[];
  try {
    items = data.items.map(({ price, ...item }) => ({
      ...item,
      priceMinor: minorUnits(price, data.currency),
    }));
  } catch {
    throw new AppError(400, 'INVALID_PRICE', 'invalidRequest');
  }
  return db.$transaction(async (tx) => {
    await lockRestaurantProgram(tx, restaurantId, 'write');
    const merchant = await tx.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      include: { currentLoyaltyProgram: true },
    });
    if (merchant.menuRevision !== data.revision)
      throw new AppError(409, 'MENU_CHANGED', 'programChanged');
    if (merchant.purchaseMode && merchant.currency !== data.currency)
      throw new AppError(409, 'CURRENCY_LOCKED', 'invalidRequest');
    const ids = items.flatMap((i) => (i.id ? [i.id] : []));
    const owned = await tx.menuItem.count({ where: { id: { in: ids }, restaurantId } });
    if (owned !== ids.length) throw new AppError(404, 'NOT_FOUND', 'notFound');
    await tx.menuItem.updateMany({
      where: { restaurantId, active: true },
      data: { active: false },
    });
    for (const { id, ...item } of items) {
      if (id) await tx.menuItem.update({ where: { id }, data: { ...item, active: true } });
      else await tx.menuItem.create({ data: { ...item, restaurantId } });
    }
    await tx.restaurant.update({
      where: { id: restaurantId },
      data: { currency: data.currency, purchaseMode: true, menuRevision: { increment: 1 } },
    });
    await audit(tx, actorId, restaurantId, 'MENU_PUBLISHED', String(data.revision + 1));
    return { revision: data.revision + 1 };
  });
}
