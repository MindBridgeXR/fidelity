import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { Document } from 'mongodb';
import { mongoContext, acquireTransactionLock } from '../db/mongo.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { invalidateRestaurantCards } from '../db/cardDesign.js';
import { publishedTiersSchema, tierState, qualifyingCount } from '../commerce/tiers.js';
import { audit } from '../db/administration.js';
import { AppError } from '../errors.js';

type Database = PrismaClient | Prisma.TransactionClient;
export type ProgramRules = z.infer<typeof publishedTiersSchema>;
export interface TierProgram extends Document {
  _id: string;
  name: string;
  description: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  draftRevision: number;
  publishedRevision: number;
  tiers: ProgramRules;
  createdAt: Date;
  updatedAt: Date;
  sourceMerchantId?: string;
  lastPublicationToken?: string;
}
export interface ProgramRevision extends Document {
  _id: string;
  programId: string;
  revision: number;
  name: string;
  description: string;
  tiers: ProgramRules;
  createdAt: Date;
  actorId: string;
  legacyProgramId?: string | null;
}
export function programStore(db: Database) {
  const { database, session } = mongoContext(db);
  return {
    programs: database.collection<TierProgram>('TierProgram'),
    revisions: database.collection<ProgramRevision>('TierProgramRevision'),
    options: { session },
  };
}
export async function lockPrograms(db: Database) {
  await acquireTransactionLock(db, 'tier-program-registry');
}
export async function requireMaster(db: Database, actorId: string) {
  if (
    !(await db.staffUser.findFirst({
      where: { id: actorId, role: 'MASTER_ADMIN', disabled: false },
    }))
  )
    throw new AppError(403, 'FORBIDDEN', 'forbidden');
}
export const draftSchema = z
  .object({
    expectedDraftRevision: z.number().int().nonnegative(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(1000),
    tiers: publishedTiersSchema,
  })
  .strict();
const previewInput = z
  .object({
    expectedDraftRevision: z.number().int().nonnegative(),
    expectedPublishedRevision: z.number().int().nonnegative(),
  })
  .strict();
const assignmentInput = z
  .object({
    programId: z.string().uuid(),
    merchantIds: z
      .array(z.string().uuid())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = () => new AppError(409, 'PROGRAM_CHANGED', 'programChanged');
async function getProgram(db: Database, id: string) {
  const s = programStore(db),
    program = await s.programs.findOne({ _id: id }, s.options);
  if (!program) throw new AppError(404, 'NOT_FOUND', 'notFound');
  return program;
}
export async function listPrograms(db: Database, offset = 0, q = '') {
  const s = programStore(db),
    filter = q ? { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {};
  const [programs, total] = await Promise.all([
    s.programs.find(filter, s.options).sort({ name: 1, _id: 1 }).skip(offset).limit(25).toArray(),
    s.programs.countDocuments(filter, s.options),
  ]);
  return {
    total,
    programs: await Promise.all(
      programs.map(async (p) => ({
        ...p,
        assignedMerchants: await db.restaurant.count({ where: { activeTierProgramId: p._id } }),
      })),
    ),
  };
}
export async function programDetail(db: Database, id: string) {
  const program = await getProgram(db, id),
    s = programStore(db);
  return {
    program,
    revision: program.publishedRevision
      ? await s.revisions.findOne({ _id: `${id}:${program.publishedRevision}` }, s.options)
      : null,
    merchants: await db.restaurant.findMany({
      where: { activeTierProgramId: id },
      select: { id: true, name: true, status: true, activeTierProgramRevision: true },
      orderBy: { name: 'asc' },
    }),
  };
}
export async function saveDraft(
  db: PrismaClient,
  actorId: string,
  id: string | null,
  input: unknown,
) {
  const data = draftSchema.parse(input);
  return db.$transaction(async (tx) => {
    await requireMaster(tx, actorId);
    await lockPrograms(tx);
    const s = programStore(tx),
      now = new Date();
    const old = id ? await getProgram(tx, id) : null;
    if (old?.status === 'ARCHIVED' || data.expectedDraftRevision !== (old?.draftRevision ?? 0))
      throw conflict();
    const program: TierProgram = {
      ...old,
      _id: id ?? randomUUID(),
      name: data.name,
      description: data.description,
      tiers: data.tiers,
      draftRevision: (old?.draftRevision ?? 0) + 1,
      publishedRevision: old?.publishedRevision ?? 0,
      status: old?.publishedRevision ? 'PUBLISHED' : 'DRAFT',
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    await s.programs.replaceOne({ _id: program._id }, program, { ...s.options, upsert: true });
    await audit(tx, actorId, null, 'TIER_PROGRAM_DRAFT_SAVED', program._id);
    return program;
  });
}
export async function duplicateProgram(db: PrismaClient, actorId: string, id: string) {
  return db.$transaction(async (tx) => {
    await requireMaster(tx, actorId);
    await lockPrograms(tx);
    const source = await getProgram(tx, id),
      s = programStore(tx),
      now = new Date();
    const copy: TierProgram = {
      _id: randomUUID(),
      name: `${source.name.slice(0, 110)} (copy)`,
      description: source.description,
      tiers: source.tiers,
      status: 'DRAFT',
      draftRevision: 1,
      publishedRevision: 0,
      createdAt: now,
      updatedAt: now,
    };
    await s.programs.insertOne(copy, s.options);
    await audit(tx, actorId, null, 'TIER_PROGRAM_DUPLICATED', copy._id);
    return copy;
  });
}
async function impact(db: Database, merchantId: string, tiers: ProgramRules) {
  await lockRestaurantProgram(db, merchantId, 'write');
  const merchant = await db.restaurant.findUnique({
    where: { id: merchantId },
    include: { tiers: true },
  });
  if (!merchant) throw new AppError(404, 'NOT_FOUND', 'notFound');
  const passes = await db.pass.findMany({
    where: { customer: { restaurantId: merchantId } },
    select: { id: true, qualifyingPurchaseCount: true },
    orderBy: { id: 'asc' },
  });
  const transitions = new Map<
    string,
    { from: string; to: string; discountBefore: number; discountAfter: number; memberships: number }
  >();
  for (const pass of passes) {
    const count = qualifyingCount(pass),
      before = tierState(count, merchant.tiers).rank,
      after = tierState(count, tiers).rank,
      key = JSON.stringify([before.name, after.name, before.discountPct, after.discountPct]);
    const row = transitions.get(key) ?? {
      from: before.name,
      to: after.name,
      discountBefore: before.discountPct,
      discountAfter: after.discountPct,
      memberships: 0,
    };
    row.memberships++;
    transitions.set(key, row);
  }
  return {
    merchantId,
    name: merchant.name,
    fromProgramId: merchant.activeTierProgramId ?? null,
    fromRevision: merchant.activeTierProgramRevision ?? null,
    cardRevision: merchant.cardRevision,
    memberships: passes.length,
    transitions: [...transitions.values()],
    stateHash: fingerprint(passes),
    currentRules: merchant.tiers.map(({ name, minPoints, discountPct, color }) => ({
      name,
      minPoints,
      discountPct,
      color,
    })),
    nextRules: tiers,
  };
}
async function publicationPreview(tx: Database, id: string, input: z.infer<typeof previewInput>) {
  const program = await getProgram(tx, id);
  if (
    program.status === 'ARCHIVED' ||
    program.draftRevision !== input.expectedDraftRevision ||
    program.publishedRevision !== input.expectedPublishedRevision
  )
    throw conflict();
  const assigned = await tx.restaurant.findMany({
      where: { activeTierProgramId: id },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
    affected = [];
  for (const merchant of assigned) affected.push(await impact(tx, merchant.id, program.tiers));
  const s = programStore(tx),
    previous = program.publishedRevision
      ? await s.revisions.findOne({ _id: `${id}:${program.publishedRevision}` }, s.options)
      : null;
  const preview = {
    programId: id,
    draftRevision: program.draftRevision,
    publishedRevision: program.publishedRevision,
    name: program.name,
    description: program.description,
    previousRules: previous?.tiers ?? null,
    rules: program.tiers,
    affected,
  };
  return { ...preview, previewToken: fingerprint(preview) };
}
export async function previewPublication(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
) {
  const data = previewInput.parse(input);
  return db.$transaction(
    async (tx) => {
      await requireMaster(tx, actorId);
      await lockPrograms(tx);
      return publicationPreview(tx, id, data);
    },
    { timeout: 60000 },
  );
}
async function applyRevision(
  tx: Database,
  actorId: string,
  merchantId: string,
  revision: ProgramRevision,
) {
  await lockRestaurantProgram(tx, merchantId, 'write');
  await tx.tier.deleteMany({ where: { restaurantId: merchantId } });
  await tx.tier.createMany({
    data: revision.tiers.map((t) => ({ ...t, restaurantId: merchantId })),
  });
  await tx.restaurant.update({
    where: { id: merchantId },
    data: {
      activeTierProgramId: revision.programId,
      activeTierProgramRevision: revision.revision,
      cardRevision: { increment: 1 },
    },
  });
  const cards = await invalidateRestaurantCards(tx, merchantId);
  await audit(
    tx,
    actorId,
    merchantId,
    'TIER_PROGRAM_APPLIED',
    `${revision.programId}:${revision.revision}`,
  );
  return cards;
}
export async function publishProgram(
  db: PrismaClient,
  actorId: string,
  id: string,
  input: unknown,
) {
  const data = previewInput
    .extend({ previewToken: z.string().length(64) })
    .strict()
    .parse(input);
  return db.$transaction(
    async (tx) => {
      await requireMaster(tx, actorId);
      await lockPrograms(tx);
      const s = programStore(tx),
        program = await getProgram(tx, id);
      if (program.lastPublicationToken === data.previewToken)
        return { revision: program.publishedRevision, replayed: true };
      const preview = await publicationPreview(tx, id, {
        expectedDraftRevision: data.expectedDraftRevision,
        expectedPublishedRevision: data.expectedPublishedRevision,
      });
      if (preview.previewToken !== data.previewToken) throw conflict();
      const revision: ProgramRevision = {
        _id: `${id}:${program.publishedRevision + 1}`,
        programId: id,
        revision: program.publishedRevision + 1,
        name: program.name,
        description: program.description,
        tiers: program.tiers,
        createdAt: new Date(),
        actorId,
      };
      await s.revisions.insertOne(revision, s.options);
      let cards = 0;
      for (const merchant of preview.affected)
        cards += await applyRevision(tx, actorId, merchant.merchantId, revision);
      await s.programs.updateOne(
        { _id: id },
        {
          $set: {
            publishedRevision: revision.revision,
            status: 'PUBLISHED',
            lastPublicationToken: data.previewToken,
            updatedAt: new Date(),
          },
        },
        s.options,
      );
      await audit(tx, actorId, null, 'TIER_PROGRAM_PUBLISHED', revision._id);
      return {
        revision: revision.revision,
        affectedMerchants: preview.affected.length,
        affectedCards: cards,
        replayed: false,
      };
    },
    { timeout: 60000 },
  );
}
async function assignmentPreview(tx: Database, data: z.infer<typeof assignmentInput>) {
  const s = programStore(tx),
    program = await getProgram(tx, data.programId);
  if (program.status !== 'PUBLISHED' || !program.publishedRevision) throw conflict();
  const revision = await s.revisions.findOne(
    { _id: `${program._id}:${program.publishedRevision}` },
    s.options,
  );
  if (!revision) throw conflict();
  const affected = [];
  for (const id of [...data.merchantIds].sort())
    affected.push(await impact(tx, id, revision.tiers));
  const preview = {
    programId: program._id,
    name: revision.name,
    revision: revision.revision,
    affected,
  };
  return { ...preview, previewToken: fingerprint(preview) };
}
export async function previewAssignment(db: PrismaClient, actorId: string, input: unknown) {
  const data = assignmentInput.parse(input);
  return db.$transaction(
    async (tx) => {
      await requireMaster(tx, actorId);
      await lockPrograms(tx);
      return assignmentPreview(tx, data);
    },
    { timeout: 60000 },
  );
}
export async function assignProgram(db: PrismaClient, actorId: string, input: unknown) {
  const data = assignmentInput
    .extend({ previewToken: z.string().length(64) })
    .strict()
    .parse(input);
  return db.$transaction(
    async (tx) => {
      await requireMaster(tx, actorId);
      await lockPrograms(tx);
      const preview = await assignmentPreview(tx, {
        programId: data.programId,
        merchantIds: data.merchantIds,
      });
      if (preview.previewToken !== data.previewToken) throw conflict();
      const s = programStore(tx),
        revision = (await s.revisions.findOne(
          { _id: `${data.programId}:${preview.revision}` },
          s.options,
        ))!;
      let cards = 0,
        changed = 0;
      for (const merchant of preview.affected)
        if (
          merchant.fromProgramId !== data.programId ||
          merchant.fromRevision !== preview.revision
        ) {
          cards += await applyRevision(tx, actorId, merchant.merchantId, revision);
          changed++;
        }
      return { affectedMerchants: changed, affectedCards: cards };
    },
    { timeout: 60000 },
  );
}
export async function archiveProgram(
  db: PrismaClient,
  actorId: string,
  id: string,
  expectedDraftRevision: number,
) {
  return db.$transaction(async (tx) => {
    await requireMaster(tx, actorId);
    await lockPrograms(tx);
    const program = await getProgram(tx, id);
    if (program.draftRevision !== expectedDraftRevision) throw conflict();
    if (await tx.restaurant.count({ where: { activeTierProgramId: id } }))
      throw new AppError(409, 'PROGRAM_IN_USE', 'programChanged');
    const s = programStore(tx);
    await s.programs.updateOne(
      { _id: id },
      { $set: { status: 'ARCHIVED', updatedAt: new Date() } },
      s.options,
    );
    await audit(tx, actorId, null, 'TIER_PROGRAM_ARCHIVED', id);
    return { archived: true };
  });
}
/** Caller holds registry then merchant lock. No benefits are invented or normalized. */
export async function ensureMerchantProgram(tx: Database, merchantId: string, actorId: string) {
  const merchant = await tx.restaurant.findUniqueOrThrow({
    where: { id: merchantId },
    include: { tiers: true },
  });
  const s = programStore(tx);
  if (merchant.activeTierProgramId) return merchant.activeTierProgramId;
  const tiers = publishedTiersSchema.parse(
    [...merchant.tiers]
      .sort((a, b) => a.minPoints - b.minPoints)
      .map(({ name, minPoints, discountPct, color }) => ({ name, minPoints, discountPct, color })),
  );
  const existing = await s.programs.findOne({ sourceMerchantId: merchantId }, s.options),
    id = existing ? existing._id : randomUUID(),
    now = new Date();
  if (!existing) {
    const program: TierProgram = {
      _id: id,
      name: merchant.programName ?? `${merchant.name} loyalty`,
      description: 'Preserved merchant tier configuration',
      tiers,
      status: 'PUBLISHED',
      draftRevision: 1,
      publishedRevision: 1,
      sourceMerchantId: merchantId,
      createdAt: now,
      updatedAt: now,
    };
    await s.programs.insertOne(program, s.options);
    await s.revisions.insertOne(
      {
        _id: `${id}:1`,
        programId: id,
        revision: 1,
        name: program.name,
        description: program.description,
        tiers,
        actorId,
        createdAt: now,
        legacyProgramId: merchant.currentLoyaltyProgramId,
      },
      s.options,
    );
  }
  await tx.restaurant.update({
    where: { id: merchantId },
    data: { activeTierProgramId: id, activeTierProgramRevision: existing?.publishedRevision ?? 1 },
  });
  await audit(tx, actorId, merchantId, 'MERCHANT_TIER_PROGRAM_LINKED', id);
  return id;
}

/** Published source plus its merchant projection must agree on every active purchase path. */
export async function requirePublishedMerchantProgram(
  db: Database,
  merchant: {
    activeTierProgramId?: string | null;
    activeTierProgramRevision?: number | null;
    tiers: ProgramRules;
  },
) {
  if (!merchant.activeTierProgramId || !merchant.activeTierProgramRevision)
    throw new AppError(409, 'PROGRAM_UNAVAILABLE', 'programChanged');
  const s = programStore(db),
    program = await s.programs.findOne(
      { _id: merchant.activeTierProgramId, status: 'PUBLISHED' },
      s.options,
    ),
    revision = await s.revisions.findOne(
      { _id: `${merchant.activeTierProgramId}:${merchant.activeTierProgramRevision}` },
      s.options,
    );
  if (!program || !revision || program.publishedRevision !== revision.revision)
    throw new AppError(409, 'PROGRAM_UNAVAILABLE', 'programChanged');
  const normalized = (tiers: ProgramRules) =>
    [...tiers]
      .sort((a, b) => a.minPoints - b.minPoints)
      .map(({ name, minPoints, discountPct, color }) => ({
        name,
        minPoints,
        discountPct,
        color: color.toLowerCase(),
      }));
  if (JSON.stringify(normalized(merchant.tiers)) !== JSON.stringify(normalized(revision.tiers)))
    throw new AppError(409, 'PROGRAM_UNAVAILABLE', 'programChanged');
  return revision;
}
