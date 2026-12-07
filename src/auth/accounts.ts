import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { acquireTransactionLock } from '../db/mongo.js';
import { audit } from '../db/administration.js';
import { requireMaster } from '../programs/service.js';
import { AppError } from '../errors.js';
export const accountAccessSchema = z
  .object({
    role: z.enum(['MASTER_ADMIN', 'MERCHANT']),
    merchantId: z.union([z.string().uuid(), z.literal('')]),
    disabled: z.boolean(),
  })
  .strict();
export async function changeAccountAccess(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
) {
  const data = accountAccessSchema.parse(input);
  return db.$transaction(async (tx) => {
    await acquireTransactionLock(tx, 'staff-access');
    await requireMaster(tx, actorId);
    const user = await tx.staffUser.findUnique({ where: { id } });
    if (!user) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (
      data.role === 'MERCHANT' &&
      (!data.merchantId || !(await tx.restaurant.findUnique({ where: { id: data.merchantId } })))
    )
      throw new AppError(400, 'MERCHANT_REQUIRED', 'invalidRequest');
    if (
      user.role === 'MASTER_ADMIN' &&
      !user.disabled &&
      (data.role !== 'MASTER_ADMIN' || data.disabled) &&
      (await tx.staffUser.count({ where: { role: 'MASTER_ADMIN', disabled: false } })) <= 1
    )
      throw new AppError(409, 'LAST_MASTER_ADMIN', 'invalidRequest');
    await tx.staffUser.update({
      where: { id },
      data: {
        role: data.role,
        restaurantId: data.role === 'MERCHANT' ? data.merchantId : null,
        disabled: data.disabled,
      },
    });
    await tx.staffSession.deleteMany({ where: { staffUserId: id } });
    await audit(
      tx,
      actorId,
      data.role === 'MERCHANT' ? data.merchantId : user.restaurantId,
      'STAFF_ACCESS_CHANGED',
      id,
    );
    return { ok: true };
  });
}
