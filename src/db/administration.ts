import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { hash } from 'bcryptjs';
import type { z } from 'zod';
import { invitationSchema, merchantSchema, passwordSchema } from '../commerce/schemas.js';
import { AppError } from '../errors.js';
import { lockRestaurantProgram } from './programLocks.js';
import { ensureMerchantProgram, lockPrograms, requireMaster } from '../programs/service.js';
import { acquireTransactionLock, MongoDuplicateKeyError } from './mongo.js';

export const invitationDigest = (token: string) => createHash('sha256').update(token).digest('hex');
export function audit(
  tx: Prisma.TransactionClient,
  actorId: string,
  restaurantId: string | null,
  action: string,
  subjectId: string,
) {
  return tx.auditEvent.create({ data: { actorId, restaurantId, action, subjectId } });
}
export function conflict(error: unknown): never {
  if (error instanceof MongoDuplicateKeyError)
    throw new AppError(409, 'ALREADY_EXISTS', 'invalidRequest');
  throw error;
}

export async function createMerchant(
  db: PrismaClient,
  actorId: string,
  input: z.infer<typeof merchantSchema>,
) {
  try {
    return await db.$transaction(async (tx) => {
      await requireMaster(tx, actorId);
      await lockPrograms(tx);
      const merchant = await tx.restaurant.create({
        data: {
          ...merchantSchema.parse(input),
          status: 'DRAFT',
          tiers: { create: { name: 'Bronze', minPoints: 0, discountPct: 15, color: '#284638' } },
        },
      });
      await ensureMerchantProgram(tx, merchant.id, actorId);
      await audit(tx, actorId, merchant.id, 'MERCHANT_CREATED', merchant.id);
      return merchant;
    });
  } catch (error) {
    return conflict(error);
  }
}

export async function inviteStaff(
  db: PrismaClient,
  actorId: string,
  restaurantId: string,
  input: z.infer<typeof invitationSchema>,
) {
  const data = invitationSchema.parse(input);
  if (
    !(await db.staffUser.findFirst({
      where: { id: actorId, role: 'MASTER_ADMIN', disabled: false },
    }))
  )
    throw new AppError(403, 'FORBIDDEN', 'forbidden');
  const token = randomBytes(32).toString('base64url');
  await db.$transaction(async (tx) => {
    await lockRestaurantProgram(tx, restaurantId, 'write');
    if (await tx.staffUser.findUnique({ where: { email: data.email } }))
      throw new AppError(409, 'ALREADY_EXISTS', 'invalidRequest');
    await tx.staffInvitation.updateMany({
      where: { restaurantId, email: data.email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const invitation = await tx.staffInvitation.create({
      data: {
        ...data,
        restaurantId,
        tokenHash: invitationDigest(token),
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
    });
    await audit(tx, actorId, restaurantId, 'STAFF_INVITED', invitation.id);
  });
  return token;
}

export async function acceptInvitation(db: PrismaClient, token: string, password: string) {
  const passwordHash = await hash(passwordSchema.parse(password), 12);
  try {
    return await db.$transaction(async (tx) => {
      const tokenHash = invitationDigest(token);
      await acquireTransactionLock(tx, `staff-invitation:${tokenHash}`);
      const invitation = await tx.staffInvitation.findUnique({ where: { tokenHash } });
      if (
        !invitation ||
        invitation.acceptedAt ||
        invitation.revokedAt ||
        invitation.expiresAt <= new Date()
      )
        throw new AppError(410, 'INVITATION_UNAVAILABLE', 'invalidRequest');
      if (
        invitation.role !== 'MERCHANT' ||
        !(await tx.restaurant.findUnique({ where: { id: invitation.restaurantId } }))
      )
        throw new AppError(403, 'FORBIDDEN', 'forbidden');
      const staff = await tx.staffUser.create({
        data: {
          restaurantId: invitation.restaurantId,
          email: invitation.email,
          name: invitation.name,
          role: invitation.role,
          passwordHash,
        },
      });
      await tx.staffInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      });
      await audit(tx, staff.id, staff.restaurantId, 'INVITATION_ACCEPTED', invitation.id);
      return staff;
    });
  } catch (error) {
    return conflict(error);
  }
}

export async function updateStaff(
  db: PrismaClient,
  actorId: string,
  restaurantId: string,
  id: string,
  role: 'MERCHANT',
  disabled: boolean,
) {
  return db.$transaction(async (tx) => {
    if (
      !(await tx.staffUser.findFirst({
        where: { id: actorId, role: 'MASTER_ADMIN', disabled: false },
      }))
    )
      throw new AppError(403, 'FORBIDDEN', 'forbidden');
    await lockRestaurantProgram(tx, restaurantId, 'write');
    const staff = await tx.staffUser.findFirst({
      where: { id, restaurantId, role: { not: 'MASTER_ADMIN' } },
    });
    if (!staff) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (staff.role === 'MERCHANT' && !staff.disabled && (disabled || role !== staff.role)) {
      const admins = await tx.staffUser.count({
        where: { restaurantId, role: 'MERCHANT', disabled: false },
      });
      if (admins <= 1) throw new AppError(409, 'LAST_ADMIN', 'invalidRequest');
    }
    await tx.staffUser.update({ where: { id }, data: { role, disabled } });
    await tx.staffSession.deleteMany({ where: { staffUserId: id } });
    await audit(tx, actorId, restaurantId, 'STAFF_ACCESS_CHANGED', id);
  });
}

export async function activateMerchant(db: PrismaClient, actorId: string, restaurantId: string) {
  return db.$transaction(async (tx) => {
    await lockRestaurantProgram(tx, restaurantId, 'write');
    const merchant = await tx.restaurant.findUnique({ where: { id: restaurantId } });
    if (!merchant) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (
      !merchant.purchaseMode ||
      !merchant.currency ||
      !(await tx.menuItem.count({ where: { restaurantId, active: true } })) ||
      !(await tx.staffUser.count({
        where: { restaurantId, role: 'MERCHANT', disabled: false },
      }))
    )
      throw new AppError(409, 'ONBOARDING_INCOMPLETE', 'invalidRequest');
    await tx.restaurant.update({ where: { id: restaurantId }, data: { status: 'ACTIVE' } });
    await audit(tx, actorId, restaurantId, 'MERCHANT_ACTIVATED', restaurantId);
  });
}
