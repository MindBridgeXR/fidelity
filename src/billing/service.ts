import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@prisma/client';
import { AppError } from '../errors.js';
import { audit } from '../db/administration.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { invalidateRestaurantCards } from '../db/cardDesign.js';
import { billingStore, type Agreement, type Plan } from './store.js';
import { billingCurrency, billingMinor, coverageEnd, evaluateEntitlement } from './domain.js';

type Database = PrismaClient | Prisma.TransactionClient;
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const reason = z.string().trim().min(3).max(500);
const date = z.string().datetime({ offset: true });
export const planSchema = z
  .object({
    id: z.string().uuid().optional(),
    revision: z.number().int().min(0).optional(),
    name: z.string().trim().min(1).max(120),
    currency: billingCurrency,
    monthly: z.string().max(30).nullable(),
    annual: z.string().max(30).nullable(),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    idempotencyKey: z.string().uuid().optional(),
  })
  .strict();
export const assignmentSchema = z
  .object({
    planId: z.string().uuid(),
    interval: z.enum(['MONTHLY', 'ANNUAL']),
    agreedPrice: z.string().max(30).optional(),
    graceDays: z.number().int().min(0).max(90).optional(),
    reason,
    applyRollout: z.literal(true),
    expectedRevision: z.number().int().min(0),
  })
  .strict();
export const paymentSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    amount: z.string().max(30),
    currency: billingCurrency,
    receivedAt: date,
    coverageStart: date,
    method: z.enum(['BANK_TRANSFER', 'CASH', 'OTHER']),
    externalReference: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(500).default(''),
    expectedRevision: z.number().int().min(0),
  })
  .strict();
export const grantSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    kind: z.enum(['COMPLIMENTARY', 'OVERRIDE']),
    expiresAt: date,
    reason,
    applyRollout: z.literal(true),
  })
  .strict();

async function masterAdmin(db: Database, actorId: string) {
  const actor = await db.staffUser.findFirst({
    where: { id: actorId, role: 'MASTER_ADMIN', disabled: false },
  });
  if (!actor) throw new AppError(403, 'FORBIDDEN', 'forbidden');
}
async function merchant(db: Database, id: string) {
  const row = await db.restaurant.findUnique({ where: { id } });
  if (!row) throw new AppError(404, 'NOT_FOUND', 'notFound');
  return row;
}
export async function entitlement(db: Database, id: string, now = new Date()) {
  const restaurant = await merchant(db, id),
    s = billingStore(db);
  if (restaurant.billingPolicy !== 'ENFORCED') return evaluateEntitlement(false, null, [], [], now);
  const [agreement, periods, grants] = await Promise.all([
    s.agreements.findOne({ _id: id }, s.options),
    s.coverage.find({ merchantId: id, active: true }, s.options).toArray(),
    s.grants.find({ merchantId: id, expiresAt: { $gt: now } }, s.options).toArray(),
  ]);
  return evaluateEntitlement(true, agreement, periods, grants, now);
}
export async function requireService(db: Database, id: string, now = new Date()) {
  const service = await entitlement(db, id, now);
  if (!service.available) throw new AppError(403, 'SERVICE_UNAVAILABLE', 'serviceUnavailable');
  return service;
}
export async function requireProgramManager(
  db: Database,
  actor: { id: string; role: string; restaurantId: string },
) {
  if (actor.role === 'MASTER_ADMIN') return;
  await merchant(db, actor.restaurantId);
  throw new AppError(403, 'MANAGED_SERVICE_ONLY', 'managedServiceOnly');
}
export function serviceVersion(tag: string, state: Awaited<ReturnType<typeof entitlement>>) {
  return state.enforced ? `${tag}:${state.status}` : tag;
}

