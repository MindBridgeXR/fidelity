import type { Prisma } from '@prisma/client';
import { acquireTransactionLock } from './mongo.js';

export async function nextPassUpdateTag(tx: Prisma.TransactionClient): Promise<bigint> {
  const clock = await tx.passUpdateClock.findUnique({ where: { id: 1 }, select: { value: true } });
  if (!clock) throw new Error('PASS_UPDATE_CLOCK_MISSING');
  const updated = await tx.passUpdateClock.update({
    where: { id: 1 },
    data: { value: { increment: 1n } },
    select: { value: true },
  });
  return updated.value;
}

export async function lockAppleDevice(tx: Prisma.TransactionClient, deviceLibraryId: string) {
  await acquireTransactionLock(tx, `apple-device:${deviceLibraryId}`);
}
