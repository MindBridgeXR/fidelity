import type { Prisma } from '@prisma/client';
import { acquireTransactionLock } from './mongo.js';

export async function lockRestaurantProgram(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  mode: 'read' | 'write',
) {
  void mode;
  await acquireTransactionLock(tx, `restaurant-program:${restaurantId}`);
}