export async function savePlan(db: PrismaClient, actorId: string, input: unknown) {
  const data = planSchema.parse(input);
  let monthlyMinor: number | null, annualMinor: number | null;
  try {
    monthlyMinor = data.monthly ? billingMinor(data.monthly, data.currency) : null;
    annualMinor = data.annual ? billingMinor(data.annual, data.currency) : null;
  } catch {
    throw new AppError(400, 'INVALID_BILLING_AMOUNT', 'invalidBillingAmount');
  }
  if (monthlyMinor === null && annualMinor === null)
    throw new AppError(400, 'PRICE_REQUIRED', 'invalidBillingAmount');
  if (!data.id && !data.idempotencyKey)
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'invalidRequest');
  const id = data.id ?? randomUUID();
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, `plan:${id}`, 'write');
    const s = billingStore(tx);
    const creationKey = `${actorId}:${data.idempotencyKey}`;
    if (!data.id) {
      const replay = await s.plans.findOne({ creationKey }, s.options);
      if (replay) {
        if (replay.creationHash !== hash(data))
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
        return replay;
      }
    }
    const old = await s.plans.findOne({ _id: id }, s.options);
    if (data.id && !old) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (old && data.revision !== old.revision)
      throw new AppError(409, 'BILLING_CHANGED', 'billingChanged');
    const now = new Date();
    const plan: Plan = {
      _id: id,
      name: data.name,
      currency: data.currency,
      monthlyMinor,
      annualMinor,
      status: data.status,
      creationKey: old?.creationKey ?? creationKey,
      creationHash: old?.creationHash ?? hash(data),
      revision: (old?.revision ?? 0) + 1,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    await s.plans.replaceOne({ _id: id }, plan, { ...s.options, upsert: true });
    await s.planVersions.insertOne(
      { _id: `${id}:${plan.revision}`, planId: id, actorId, snapshot: plan, createdAt: now },
      s.options,
    );
    await audit(tx, actorId, null, old ? 'BILLING_PLAN_UPDATED' : 'BILLING_PLAN_CREATED', id);
    return plan;
  });
}
async function assignCore(
  tx: Database,
  actorId: string,
  id: string,
  input: z.infer<typeof assignmentSchema>,
  defaultGraceDays: number,
  now: Date,
) {
  const s = billingStore(tx);
  await merchant(tx, id);
  const plan = await s.plans.findOne({ _id: input.planId, status: 'ACTIVE' }, s.options);
  if (!plan) throw new AppError(409, 'PLAN_UNAVAILABLE', 'billingChanged');
  const listed = input.interval === 'MONTHLY' ? plan.monthlyMinor : plan.annualMinor;
  if (listed === null) throw new AppError(400, 'INTERVAL_UNAVAILABLE', 'invalidBillingAmount');
  let priceMinor = listed;
  if (input.agreedPrice)
    try {
      priceMinor = billingMinor(input.agreedPrice, plan.currency);
    } catch {
      throw new AppError(400, 'INVALID_BILLING_AMOUNT', 'invalidBillingAmount');
    }
  const old = await s.agreements.findOne({ _id: id }, s.options);
  if (input.expectedRevision !== (old?.revision ?? 0))
    throw new AppError(409, 'BILLING_CHANGED', 'billingChanged');
  const agreement: Agreement = {
    _id: id,
    planId: plan._id,
    planName: plan.name,
    planRevision: plan.revision,
    interval: input.interval,
    priceMinor,
    currency: plan.currency,
    graceDays: input.graceDays ?? defaultGraceDays,
    startedAt: old?.startedAt ?? now,
    updatedAt: now,
    revision: (old?.revision ?? 0) + 1,
    status: old?.status ?? 'UNPAID',
    cancelAtPeriodEnd: old?.cancelAtPeriodEnd ?? false,
    cancellationScheduledAt: old?.cancellationScheduledAt ?? null,
    paidThrough: old?.paidThrough ?? null,
    graceDeadline: old?.graceDeadline ?? null,
  };
  await s.agreements.replaceOne({ _id: id }, agreement, { ...s.options, upsert: true });
  await s.agreementVersions.insertOne(
    {
      _id: `${id}:${agreement.revision}`,
      merchantId: id,
      actorId,
      snapshot: agreement,
      reason: input.reason,
      createdAt: now,
    },
    s.options,
  );
  await tx.restaurant.update({ where: { id }, data: { billingPolicy: 'ENFORCED' } });
  await auditReason(tx, actorId, id, 'SUBSCRIPTION_PLAN_ASSIGNED', id, input.reason);
  return agreement;
}
export async function assignPlan(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
  defaultGraceDays = 7,
) {
  const data = assignmentSchema.parse(input);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    const result = await assignCore(tx, actorId, id, data, defaultGraceDays, new Date());
    await invalidateRestaurantCards(tx, id);
    return result;
  });
}
async function auditReason(
  tx: Database,
  actorId: string,
  id: string,
  action: string,
  subjectId: string,
  notes: string,
) {
  // AuditEvent remains immutable; full reason is retained in a separate append-only note.
  await audit(tx, actorId, id, action, subjectId);
  const s = billingStore(tx);
  await s.notes.insertOne(
    {
      _id: randomUUID(),
      merchantId: id,
      actorId,
      action,
      subjectId,
      reason: notes,
      createdAt: new Date(),
    },
    s.options,
  );
}
async function previewCore(
  tx: Database,
  id: string,
  data: z.infer<typeof paymentSchema>,
  now: Date,
  excludePaymentId?: string,
) {
  await merchant(tx, id);
  const s = billingStore(tx),
    agreement = await s.agreements.findOne({ _id: id }, s.options);
  if (!agreement) throw new AppError(409, 'PLAN_REQUIRED', 'billingChanged');
  if (data.expectedRevision !== agreement.revision)
    throw new AppError(409, 'BILLING_CHANGED', 'billingChanged');
  let amount: number;
  try {
    amount = billingMinor(data.amount, data.currency);
  } catch {
    throw new AppError(400, 'INVALID_BILLING_AMOUNT', 'invalidBillingAmount');
  }
  if (data.currency !== agreement.currency || amount !== agreement.priceMinor)
    throw new AppError(400, 'AGREED_PRICE_MISMATCH', 'invalidBillingAmount');
  const start = new Date(data.coverageStart),
    end = coverageEnd(start, agreement.interval);
  if (new Date(data.receivedAt) > now) throw new AppError(400, 'FUTURE_PAYMENT', 'invalidRequest');
  const overlap = await s.coverage.findOne(
    {
      merchantId: id,
      active: true,
      startsAt: { $lt: end },
      endsAt: { $gt: start },
      ...(excludePaymentId ? { _id: { $ne: excludePaymentId } } : {}),
    },
    s.options,
  );
  if (overlap) throw new AppError(409, 'COVERAGE_OVERLAP', 'coverageOverlap');
  return {
    agreement,
    amountMinor: amount,
    currency: data.currency,
    coverageStart: start,
    coverageEnd: end,
    graceDeadline: new Date(end.getTime() + agreement.graceDays * 86400000),
  };
}
export async function previewPayment(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
  now = new Date(),
) {
  const data = paymentSchema.parse(input);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'read');
    return previewCore(tx, id, data, now);
  });
}
export async function previewCorrection(
  db: PrismaClient,
  actorId: string,
  id: string,
  paymentId: string,
  input: unknown,
  now = new Date(),
) {
  const data = paymentSchema.parse(input);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'read');
    const s = billingStore(tx);
    if (!(await s.payments.findOne({ _id: paymentId, merchantId: id }, s.options)))
      throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (await s.reversals.findOne({ merchantId: id, paymentId }, s.options))
      throw new AppError(409, 'ALREADY_REVERSED', 'billingChanged');
    return previewCore(tx, id, data, now, paymentId);
  });
}
export async function billingDetail(db: PrismaClient, id: string) {
  const restaurant = await merchant(db, id),
    s = billingStore(db);
  const [agreement, payments, reversals, grants, notes, coverage] = await Promise.all([
    s.agreements.findOne({ _id: id }, s.options),
    s.payments.find({ merchantId: id }, s.options).sort({ createdAt: -1 }).toArray(),
    s.reversals.find({ merchantId: id }, s.options).toArray(),
    s.grants.find({ merchantId: id }, s.options).sort({ createdAt: -1 }).toArray(),
    s.notes.find({ merchantId: id }, s.options).sort({ createdAt: -1 }).toArray(),
    s.coverage.find({ merchantId: id, active: true }, s.options).toArray(),
  ]);
  return {
    restaurant,
    agreement,
    payments,
    reversals,
    grants,
    notes,
    service: evaluateEntitlement(
      restaurant.billingPolicy === 'ENFORCED',
      agreement,
      coverage,
      grants,
    ),
    subscriptionStatus: evaluateEntitlement(
      restaurant.billingPolicy === 'ENFORCED',
      agreement,
      coverage,
      [],
    ).status,
  };
}
async function updateProjection(tx: Database, id: string, now: Date) {
  const s = billingStore(tx),
    agreement = await s.agreements.findOne({ _id: id }, s.options);
  if (!agreement) return;
  const periods = await s.coverage.find({ merchantId: id, active: true }, s.options).toArray();
  const paidThrough = periods.reduce<Date | null>(
    (max, p) => (!max || p.endsAt > max ? p.endsAt : max),
    null,
  );
  await s.agreements.updateOne(
    { _id: id },
    {
      $set: {
        status: periods.length
          ? agreement.cancelAtPeriodEnd
            ? 'CANCEL_AT_PERIOD_END'
            : 'ACTIVE'
          : 'UNPAID',
        paidThrough,
        graceDeadline:
          paidThrough && !agreement.cancelAtPeriodEnd
            ? new Date(paidThrough.getTime() + agreement.graceDays * 86400000)
            : null,
        updatedAt: now,
      },
      $inc: { revision: 1 },
    },
    s.options,
  );
}
async function paymentCore(
  tx: Database,
  actorId: string,
  id: string,
  data: z.infer<typeof paymentSchema>,
  now: Date,
  excludePaymentId?: string,
) {
  const s = billingStore(tx),
    inputHash = hash({ ...data, correctionOf: excludePaymentId ?? null });
  const old = await s.payments.findOne({ merchantId: id, key: data.idempotencyKey }, s.options);
  if (old) {
    if (old.inputHash !== inputHash)
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
    return old;
  }
  const preview = await previewCore(tx, id, data, now, excludePaymentId);
  const reference = data.externalReference?.trim() || null;
  if (
    reference &&
    (await s.payments.findOne(
      { merchantId: id, externalReference: reference, correctionOf: excludePaymentId ?? null },
      s.options,
    ))
  )
    throw new AppError(409, 'DUPLICATE_PAYMENT_REFERENCE', 'duplicateBillingPayment');
  const payment = {
    _id: randomUUID(),
    merchantId: id,
    key: data.idempotencyKey,
    inputHash,
    amountMinor: preview.amountMinor,
    currency: data.currency,
    receivedAt: new Date(data.receivedAt),
    coverageStart: preview.coverageStart,
    coverageEnd: preview.coverageEnd,
    method: data.method,
    externalReference: reference,
    notes: data.notes,
    actorId,
    createdAt: now,
    agreement: preview.agreement,
    correctionOf: excludePaymentId ?? null,
  };
  await s.payments.insertOne(payment, s.options);
  await s.coverage.insertOne(
    {
      _id: payment._id,
      merchantId: id,
      startsAt: payment.coverageStart,
      endsAt: payment.coverageEnd,
      active: true,
    },
    s.options,
  );
  await s.agreements.updateOne(
    { _id: id },
    { $set: { cancelAtPeriodEnd: false, cancellationScheduledAt: null } },
    s.options,
  );
  await updateProjection(tx, id, now);
  await audit(tx, actorId, id, 'EXTERNAL_PAYMENT_RECORDED', payment._id);
  await invalidateRestaurantCards(tx, id);
  return payment;
}
export async function recordPayment(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
  now = new Date(),
) {
  const data = paymentSchema.parse(input);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    return paymentCore(tx, actorId, id, data, now);
  });
}
export async function grantAccess(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
  now = new Date(),
) {
  const data = grantSchema.parse(input),
    inputHash = hash(data);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    await merchant(tx, id);
    const s = billingStore(tx);
    const old = await s.grants.findOne({ merchantId: id, key: data.idempotencyKey }, s.options);
    if (old) {
      if (old.inputHash !== inputHash)
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
      return old;
    }
    if (new Date(data.expiresAt) <= now)
      throw new AppError(400, 'EXPIRY_REQUIRED', 'invalidRequest');
    const grant = {
      _id: randomUUID(),
      merchantId: id,
      kind: data.kind,
      startsAt: now,
      expiresAt: new Date(data.expiresAt),
      reason: data.reason,
      actorId,
      createdAt: now,
      key: data.idempotencyKey,
      inputHash,
    };
    await s.grants.insertOne(grant, s.options);
    await tx.restaurant.update({ where: { id }, data: { billingPolicy: 'ENFORCED' } });
    await auditReason(tx, actorId, id, `${data.kind}_ACCESS_GRANTED`, grant._id, data.reason);
    await invalidateRestaurantCards(tx, id);
    return grant;
  });
}
export async function scheduleCancellation(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
  now = new Date(),
) {
  const data = z.object({ expectedRevision: z.number().int(), reason }).strict().parse(input);
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    const s = billingStore(tx),
      agreement = await s.agreements.findOne({ _id: id }, s.options);
    if (!agreement) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (agreement.cancelAtPeriodEnd) return agreement;
    if (agreement.revision !== data.expectedRevision)
      throw new AppError(409, 'BILLING_CHANGED', 'billingChanged');
    await s.agreements.updateOne(
      { _id: id },
      {
        $set: {
          status: 'CANCEL_AT_PERIOD_END',
          cancelAtPeriodEnd: true,
          cancellationScheduledAt: now,
          graceDeadline: null,
          updatedAt: now,
        },
        $inc: { revision: 1 },
      },
      s.options,
    );
    await auditReason(tx, actorId, id, 'CANCELLATION_SCHEDULED', id, data.reason);
    await invalidateRestaurantCards(tx, id);
    return s.agreements.findOne({ _id: id }, s.options);
  });
}
export async function reversePayment(
  db: PrismaClient,
  actorId: string,
  id: string,
  paymentId: string,
  input: unknown,
  replacement?: unknown,
  now = new Date(),
) {
  const data = z.object({ idempotencyKey: z.string().uuid(), reason }).strict().parse(input),
    replacementData = replacement ? paymentSchema.parse(replacement) : undefined,
    inputHash = hash({ paymentId, ...data, replacement: replacementData ?? null });
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    const s = billingStore(tx);
    const old = await s.reversals.findOne({ merchantId: id, key: data.idempotencyKey }, s.options);
    if (old) {
      if (old.inputHash !== inputHash)
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'idempotencyConflict');
      return old;
    }
    const payment = await s.payments.findOne({ _id: paymentId, merchantId: id }, s.options);
    if (!payment) throw new AppError(404, 'NOT_FOUND', 'notFound');
    if (await s.reversals.findOne({ merchantId: id, paymentId }, s.options))
      throw new AppError(409, 'ALREADY_REVERSED', 'billingChanged');
    const reversal = {
      _id: randomUUID(),
      merchantId: id,
      paymentId,
      reason: data.reason,
      actorId,
      createdAt: now,
      key: data.idempotencyKey,
      inputHash,
    };
    await s.reversals.insertOne(reversal, s.options);
    await s.coverage.updateOne(
      { _id: paymentId, merchantId: id },
      { $set: { active: false } },
      s.options,
    );
    if (replacementData) await paymentCore(tx, actorId, id, replacementData, now, paymentId);
    else {
      await updateProjection(tx, id, now);
      await invalidateRestaurantCards(tx, id);
    }
    await auditReason(
      tx,
      actorId,
      id,
      replacement ? 'BILLING_PAYMENT_CORRECTED' : 'BILLING_PAYMENT_REVERSED',
      paymentId,
      data.reason,
    );
    return reversal;
  });
}
export async function rolloutReport(db: PrismaClient) {
  const merchants = await db.restaurant.findMany({ orderBy: { id: 'asc' } }),
    s = billingStore(db);
  return Promise.all(
    merchants.map(async (row) => ({
      id: row.id,
      slug: row.slug,
      hasSubscription: Boolean(await s.agreements.findOne({ _id: row.id }, s.options)),
      ...(await entitlement(db, row.id)),
    })),
  );
}
export async function applyRollout(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: { assignment?: unknown; payment?: unknown; grant?: unknown },
  defaultGraceDays = 7,
) {
  if (Boolean(input.payment) === Boolean(input.grant))
    throw new AppError(400, 'COVERAGE_OR_GRANT_REQUIRED', 'invalidRequest');
  return db.$transaction(async (tx) => {
    await masterAdmin(tx, actorId);
    await lockRestaurantProgram(tx, id, 'write');
    const row = await merchant(tx, id);
    if (row.billingPolicy === 'ENFORCED') return { changed: false };
    if (input.assignment)
      await assignCore(
        tx,
        actorId,
        id,
        assignmentSchema.parse(input.assignment),
        defaultGraceDays,
        new Date(),
      );
    if (input.payment)
      await paymentCore(tx, actorId, id, paymentSchema.parse(input.payment), new Date());
    if (input.grant) {
      const data = grantSchema.parse(input.grant),
        s = billingStore(tx),
        now = new Date();
      if (new Date(data.expiresAt) <= now)
        throw new AppError(400, 'EXPIRY_REQUIRED', 'invalidRequest');
      await s.grants.insertOne(
        {
          _id: randomUUID(),
          merchantId: id,
          kind: data.kind,
          startsAt: now,
          expiresAt: new Date(data.expiresAt),
          reason: data.reason,
          actorId,
          createdAt: now,
          key: data.idempotencyKey,
          inputHash: hash(data),
        },
        s.options,
      );
      await auditReason(tx, actorId, id, `${data.kind}_ACCESS_GRANTED`, id, data.reason);
    }
    await tx.restaurant.update({ where: { id }, data: { billingPolicy: 'ENFORCED' } });
    await audit(tx, actorId, id, 'SUBSCRIPTION_ROLLOUT_APPLIED', id);
    await invalidateRestaurantCards(tx, id);
    return { changed: true };
  });
}
