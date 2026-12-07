import type { PrismaClient } from '@prisma/client';
import { mongoContext } from '../db/mongo.js';
import { publishedTiersSchema } from '../commerce/tiers.js';
import { ensureMerchantProgram, lockPrograms, programStore } from './service.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { audit } from '../db/administration.js';

const roles: Record<string, 'MASTER_ADMIN' | 'MERCHANT'> = {
  SUPER_ADMIN: 'MASTER_ADMIN',
  RESTAURANT_ADMIN: 'MERCHANT',
  OPERATOR: 'MERCHANT',
  MASTER_ADMIN: 'MASTER_ADMIN',
  MERCHANT: 'MERCHANT',
};
export async function transitionReport(db: PrismaClient) {
  const { database } = mongoContext(db);
  const merchants = await db.restaurant.findMany({
      include: { tiers: true },
      orderBy: { id: 'asc' },
    }),
    ids = new Set(merchants.map((m) => m.id));
  const accounts = await database
    .collection('StaffUser')
    .find({}, { projection: { id: 1, role: 1, restaurantId: 1 } })
    .sort({ id: 1 })
    .toArray();
  const invitations = await database
    .collection('StaffInvitation')
    .find(
      { acceptedAt: null, revokedAt: null },
      { projection: { id: 1, role: 1, restaurantId: 1 } },
    )
    .sort({ id: 1 })
    .toArray();
  const staff = accounts.map((a) => {
    const nextRole = roles[String(a.role)];
    const issue = !nextRole
      ? 'UNKNOWN_ROLE'
      : nextRole === 'MERCHANT' && (!a.restaurantId || !ids.has(a.restaurantId))
        ? 'INVALID_MERCHANT_ASSIGNMENT'
        : null;
    return {
      id: String(a.id),
      role: String(a.role),
      nextRole: nextRole ?? null,
      merchantId: a.restaurantId ?? null,
      issue,
      change: !issue && a.role !== nextRole,
    };
  });
  const pendingInvitations = invitations.map((a) => ({
    id: String(a.id),
    role: String(a.role),
    merchantId: a.restaurantId,
    issue: !ids.has(a.restaurantId)
      ? 'INVALID_MERCHANT_ASSIGNMENT'
      : !['MERCHANT', 'RESTAURANT_ADMIN', 'OPERATOR'].includes(a.role)
        ? 'INVALID_INVITATION_ROLE'
        : null,
    change: a.role !== 'MERCHANT',
  }));
  const programs = [];
  for (const m of merchants) {
    let issue: string | null = null;
    const rules = m.tiers
      .sort((a, b) => a.minPoints - b.minPoints)
      .map(({ name, minPoints, discountPct, color }) => ({ name, minPoints, discountPct, color }));
    if (!publishedTiersSchema.safeParse(rules).success) issue = 'RULE_REVIEW_REQUIRED';
    if (m.activeTierProgramId) {
      const s = programStore(db);
      if (
        !(await s.revisions.findOne(
          { _id: `${m.activeTierProgramId}:${m.activeTierProgramRevision}` },
          s.options,
        ))
      )
        issue = 'INVALID_PROGRAM_REFERENCE';
    }
    programs.push({
      merchantId: m.id,
      name: m.name,
      programId: m.activeTierProgramId ?? null,
      issue,
      change: !issue && !m.activeTierProgramId,
    });
  }
  return {
    staff,
    invitations: pendingInvitations,
    programs,
    issues:
      staff.filter((a) => a.issue).length +
      pendingInvitations.filter((a) => a.issue).length +
      programs.filter((p) => p.issue).length,
  };
}
export async function applyTransition(db: PrismaClient, actorId: string) {
  const { database } = mongoContext(db),
    actor = await database.collection('StaffUser').findOne({ id: actorId });
  if (!actor || actor.disabled || !['SUPER_ADMIN', 'MASTER_ADMIN'].includes(actor.role))
    throw new Error('MASTER_ADMIN_ACTOR_REQUIRED');
  const report = await transitionReport(db);
  // Invalid rows never gain access. Operators must resolve the report before any partial rollout.
  if (report.issues) throw new Error('RESOLVE_MIGRATION_REPORT_ISSUES');
  let changedStaff = 0,
    changedInvitations = 0,
    createdPrograms = 0;
  for (const account of report.staff.filter((a) => a.change)) {
    changedStaff += await db.$transaction(async (tx) => {
      const { database, session } = mongoContext(tx);
      const updated = await database
        .collection('StaffUser')
        .updateOne(
          { id: account.id, role: account.role },
          { $set: { role: account.nextRole } },
          { session },
        );
      if (updated.modifiedCount) {
        await tx.staffSession.deleteMany({ where: { staffUserId: account.id } });
        await audit(tx, actorId, account.merchantId, 'STAFF_ROLE_MIGRATED', account.id);
        return 1;
      }
      return 0;
    });
  }
  for (const invitation of report.invitations.filter((i) => i.change))
    changedInvitations += await db.$transaction(async (tx) => {
      const { database, session } = mongoContext(tx);
      const result = await database
        .collection('StaffInvitation')
        .updateOne(
          { id: invitation.id, role: invitation.role },
          { $set: { role: 'MERCHANT' } },
          { session },
        );
      if (result.modifiedCount) {
        await audit(tx, actorId, invitation.merchantId, 'INVITATION_ROLE_MIGRATED', invitation.id);
        return 1;
      }
      return 0;
    });
  for (const merchant of report.programs.filter((p) => p.change))
    createdPrograms += await db.$transaction(async (tx) => {
      await lockPrograms(tx);
      await lockRestaurantProgram(tx, merchant.merchantId, 'write');
      const current = await tx.restaurant.findUniqueOrThrow({ where: { id: merchant.merchantId } });
      if (!current.activeTierProgramId) {
        await ensureMerchantProgram(tx, merchant.merchantId, actorId);
        return 1;
      }
      return 0;
    });
  return { changedStaff, changedInvitations, createdPrograms };
}
