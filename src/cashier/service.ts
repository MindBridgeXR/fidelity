import { randomBytes, randomUUID, createHash } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { z } from 'zod';
import { acquireTransactionLock } from '../db/mongo.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { nextPassUpdateTag } from '../db/passUpdates.js';
import { requestWalletDelivery } from '../db/walletDelivery.js';
import { audit } from '../db/administration.js';
import { requireService } from '../billing/service.js';
import { requirePublishedMerchantProgram } from '../programs/service.js';
import { qualifyingCount, requireTierBackfill, tierState } from '../commerce/tiers.js';
import { qualificationCooldown } from '../db/qualification.js';
import { AppError } from '../errors.js';
import {
  cashierStore,
  type ScanSession,
  type ConfirmationResult,
  type LoyaltyConfirmation,
  type ConfirmationVoid,
} from './store.js';
type Tx = Prisma.TransactionClient;
type Actor = { id: string; restaurantId: string };
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (status: number, code: string) => new AppError(status, code, 'invalidRequest');
export const scanInput = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }).strict();
export const confirmInput = z
  .object({
    scanSession: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    idempotencyKey: z.string().uuid(),
  })
  .strict();
export const voidInput = z
  .object({ idempotencyKey: z.string().uuid(), reason: z.string().trim().min(3).max(300) })
  .strict();
export const scanLifetimeMs = 120000;
async function authorize(tx: Tx, actor: Actor) {
  const staff = await tx.staffUser.findFirst({
    where: {
      id: actor.id,
      disabled: false,
      OR: [{ role: 'MERCHANT', restaurantId: actor.restaurantId }, { role: 'MASTER_ADMIN' }],
    },
  });
  if (!staff) throw fail(403, 'FORBIDDEN');
  return staff;
}
async function state(tx: Tx, actor: Actor, passId: string, now: Date) {
  const pass = await tx.pass.findFirst({
    where: { id: passId, customer: { restaurantId: actor.restaurantId } },
    include: {
      customer: { include: { restaurant: { include: { tiers: true } } } },
      drinkEvents: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  if (!pass) throw fail(404, 'CARD_NOT_FOUND');
  const merchant = pass.customer.restaurant;
  if (merchant.status !== 'ACTIVE') throw fail(409, 'MERCHANT_INACTIVE');
  await requireService(tx, actor.restaurantId, now);
  requireTierBackfill(pass);
  const revision = await requirePublishedMerchantProgram(tx, merchant);
  const display = tierState(qualifyingCount(pass), revision.tiers),
    verified =
      pass.customer.mobileVerifiedAt instanceof Date && pass.customer.mobileVerifiedAt <= now;
  return {
    pass,
    merchant,
    revision,
    display,
    verified,
    confirmationAllowed: verified,
    cooldown: qualificationCooldown(
      pass.drinkEvents[0]?.createdAt ?? null,
      pass.lastLoyaltyConfirmationAt,
      now,
      merchant.cooldownSeconds,
    ),
  };
}
type State = Awaited<ReturnType<typeof state>>;
async function issue(tx: Tx, actor: Actor, current: State, now: Date) {
  const view = {
    customerName: current.pass.customer.name,
    verified: current.verified,
    confirmationAllowed: current.confirmationAllowed,
    tier: current.display.rank.name,
    discountPct: current.display.rank.discountPct,
    qualifyingPurchases: current.display.qualifyingPurchases,
    nextTier: current.display.nextTier?.name ?? null,
    remainingPurchases: current.display.remainingPurchases,
    topTier: current.display.topTier,
    cooldownRemainingSeconds: current.cooldown,
    scanSession: null as string | null,
    expiresAt: null as string | null,
  };
  if (!current.confirmationAllowed) return view;
  const token = randomBytes(32).toString('base64url'),
    s = cashierStore(tx),
    expiresAt = new Date(now.getTime() + scanLifetimeMs);
  const scan: ScanSession = {
    _id: sha(token),
    merchantId: actor.restaurantId,
    staffUserId: actor.id,
    customerId: current.pass.customerId,
    passId: current.pass.id,
    programId: current.revision.programId,
    programRevision: current.revision.revision,
    passVersion: current.pass.updateTag.toString(),
    discountPct: current.display.rank.discountPct,
    tier: current.display.rank.name,
    verifiedAt: current.pass.customer.mobileVerifiedAt?.toISOString() ?? null,
    verificationMode: 'MOBILE',
    createdAt: now,
    expiresAt,
    deleteAfter: new Date(now.getTime() + 86400000),
    state: 'OPEN',
  };
  await s.scans.insertOne(scan, s.options);
  return { ...view, scanSession: token, expiresAt: expiresAt.toISOString() };
}
export async function scanMembership(db: PrismaClient, actor: Actor, input: unknown, at?: Date) {
  const data = scanInput.parse(input);
  return db.$transaction(async (tx) => {
    await authorize(tx, actor);
    await lockRestaurantProgram(tx, actor.restaurantId, 'read');
    const pass = await tx.pass.findFirst({
      where: { token: data.token, customer: { restaurantId: actor.restaurantId } },
      select: { id: true },
    });
    if (!pass) throw fail(404, 'CARD_NOT_FOUND');
    await acquireTransactionLock(tx, `pass:${pass.id}`);
    const now = at ?? new Date();
    return issue(tx, actor, await state(tx, actor, pass.id, now), now);
  });
}
async function assertUnusedKey(tx: Tx, key: string) {
  const s = cashierStore(tx);
  if (
    (await tx.purchase.findUnique({ where: { idempotencyKey: key } })) ||
    (await tx.purchaseRefund.findUnique({ where: { idempotencyKey: key } })) ||
    (await tx.drinkEvent.findUnique({ where: { idempotencyKey: key } })) ||
    (await s.voids.findOne({ idempotencyKey: key }, s.options)) ||
    (await s.confirmations.findOne({ idempotencyKey: key }, s.options))
  )
    throw fail(409, 'IDEMPOTENCY_CONFLICT');
}
export async function confirmLoyaltyVisit(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
  at?: Date,
) {
  const data = confirmInput.parse(input),
    scanHash = sha(data.scanSession),
    inputHash = sha(JSON.stringify(data));
  return db.$transaction(
    async (tx) => {
      const staff = await authorize(tx, actor);
      await acquireTransactionLock(tx, `idempotency:${data.idempotencyKey}`);
      await lockRestaurantProgram(tx, actor.restaurantId, 'read');
      const s = cashierStore(tx);
      const replay = await s.confirmations.findOne(
        { idempotencyKey: data.idempotencyKey },
        s.options,
      );
      if (replay) {
        if (
          replay.merchantId !== actor.restaurantId ||
          replay.staffUserId !== actor.id ||
          replay.inputHash !== inputHash
        )
          throw fail(409, 'IDEMPOTENCY_CONFLICT');
        return { kind: 'confirmed' as const, result: replay.result };
      }
      const used = await s.confirmations.findOne({ scanHash }, s.options);
      if (used)
        throw fail(
          used.merchantId === actor.restaurantId && used.staffUserId === actor.id ? 409 : 404,
          used.merchantId === actor.restaurantId && used.staffUserId === actor.id
            ? 'SCAN_CONSUMED'
            : 'SCAN_NOT_FOUND',
        );
      const scan = await s.scans.findOne(
        { _id: scanHash, merchantId: actor.restaurantId, staffUserId: actor.id },
        s.options,
      );
      if (!scan) throw fail(404, 'SCAN_NOT_FOUND');
      await acquireTransactionLock(tx, `pass:${scan.passId}`);
      await assertUnusedKey(tx, data.idempotencyKey);
      const now = at ?? new Date();
      const current = await state(tx, actor, scan.passId, now);
      if (!current.confirmationAllowed) throw fail(403, 'MOBILE_VERIFICATION_REQUIRED');
      const stale =
        scan.state !== 'OPEN' ||
        scan.expiresAt <= now ||
        scan.programId !== current.revision.programId ||
        scan.programRevision !== current.revision.revision ||
        scan.passVersion !== current.pass.updateTag.toString() ||
        scan.discountPct !== current.display.rank.discountPct ||
        scan.tier !== current.display.rank.name ||
        scan.verifiedAt !== (current.pass.customer.mobileVerifiedAt?.toISOString() ?? null) ||
        (scan.verificationMode ?? 'MOBILE') !== 'MOBILE';
      if (stale) {
        await s.scans.updateOne({ _id: scanHash }, { $set: { state: 'SUPERSEDED' } }, s.options);
        return {
          kind: 'refresh' as const,
          error: scan.expiresAt <= now ? 'SCAN_EXPIRED' : 'SCAN_STALE',
          refreshed: await issue(tx, actor, current, now),
        };
      }
      if (current.cooldown)
        throw new AppError(409, 'COOLDOWN', 'cooldownActive', {
          cooldownRemainingSeconds: current.cooldown,
        });
      const id = randomUUID(),
        after = tierState(qualifyingCount(current.pass) + 1, current.revision.tiers);
      const result: ConfirmationResult = {
        confirmationId: id,
        customerName: current.pass.customer.name,
        appliedDiscountPct: scan.discountPct,
        previousTier: scan.tier,
        currentTier: after.rank.name,
        currentDiscountPct: after.rank.discountPct,
        qualifyingPurchases: after.qualifyingPurchases,
        remainingPurchases: after.remainingPurchases,
        nextTier: after.nextTier?.name ?? null,
        topTier: after.topTier,
        unlockedTier: after.rank.minPoints > current.display.rank.minPoints,
        confirmedAt: now.toISOString(),
      };
      const record: LoyaltyConfirmation = {
        verificationMode: 'MOBILE',
        _id: id,
        id,
        merchantId: actor.restaurantId,
        customerId: scan.customerId,
        passId: scan.passId,
        staffUserId: actor.id,
        staffName: staff.name,
        customerName: current.pass.customer.name,
        createdAt: now,
        programId: scan.programId,
        programRevision: scan.programRevision,
        tierRules: current.revision.tiers,
        discountPct: scan.discountPct,
        grantedTier: scan.tier,
        idempotencyKey: data.idempotencyKey,
        inputHash,
        scanHash,
        result,
      };
      await s.confirmations.insertOne(record, s.options);
      const consumed = await s.scans.updateOne(
        { _id: scanHash, state: 'OPEN' },
        { $set: { state: 'CONSUMED', confirmationId: id } },
        s.options,
      );
      if (consumed.modifiedCount !== 1) throw fail(409, 'SCAN_CONSUMED');
      await tx.pass.update({
        where: { id: scan.passId },
        data: {
          qualifyingPurchaseCount: { increment: 1 },
          lastLoyaltyConfirmationAt: now,
          updateTag: await nextPassUpdateTag(tx),
          lastUpdated: new Date(
            Math.max(
              now.getTime(),
              (Math.floor(current.pass.lastUpdated.getTime() / 1000) + 1) * 1000,
            ),
          ),
        },
      });
      await requestWalletDelivery(tx, scan.passId);
      await audit(tx, actor.id, actor.restaurantId, 'LOYALTY_CONFIRMATION_RECORDED', id);
      return { kind: 'confirmed' as const, result };
    },
    { maxWait: 10000, timeout: 15000 },
  );
}
export async function voidLoyaltyVisit(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: unknown,
  at?: Date,
) {
  const data = voidInput.parse(input),
    inputHash = sha(JSON.stringify({ id, ...data }));
  return db.$transaction(async (tx) => {
    await authorize(tx, actor);
    await acquireTransactionLock(tx, `idempotency:${data.idempotencyKey}`);
    await lockRestaurantProgram(tx, actor.restaurantId, 'read');
    const s = cashierStore(tx),
      record = await s.confirmations.findOne(
        { _id: id, merchantId: actor.restaurantId },
        s.options,
      );
    if (!record) throw fail(404, 'NOT_FOUND');
    await acquireTransactionLock(tx, `pass:${record.passId}`);
    const replay = await s.voids.findOne({ idempotencyKey: data.idempotencyKey }, s.options);
    if (replay) {
      if (
        replay.inputHash !== inputHash ||
        replay.actorId !== actor.id ||
        replay.merchantId !== actor.restaurantId
      )
        throw fail(409, 'IDEMPOTENCY_CONFLICT');
      return replay.result;
    }
    if (await s.voids.findOne({ confirmationId: id }, s.options))
      throw fail(409, 'CONFIRMATION_ALREADY_VOIDED');
    await assertUnusedKey(tx, data.idempotencyKey);
    const pass = await tx.pass.findFirst({
      where: { id: record.passId, customer: { restaurantId: actor.restaurantId } },
    });
    if (!pass) throw fail(404, 'NOT_FOUND');
    requireTierBackfill(pass);
    if (qualifyingCount(pass) < 1) throw fail(409, 'TIER_MIGRATION_REQUIRED');
    const merchant = await tx.restaurant.findUniqueOrThrow({
        where: { id: actor.restaurantId },
        include: { tiers: true },
      }),
      display = tierState(qualifyingCount(pass) - 1, merchant.tiers),
      voidId = randomUUID();
    const now = at ?? new Date();
    const result = {
      voidId,
      confirmationId: id,
      qualifyingPurchases: display.qualifyingPurchases,
      tier: display.rank.name,
      discountPct: display.rank.discountPct,
      reversedPoints: 1,
    };
    const reversal: ConfirmationVoid = {
      _id: voidId,
      id: voidId,
      merchantId: actor.restaurantId,
      passId: record.passId,
      confirmationId: id,
      actorId: actor.id,
      createdAt: now,
      reason: data.reason,
      idempotencyKey: data.idempotencyKey,
      inputHash,
      result,
    };
    await s.voids.insertOne(reversal, s.options);
    await tx.pass.update({
      where: { id: pass.id },
      data: {
        qualifyingPurchaseCount: { decrement: 1 },
        updateTag: await nextPassUpdateTag(tx),
        lastUpdated: new Date(
          Math.max(now.getTime(), (Math.floor(pass.lastUpdated.getTime() / 1000) + 1) * 1000),
        ),
      },
    });
    await requestWalletDelivery(tx, pass.id);
    await audit(tx, actor.id, actor.restaurantId, 'LOYALTY_CONFIRMATION_VOIDED', id);
    return result;
  });
}
export async function confirmationHistory(
  db: PrismaClient,
  merchantId: string,
  options: { offset?: number; passId?: string; confirmationId?: string } = {},
) {
  const s = cashierStore(db),
    filter = {
      merchantId,
      ...(options.passId ? { passId: options.passId } : {}),
      ...(options.confirmationId ? { id: options.confirmationId } : {}),
    };
  return s.confirmations
    .aggregate<LoyaltyConfirmation & { voidHistory: ConfirmationVoid[] }>([
      { $match: filter },
      { $sort: { createdAt: -1, id: -1 } },
      { $skip: options.offset ?? 0 },
      { $limit: 25 },
      {
        $lookup: {
          from: 'LoyaltyConfirmationVoid',
          localField: 'id',
          foreignField: 'confirmationId',
          as: 'voidHistory',
        },
      },
    ])
    .toArray();
}
