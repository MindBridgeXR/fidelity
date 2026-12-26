import {
  MongoClient,
  Binary,
  MongoServerError,
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  type FindOptions,
  type MongoClientOptions,
} from 'mongodb';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { initializeCashierIndexes } from '../cashier/store.js';
import { initializeBillingIndexes } from '../billing/store.js';
import { initializeEnrollmentIndexes } from '../enrollment/store.js';
import { initializeVerificationIndexes } from '../enrollment/verificationStore.js';

type ModelName =
  | 'restaurant'
  | 'restaurantAsset'
  | 'storedAsset'
  | 'tier'
  | 'staffUser'
  | 'staffSession'
  | 'customer'
  | 'pass'
  | 'appleDevice'
  | 'appleRegistration'
  | 'passUpdateClock'
  | 'walletDelivery'
  | 'drinkEvent'
  | 'staffInvitation'
  | 'auditEvent'
  | 'menuItem'
  | 'purchase'
  | 'purchaseLine'
  | 'loyaltyProgram'
  | 'loyaltyEntry'
  | 'purchaseRefund'
  | 'refundLine';

type Query = Record<string, unknown>;
type StoredDocument = Document & { _id: string | number };
type Relation = {
  model: ModelName;
  local: string;
  foreign: string;
  many?: boolean;
};

const relations: Record<ModelName, Record<string, Relation>> = {
  restaurant: {
    tiers: { model: 'tier', local: 'id', foreign: 'restaurantId', many: true },
    staff: { model: 'staffUser', local: 'id', foreign: 'restaurantId', many: true },
    customers: { model: 'customer', local: 'id', foreign: 'restaurantId', many: true },
    assets: { model: 'restaurantAsset', local: 'id', foreign: 'restaurantId', many: true },
    menuItems: { model: 'menuItem', local: 'id', foreign: 'restaurantId', many: true },
    purchases: { model: 'purchase', local: 'id', foreign: 'restaurantId', many: true },
    invitations: { model: 'staffInvitation', local: 'id', foreign: 'restaurantId', many: true },
    contexts: { model: 'staffSession', local: 'id', foreign: 'restaurantContextId', many: true },
    loyaltyPrograms: { model: 'loyaltyProgram', local: 'id', foreign: 'restaurantId', many: true },
    currentLoyaltyProgram: {
      model: 'loyaltyProgram',
      local: 'currentLoyaltyProgramId',
      foreign: 'id',
    },
  },
  restaurantAsset: { restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' } },
  storedAsset: {},
  tier: { restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' } },
  staffUser: {
    restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' },
    drinkEvents: { model: 'drinkEvent', local: 'id', foreign: 'staffUserId', many: true },
    sessions: { model: 'staffSession', local: 'id', foreign: 'staffUserId', many: true },
    purchases: { model: 'purchase', local: 'id', foreign: 'staffUserId', many: true },
  },
  staffSession: {
    staff: { model: 'staffUser', local: 'staffUserId', foreign: 'id' },
    restaurantContext: { model: 'restaurant', local: 'restaurantContextId', foreign: 'id' },
  },
  customer: {
    restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' },
    pass: { model: 'pass', local: 'id', foreign: 'customerId' },
  },
  pass: {
    customer: { model: 'customer', local: 'customerId', foreign: 'id' },
    drinkEvents: { model: 'drinkEvent', local: 'id', foreign: 'passId', many: true },
    appleRegistrations: { model: 'appleRegistration', local: 'id', foreign: 'passId', many: true },
    walletDeliveries: { model: 'walletDelivery', local: 'id', foreign: 'passId', many: true },
    purchases: { model: 'purchase', local: 'id', foreign: 'passId', many: true },
    loyaltyEntries: { model: 'loyaltyEntry', local: 'id', foreign: 'passId', many: true },
  },
  appleDevice: {
    registrations: { model: 'appleRegistration', local: 'id', foreign: 'deviceId', many: true },
  },
  appleRegistration: {
    pass: { model: 'pass', local: 'passId', foreign: 'id' },
    device: { model: 'appleDevice', local: 'deviceId', foreign: 'id' },
  },
  passUpdateClock: {},
  walletDelivery: { pass: { model: 'pass', local: 'passId', foreign: 'id' } },
  drinkEvent: {
    pass: { model: 'pass', local: 'passId', foreign: 'id' },
    staff: { model: 'staffUser', local: 'staffUserId', foreign: 'id' },
    purchase: { model: 'purchase', local: 'purchaseId', foreign: 'id' },
  },
  staffInvitation: { restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' } },
  auditEvent: {},
  menuItem: {
    restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' },
    lines: { model: 'purchaseLine', local: 'id', foreign: 'menuItemId', many: true },
  },
  purchase: {
    restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' },
    pass: { model: 'pass', local: 'passId', foreign: 'id' },
    staff: { model: 'staffUser', local: 'staffUserId', foreign: 'id' },
    lines: { model: 'purchaseLine', local: 'id', foreign: 'purchaseId', many: true },
    drinkEvents: { model: 'drinkEvent', local: 'id', foreign: 'purchaseId', many: true },
    loyaltyProgram: { model: 'loyaltyProgram', local: 'loyaltyProgramId', foreign: 'id' },
    loyaltyEntries: { model: 'loyaltyEntry', local: 'id', foreign: 'purchaseId', many: true },
    refunds: { model: 'purchaseRefund', local: 'id', foreign: 'purchaseId', many: true },
  },
  purchaseLine: {
    purchase: { model: 'purchase', local: 'purchaseId', foreign: 'id' },
    menuItem: { model: 'menuItem', local: 'menuItemId', foreign: 'id' },
    refundLines: { model: 'refundLine', local: 'id', foreign: 'purchaseLineId', many: true },
  },
  loyaltyProgram: {
    restaurant: { model: 'restaurant', local: 'restaurantId', foreign: 'id' },
    purchases: { model: 'purchase', local: 'id', foreign: 'loyaltyProgramId', many: true },
    entries: { model: 'loyaltyEntry', local: 'id', foreign: 'programId', many: true },
  },
  loyaltyEntry: {
    pass: { model: 'pass', local: 'passId', foreign: 'id' },
    purchase: { model: 'purchase', local: 'purchaseId', foreign: 'id' },
    program: { model: 'loyaltyProgram', local: 'programId', foreign: 'id' },
    refund: { model: 'purchaseRefund', local: 'refundId', foreign: 'id' },
  },
  purchaseRefund: {
    purchase: { model: 'purchase', local: 'purchaseId', foreign: 'id' },
    lines: { model: 'refundLine', local: 'id', foreign: 'refundId', many: true },
    entries: { model: 'loyaltyEntry', local: 'id', foreign: 'refundId', many: true },
  },
  refundLine: {
    refund: { model: 'purchaseRefund', local: 'refundId', foreign: 'id' },
    purchaseLine: { model: 'purchaseLine', local: 'purchaseLineId', foreign: 'id' },
  },
};

const modelNames = Object.keys(relations) as ModelName[];
const collectionName = (model: ModelName) => model[0]!.toUpperCase() + model.slice(1);
const scalarBigIntFields = new Set([
  'updateTag',
  'revision',
  'value',
  'rewardBalanceMilli',
  'earnedMilli',
  'redeemedMilli',
  'rewardCostMilli',
  'amountMilli',
  'earnedReversedMilli',
  'redeemedRestoredMilli',
]);

export class MongoDuplicateKeyError extends Error {
  readonly code = 11000;
  constructor() {
    super('A document with the same unique key already exists.');
    this.name = 'MongoDuplicateKeyError';
  }
}

const mongoTestFailpoints = new Set<string>();

export function failNextMongoOperationForTests(operation: string): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('TEST_FAILPOINTS_DISABLED');
  mongoTestFailpoints.add(operation);
}

function consumeTestFailpoint(operation: string): void {
  if (process.env.NODE_ENV === 'test' && mongoTestFailpoints.delete(operation))
    throw new Error('MONGO_TEST_FAILPOINT');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function normalizeValue(value: unknown): unknown {
  if (typeof value === 'bigint') return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (!isRecord(value) || value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) out[key] = normalizeValue(nested);
  return out;
}

function fromDocument(value: unknown): unknown {
  if (value instanceof Binary) return Buffer.from(value.value());
  if (Array.isArray(value)) return value.map(fromDocument);
  if (!isRecord(value) || value instanceof Date || Buffer.isBuffer(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (key === '_id') continue;
    if (scalarBigIntFields.has(key) && typeof nested === 'bigint') out[key] = nested;
    else out[key] = fromDocument(nested);
  }
  return out;
}

function serialize(value: Record<string, unknown>): Document {
  const result = normalizeValue(value) as Document;
  for (const field of scalarBigIntFields) {
    if (typeof result[field] !== 'bigint') continue;
    const n = result[field] as bigint;
    if (n < -(1n << 63n) || n > (1n << 63n) - 1n)
      throw new RangeError(`BIGINT_OUT_OF_RANGE:${field}`);
  }
  return result;
}

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Date && right instanceof Date) return left.getTime() === right.getTime();
  if (typeof left === 'bigint' && typeof right === 'bigint') return left === right;
  if (Buffer.isBuffer(left) && Buffer.isBuffer(right)) return left.equals(right);
  return left === right;
}

function scalarMatch(value: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return expected.some((part) => scalarMatch(value, part));
  if (!isRecord(expected) || expected instanceof Date) return same(value, expected);
  for (const [operator, operand] of Object.entries(expected)) {
    if (operator === 'equals' && !scalarMatch(value, operand)) return false;
    if (
      operator === 'in' &&
      (!Array.isArray(operand) || !operand.some((part) => same(value, part)))
    )
      return false;
    if (operator === 'notIn' && Array.isArray(operand) && operand.some((part) => same(value, part)))
      return false;
    if (operator === 'not' && scalarMatch(value, operand)) return false;
    if (
      operator === 'gt' &&
      !(typeof value === 'number' || typeof value === 'bigint' || value instanceof Date)
    )
      return false;
    if (
      operator === 'gt' &&
      !((value as number | bigint | Date) > (operand as number | bigint | Date))
    )
      return false;
    if (
      operator === 'gte' &&
      !((value as number | bigint | Date) >= (operand as number | bigint | Date))
    )
      return false;
    if (
      operator === 'lt' &&
      !((value as number | bigint | Date) < (operand as number | bigint | Date))
    )
      return false;
    if (
      operator === 'lte' &&
      !((value as number | bigint | Date) <= (operand as number | bigint | Date))
    )
      return false;
    if (
      operator === 'contains' &&
      (typeof value !== 'string' || typeof operand !== 'string' || !value.includes(operand))
    )
      return false;
    if (
      operator === 'startsWith' &&
      (typeof value !== 'string' || typeof operand !== 'string' || !value.startsWith(operand))
    )
      return false;
    if (
      operator === 'endsWith' &&
      (typeof value !== 'string' || typeof operand !== 'string' || !value.endsWith(operand))
    )
      return false;
  }
  return true;
}

function regexEscape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scalarFilter(expected: unknown): unknown {
  if (!isRecord(expected) || expected instanceof Date || expected instanceof Uint8Array)
    return expected;
  const operators: Record<string, unknown> = {};
  for (const [operator, value] of Object.entries(expected)) {
    if (operator === 'equals') operators.$eq = value;
    else if (operator === 'in') operators.$in = value;
    else if (operator === 'notIn') operators.$nin = value;
    else if (operator === 'not') operators.$ne = value;
    else if (operator === 'gt') operators.$gt = value;
    else if (operator === 'gte') operators.$gte = value;
    else if (operator === 'lt') operators.$lt = value;
    else if (operator === 'lte') operators.$lte = value;
    else if (operator === 'contains' && typeof value === 'string')
      operators.$regex = regexEscape(value);
    else if (operator === 'startsWith' && typeof value === 'string')
      operators.$regex = `^${regexEscape(value)}`;
    else if (operator === 'endsWith' && typeof value === 'string')
      operators.$regex = `${regexEscape(value)}$`;
  }
  return Object.keys(operators).length ? operators : expected;
}

function mongoFilter(model: ModelName, where: Query): Document {
  const clauses: Document[] = [];
  const composites = new Set(['restaurantId_phoneE164', 'passId_provider', 'passId_deviceId']);
  for (const [field, expected] of Object.entries(where)) {
    if (relations[model][field]) continue;
    if (field === 'OR' || field === 'AND' || field === 'NOT') {
      const conditions = Array.isArray(expected) ? expected : [expected];
      const parts = conditions.map((condition) =>
        isRecord(condition) ? mongoFilter(model, condition) : {},
      );
      if (field === 'OR') {
        if (parts.every((part) => Object.keys(part).length > 0)) clauses.push({ $or: parts });
      } else if (field === 'AND') {
        clauses.push(...parts.filter((part) => Object.keys(part).length > 0));
      }
      continue;
    }
    if (composites.has(field) && isRecord(expected)) {
      clauses.push(mongoFilter(model, expected));
      continue;
    }
    clauses.push({ [field]: scalarFilter(expected) });
  }
  return clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0]! : { $and: clauses };
}

type Context = {
  db: Db;
  client: MongoClient;
  session?: ClientSession;
  models: Map<ModelName, Repository>;
};

class Repository {
  private readonly collection: Collection<StoredDocument>;
  constructor(
    private readonly context: Context,
    readonly model: ModelName,
  ) {
    this.collection = context.db.collection<StoredDocument>(collectionName(model));
  }

  private options(): FindOptions {
    return this.context.session ? { session: this.context.session } : {};
  }

  private async findRelated(doc: Document, field: string): Promise<unknown[]> {
    const relation = relations[this.model][field];
    if (!relation) return [];
    const localValue = doc[relation.local];
    if (localValue === null || localValue === undefined) return [];
    const related = this.context.models.get(relation.model)!;
    return related.rawMany({ [relation.foreign]: localValue });
  }

  private async matches(doc: Document, where: Query = {}): Promise<boolean> {
    for (const [field, expected] of Object.entries(where)) {
      if (field === 'OR' || field === 'AND' || field === 'NOT') {
        const conditions = Array.isArray(expected) ? expected : [expected];
        const results: boolean[] = [];
        for (const condition of conditions)
          results.push(await this.matches(doc, isRecord(condition) ? condition : {}));
        if (field === 'OR' && !results.some(Boolean)) return false;
        if (field === 'AND' && !results.every(Boolean)) return false;
        if (field === 'NOT' && results.some(Boolean)) return false;
        continue;
      }
      const relation = relations[this.model][field];
      if (relation) {
        const relatedDocs = await this.findRelated(doc, field);
        const filter = isRecord(expected) ? expected : {};
        const mode = relation.many
          ? filter.some
            ? 'some'
            : filter.none
              ? 'none'
              : filter.every
                ? 'every'
                : 'some'
          : filter.isNot
            ? 'isNot'
            : 'is';
        const nested = (filter[mode] ?? filter) as Query;
        const matched = await Promise.all(
          relatedDocs.map((related) =>
            this.context.models.get(relation.model)!.matches(related as Document, nested),
          ),
        );
        if (
          (mode === 'some' && !matched.some(Boolean)) ||
          (mode === 'none' && matched.some(Boolean)) ||
          (mode === 'every' && !matched.every(Boolean)) ||
          (mode === 'is' && !matched.some(Boolean)) ||
          (mode === 'isNot' && matched.some(Boolean))
        )
          return false;
        continue;
      }
      if (!(field in doc) && isRecord(expected) && field.includes('_')) {
        if (!(await this.matches(doc, expected))) return false;
        continue;
      }
      if (!scalarMatch(doc[field], expected)) return false;
    }
    return true;
  }

  async rawMany(where: Query = {}): Promise<Document[]> {
    const all = await this.collection
      .find(mongoFilter(this.model, where), this.options())
      .toArray();
    const result: Document[] = [];
    for (const item of all) if (await this.matches(item, where)) result.push(item);
    return result;
  }

  async findMany(args: Query = {}): Promise<unknown[]> {
    let rows = await this.rawMany((args.where as Query | undefined) ?? {});
    rows = this.sort(rows, args.orderBy);
    if (typeof args.skip === 'number') rows = rows.slice(args.skip);
    if (typeof args.take === 'number') rows = rows.slice(0, args.take);
    const projected: unknown[] = [];
    for (const row of rows) projected.push(await this.project(row, args));
    return projected;
  }

  async findFirst(args: Query = {}): Promise<unknown | null> {
    return (await this.findMany({ ...args, take: 1 }))[0] ?? null;
  }

  async findFirstOrThrow(args: Query = {}): Promise<unknown> {
    const row = await this.findFirst(args);
    if (!row) throw new Error('RECORD_NOT_FOUND');
    return row;
  }

  async findUnique(args: Query = {}): Promise<unknown | null> {
    return this.findFirst(args);
  }

  async findUniqueOrThrow(args: Query = {}): Promise<unknown> {
    return this.findFirstOrThrow(args);
  }

  private sort(rows: Document[], orderBy: unknown): Document[] {
    const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
    if (!orders.length) return rows;
    return [...rows].sort((a, b) => {
      for (const order of orders) {
        if (!isRecord(order)) continue;
        const [key, direction] = Object.entries(order)[0] ?? [];
        if (!key) continue;
        const left = a[key];
        const right = b[key];
        if (same(left, right)) continue;
        const comparison =
          left === undefined || left === null
            ? -1
            : right === undefined || right === null
              ? 1
              : left instanceof Date && right instanceof Date
                ? left.getTime() - right.getTime()
                : left < right
                  ? -1
                  : 1;
        return direction === 'desc' ? -comparison : comparison;
      }
      return 0;
    });
  }

  private async project(doc: Document, args: Query): Promise<unknown> {
    const result = fromDocument(doc) as Record<string, unknown>;
    const select = isRecord(args.select) ? args.select : undefined;
    const include = isRecord(args.include) ? args.include : undefined;
    if (select) {
      const selected: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(select)) {
        if (key === '_count' && isRecord(value)) {
          selected._count = await this.countRelations(doc, value);
        } else if (value && key in doc) {
          selected[key] = fromDocument(doc[key]);
        } else if (value && relations[this.model][key]) {
          selected[key] = await this.projectRelation(doc, key, value);
        }
      }
      return selected;
    }
    if (include) {
      for (const [key, value] of Object.entries(include)) {
        if (!value) continue;
        if (key === '_count' && isRecord(value))
          result._count = await this.countRelations(doc, value);
        else if (relations[this.model][key])
          result[key] = await this.projectRelation(doc, key, value);
      }
    }
    return result;
  }

  private async countRelations(doc: Document, args: Query): Promise<Record<string, number>> {
    const select = isRecord(args.select) ? args.select : {};
    const counts: Record<string, number> = {};
    for (const [key, enabled] of Object.entries(select)) {
      if (!enabled || !relations[this.model][key]) continue;
      counts[key] = (await this.findRelated(doc, key)).length;
    }
    return counts;
  }

  private async projectRelation(doc: Document, field: string, value: unknown): Promise<unknown> {
    const relation = relations[this.model][field]!;
    const related = this.context.models.get(relation.model)!;
    const args = isRecord(value) ? value : {};
    const found = (await this.findRelated(doc, field)) as Document[];
    const ordered = related.sort(found, args.orderBy);
    const limited = typeof args.take === 'number' ? ordered.slice(0, args.take) : ordered;
    if (relation.many) {
      const projected: unknown[] = [];
      for (const item of limited) projected.push(await related.project(item, args));
      return projected;
    }
    return limited[0] ? related.project(limited[0], args) : null;
  }

  async count(args: Query = {}): Promise<number> {
    return (await this.rawMany((args.where as Query | undefined) ?? {})).length;
  }

  async aggregate(args: Query = {}): Promise<unknown> {
    const rows = await this.rawMany((args.where as Query | undefined) ?? {});
    const sum: Record<string, bigint | number | null> = {};
    const fields = isRecord(args._sum) ? args._sum : {};
    for (const [field, enabled] of Object.entries(fields)) {
      if (!enabled) continue;
      let total: bigint | number = 0n;
      let has = false;
      for (const row of rows) {
        const value = row[field];
        if (typeof value === 'bigint') {
          total = BigInt(total) + value;
          has = true;
        } else if (typeof value === 'number') {
          total = Number(total) + value;
          has = true;
        }
      }
      sum[field] = has ? total : null;
    }
    return { _sum: sum };
  }

  async groupBy(args: Query = {}): Promise<unknown[]> {
    const by = Array.isArray(args.by)
      ? args.by.filter((v): v is string => typeof v === 'string')
      : [];
    const rows = await this.rawMany((args.where as Query | undefined) ?? {});
    const groups = new Map<string, Document[]>();
    for (const row of rows) {
      const key = JSON.stringify(by.map((field) => row[field]));
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.values()].map((group) => {
      const result: Record<string, unknown> = Object.fromEntries(
        by.map((field) => [field, group[0]![field]]),
      );
      const count = isRecord(args._count) ? args._count : {};
      if (count._all) result._count = { _all: group.length };
      for (const [operation, spec] of Object.entries({ _min: args._min, _max: args._max })) {
        if (!isRecord(spec)) continue;
        const values: Record<string, unknown> = {};
        for (const [field, enabled] of Object.entries(spec)) {
          if (!enabled) continue;
          const sorted = group
            .map((row) => row[field])
            .filter((v) => v !== null && v !== undefined)
            .sort();
          values[field] = operation === '_min' ? (sorted[0] ?? null) : (sorted.at(-1) ?? null);
        }
        result[operation] = values;
      }
      return result;
    });
  }

  private defaults(data: Record<string, unknown>): Record<string, unknown> {
    const now = new Date();
    const id = this.model === 'storedAsset' ? data.key : randomUUID();
    const defaults: Record<ModelName, Record<string, unknown>> = {
      restaurant: {
        brandColor: '#B71C1C',
        stampCount: 8,
        defaultCountry: 'QA',
        timeZone: 'UTC',
        cooldownSeconds: 10,
        cardTheme: 'classic',
        cardBackgroundColor: null,
        cardAccentColor: null,
        heroUrl: null,
        billingPolicy: 'ENFORCED',
        stampIcon: 'cup',
        cardRevision: 0,
        status: 'ACTIVE',
        purchaseMode: false,
        menuRevision: 0,
      },
      restaurantAsset: { createdAt: now },
      storedAsset: { createdAt: now },
      tier: {},
      staffUser: { role: 'MERCHANT', disabled: false },
      staffSession: { createdAt: now },
      customer: { createdAt: now, email: null, mobileVerifiedAt: null },
      pass: {
        qualifyingPurchaseCount: 0,
        tierProgressVersion: 1,
        appleSerial: randomUUID(),
        googleObjectId: randomUUID(),
        createdAt: now,
        lastUpdated: now,
        updateTag: 0n,
        rewardBalanceMilli: 0n,
        refundedDrinks: 0,
      },
      appleDevice: { updatedAt: now },
      appleRegistration: { updateTag: 0n },
      passUpdateClock: { value: 0n },
      walletDelivery: {
        revision: 1n,
        status: 'PENDING',
        attempts: 0,
        availableAt: now,
        createdAt: now,
        updatedAt: now,
      },
      drinkEvent: { createdAt: now },
      staffInvitation: { createdAt: now },
      auditEvent: { createdAt: now },
      menuItem: { active: true },
      purchase: { createdAt: now, earnedMilli: 0n, redeemedMilli: 0n },
      purchaseLine: {},
      loyaltyProgram: { createdAt: now },
      loyaltyEntry: { createdAt: now },
      purchaseRefund: { createdAt: now },
      refundLine: {},
    };
    return { ...defaults[this.model], ...data, id: data.id ?? id };
  }

  async create(args: Query): Promise<unknown> {
    consumeTestFailpoint(`${this.model}.create`);
    const data = isRecord(args.data) ? { ...args.data } : {};
    const nested: Array<{ field: string; spec: unknown }> = [];
    for (const field of Object.keys(relations[this.model])) {
      const spec = data[field];
      if (
        isRecord(spec) &&
        (isRecord(spec.create) || (Array.isArray(spec.create) && spec.create.every(isRecord)))
      ) {
        nested.push({ field, spec: spec.create });
        delete data[field];
      }
    }
    const record = this.defaults(data);
    const inserted = this.toDocument(record);
    try {
      await this.collection.insertOne(inserted, this.options());
    } catch (error) {
      this.throwDuplicate(error);
    }
    for (const item of nested) {
      const relation = relations[this.model][item.field]!;
      const nestedData = item.spec;
      const children = Array.isArray(nestedData) ? nestedData : [nestedData];
      for (const child of children) {
        if (!isRecord(child)) continue;
        const foreignKey = relation.foreign;
        const foreignValue =
          relation.foreign === 'id' ? record[relation.local] : record[relation.local];
        await this.context.models.get(relation.model)!.create({
          data: { ...child, [foreignKey]: foreignValue },
        });
      }
    }
    return this.findUnique({
      where: { id: record.id },
      include: args.include,
      select: args.select,
    });
  }

  private toDocument(record: Record<string, unknown>): StoredDocument {
    const document = serialize(record);
    document._id = this.model === 'storedAsset' ? record.key : record.id;
    if (this.model === 'appleRegistration') document._id = `${record.passId}:${record.deviceId}`;
    return document as StoredDocument;
  }

  async createMany(args: Query): Promise<{ count: number }> {
    const data = Array.isArray(args.data) ? args.data : [];
    let count = 0;
    for (const item of data) {
      if (!isRecord(item)) continue;
      try {
        await this.create({ data: item });
        count++;
      } catch (error) {
        if (args.skipDuplicates && this.isDuplicate(error)) continue;
        throw error;
      }
    }
    return { count };
  }

  private operators(data: Record<string, unknown>): { set: Document; inc: Document } {
    const set: Document = {};
    const inc: Document = {};
    for (const [field, value] of Object.entries(data)) {
      if (isRecord(value) && 'increment' in value) inc[field] = value.increment;
      else if (isRecord(value) && 'decrement' in value) inc[field] = -Number(value.decrement);
      else if (isRecord(value) && 'set' in value) set[field] = value.set;
      else set[field] = value;
    }
    return { set: serialize(set), inc: serialize(inc) };
  }

  async update(args: Query): Promise<unknown> {
    this.protectHistory();
    const where = (args.where as Query | undefined) ?? {};
    const doc = (await this.rawMany(where))[0];
    if (!doc) throw new Error('RECORD_NOT_FOUND');
    const data = isRecord(args.data) ? args.data : {};
    const { set, inc } = this.operators(data);
    if (Object.keys(set).length || Object.keys(inc).length) {
      consumeTestFailpoint(`${this.model}.update`);
      await this.collection.updateOne(
        { _id: doc._id },
        {
          ...(Object.keys(set).length ? { $set: set } : {}),
          ...(Object.keys(inc).length ? { $inc: inc } : {}),
        },
        this.options(),
      );
    }
    return this.findUnique({ where: { id: doc.id }, include: args.include, select: args.select });
  }

  async updateMany(args: Query): Promise<{ count: number }> {
    this.protectHistory();
    const docs = await this.rawMany((args.where as Query | undefined) ?? {});
    const data = isRecord(args.data) ? args.data : {};
    const { set, inc } = this.operators(data);
    if (docs.length) consumeTestFailpoint(`${this.model}.updateMany`);
    for (const doc of docs) {
      await this.collection.updateOne(
        { _id: doc._id },
        {
          ...(Object.keys(set).length ? { $set: set } : {}),
          ...(Object.keys(inc).length ? { $inc: inc } : {}),
        },
        this.options(),
      );
    }
    return { count: docs.length };
  }

  async upsert(args: Query): Promise<unknown> {
    const where = (args.where as Query | undefined) ?? {};
    const existing = (await this.rawMany(where))[0];
    if (existing)
      return this.update({
        where: { id: existing.id },
        data: args.update,
        include: args.include,
        select: args.select,
      });
    return this.create({ data: args.create, include: args.include, select: args.select });
  }

  private protectHistory() {
    if (
      [
        'drinkEvent',
        'purchase',
        'purchaseLine',
        'loyaltyProgram',
        'loyaltyEntry',
        'purchaseRefund',
        'refundLine',
        'auditEvent',
      ].includes(this.model)
    )
      throw new Error('Historical records are append-only');
  }

  async delete(args: Query): Promise<unknown> {
    this.protectHistory();
    const where = (args.where as Query | undefined) ?? {};
    const doc = (await this.rawMany(where))[0];
    if (!doc) throw new Error('RECORD_NOT_FOUND');
    await this.collection.deleteOne({ _id: doc._id }, this.options());
    return fromDocument(doc);
  }

  async deleteMany(args: Query): Promise<{ count: number }> {
    this.protectHistory();
    const docs = await this.rawMany((args.where as Query | undefined) ?? {});
    if (!docs.length) return { count: 0 };
    const result = await this.collection.deleteMany(
      { _id: { $in: docs.map((doc) => doc._id) } },
      this.options(),
    );
    return { count: result.deletedCount };
  }

  private isDuplicate(error: unknown): boolean {
    return (
      error instanceof MongoDuplicateKeyError ||
      (error instanceof MongoServerError && error.code === 11000)
    );
  }

  private throwDuplicate(error: unknown): never {
    if (this.isDuplicate(error)) throw new MongoDuplicateKeyError();
    throw error;
  }
}

function bindModels(context: Context): void {
  for (const model of modelNames) context.models.set(model, new Repository(context, model));
}

const indexSpecs: Record<ModelName, Array<{ key: Document; unique?: boolean; name: string }>> = {
  restaurant: [
    { key: { slug: 1 }, unique: true, name: 'restaurant_slug_unique' },
    { key: { name: 1, id: 1 }, name: 'restaurant_name_page' },
    { key: { status: 1, name: 1, id: 1 }, name: 'restaurant_status_page' },
  ],
  restaurantAsset: [
    { key: { storageKey: 1 }, unique: true, name: 'asset_storage_unique' },
    { key: { restaurantId: 1 }, name: 'asset_restaurant' },
  ],
  storedAsset: [],
  tier: [
    { key: { restaurantId: 1, minPoints: 1 }, unique: true, name: 'tier_restaurant_points_unique' },
  ],
  staffUser: [
    { key: { email: 1 }, unique: true, name: 'staff_email_unique' },
    { key: { restaurantId: 1 }, name: 'staff_restaurant' },
    { key: { restaurantId: 1, createdAt: -1, id: -1 }, name: 'staff_directory_page' },
  ],
  staffSession: [
    { key: { tokenHash: 1 }, unique: true, name: 'session_token_unique' },
    { key: { staffUserId: 1 }, name: 'session_staff' },
    { key: { expiresAt: 1 }, name: 'session_expiry' },
  ],
  customer: [
    { key: { restaurantId: 1, createdAt: -1, id: -1 }, name: 'customer_directory_page' },
    { key: { createdAt: -1, id: -1 }, name: 'customer_global_page' },
    {
      key: { restaurantId: 1, phoneE164: 1 },
      unique: true,
      name: 'customer_restaurant_phone_unique',
    },
  ],
  pass: [
    { key: { customerId: 1 }, unique: true, name: 'pass_customer_unique' },
    { key: { token: 1 }, unique: true, name: 'pass_token_unique' },
    { key: { appleSerial: 1 }, unique: true, name: 'pass_apple_serial_unique' },
    { key: { appleAuthToken: 1 }, unique: true, name: 'pass_apple_auth_unique' },
    { key: { googleObjectId: 1 }, unique: true, name: 'pass_google_object_unique' },
  ],
  appleDevice: [{ key: { deviceLibraryId: 1 }, unique: true, name: 'apple_device_library_unique' }],
  appleRegistration: [
    { key: { passId: 1, deviceId: 1 }, unique: true, name: 'apple_registration_unique' },
    { key: { deviceId: 1 }, name: 'apple_registration_device' },
  ],
  passUpdateClock: [],
  walletDelivery: [
    { key: { passId: 1, provider: 1 }, unique: true, name: 'wallet_pass_provider_unique' },
    { key: { provider: 1, status: 1, availableAt: 1 }, name: 'wallet_claim' },
    { key: { status: 1, createdAt: -1, id: -1 }, name: 'wallet_status_page' },
  ],
  drinkEvent: [
    { key: { idempotencyKey: 1 }, unique: true, name: 'drink_idempotency_unique' },
    { key: { passId: 1, createdAt: 1 }, name: 'drink_pass_date' },
    { key: { staffUserId: 1, createdAt: 1 }, name: 'drink_staff_date' },
    { key: { purchaseId: 1 }, name: 'drink_purchase' },
  ],
  staffInvitation: [
    { key: { tokenHash: 1 }, unique: true, name: 'invitation_token_unique' },
    { key: { restaurantId: 1 }, name: 'invitation_restaurant' },
  ],
  auditEvent: [
    { key: { restaurantId: 1, createdAt: 1 }, name: 'audit_restaurant_date' },
    { key: { createdAt: -1, id: -1 }, name: 'audit_global_page' },
  ],
  menuItem: [{ key: { restaurantId: 1, active: 1 }, name: 'menu_restaurant_active' }],
  purchase: [
    { key: { idempotencyKey: 1 }, unique: true, name: 'purchase_idempotency_unique' },
    { key: { restaurantId: 1, createdAt: 1 }, name: 'purchase_restaurant_date' },
    { key: { createdAt: -1, id: -1 }, name: 'purchase_global_page' },
  ],
  purchaseLine: [],
  loyaltyProgram: [
    {
      key: { restaurantId: 1, revision: 1 },
      unique: true,
      name: 'program_restaurant_revision_unique',
    },
  ],
  loyaltyEntry: [{ key: { passId: 1, createdAt: 1 }, name: 'loyalty_entry_pass_date' }],
  purchaseRefund: [
    { key: { idempotencyKey: 1 }, unique: true, name: 'refund_idempotency_unique' },
    { key: { purchaseId: 1 }, name: 'refund_purchase' },
    { key: { createdAt: -1, id: -1 }, name: 'refund_global_page' },
  ],
  refundLine: [
    { key: { refundId: 1, purchaseLineId: 1 }, unique: true, name: 'refund_line_unique' },
  ],
};

export class MongoDatabase {
  readonly client: MongoClient;
  readonly db: Db;
  private readonly context: Context;

  constructor(uri: string, options: MongoClientOptions = {}) {
    const parsed = new URL(uri);
    if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol))
      throw new Error('MONGODB_URI must use mongodb:// or mongodb+srv://.');
    const databaseName = decodeURIComponent(parsed.pathname.slice(1));
    if (!databaseName) throw new Error('MONGODB_URI must include a database name.');
    this.client = new MongoClient(uri, { useBigInt64: true, ...options });
    this.db = this.client.db(databaseName);
    this.context = { db: this.db, client: this.client, models: new Map() };
    bindModels(this.context);
    for (const model of modelNames) {
      Object.defineProperty(this, model, {
        enumerable: true,
        value: this.context.models.get(model),
      });
    }
  }

  async $connect(): Promise<void> {
    await this.client.connect();
    const hello = await this.db.admin().command({ hello: 1 });
    if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
      await this.client.close();
      throw new Error('MongoDB replica set is required; standalone MongoDB is not supported.');
    }
  }

  async $disconnect(): Promise<void> {
    await this.client.close();
  }

  async $transaction<T>(callback: (tx: PrismaClient) => Promise<T>): Promise<T> {
    const session = this.client.startSession();
    try {
      const txContext: Context = { db: this.db, client: this.client, session, models: new Map() };
      bindModels(txContext);
      for (let attempt = 0; ; attempt++) {
        try {
          return (await session.withTransaction(() => callback(this.proxy(txContext)), {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary',
          })) as T;
        } catch (error) {
          if (!(error instanceof MongoServerError && error.code === 11000) || attempt >= 4)
            throw error;
        }
      }
    } finally {
      await session.endSession();
    }
  }

  private proxy(context: Context): PrismaClient {
    const result: Record<string, unknown> = {};
    for (const model of modelNames) result[model] = context.models.get(model);
    result.__mongoContext = context;
    result.$transaction = <T>(callback: (tx: PrismaClient) => Promise<T>) =>
      this.$transaction(callback);
    result.$ping = () => context.db.command({ ping: 1 });
    return result as unknown as PrismaClient;
  }

  async init(): Promise<void> {
    await this.$connect();
    await initializeContext(this.context);
  }
}

async function initializeContext(context: Context): Promise<void> {
  await context.db
    .collection('TierProgram')
    .createIndex({ status: 1, name: 1 }, { name: 'tier_program_status_name' });
  await initializeBillingIndexes(context.db);
  await initializeCashierIndexes(context.db);
  await initializeEnrollmentIndexes(context.db);
  await initializeVerificationIndexes(context.db);
  await context.db
    .collection('GoogleWalletProvisioning')
    .createIndex({ merchantId: 1 }, { name: 'google_wallet_merchant' });
  await context.db.collection('TierProgram').createIndex(
    { sourceMerchantId: 1 },
    {
      unique: true,
      partialFilterExpression: { sourceMerchantId: { $type: 'string' } },
      name: 'tier_program_source_unique',
    },
  );
  await context.db
    .collection('TierProgramRevision')
    .createIndex(
      { programId: 1, revision: 1 },
      { unique: true, name: 'tier_program_revision_unique' },
    );
  await context.db
    .collection('Restaurant')
    .createIndex({ activeTierProgramId: 1 }, { name: 'merchant_active_tier_program' });
  await context.db
    .collection('PlatformAuditDetail')
    .createIndex({ eventId: 1 }, { unique: true, name: 'platform_audit_event_unique' });
  for (const model of modelNames) {
    const collection = context.db.collection(collectionName(model));
    const specs = indexSpecs[model].map(({ key, unique, name }) => ({
      key,
      ...(unique === undefined ? {} : { unique }),
      name,
    }));
    if (specs.length) await collection.createIndexes(specs);
  }
  await context.db
    .collection<StoredDocument>('PassUpdateClock')
    .updateOne({ _id: 1 }, { $setOnInsert: { id: 1, value: 0n } }, { upsert: true });
  await context.db
    .collection<StoredDocument>('_TransactionLocks')
    .createIndex({ updatedAt: 1 }, { name: 'lock_updated' });
}

export async function initializeMongoDatabase(client: PrismaClient): Promise<void> {
  const context = (client as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context) throw new Error('MONGO_DATABASE_CONTEXT_MISSING');
  await context.client.connect();
  const hello = await context.db.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid'))
    throw new Error('MongoDB replica set is required; standalone MongoDB is not supported.');
  await initializeContext(context);
}

export async function acquireTransactionLock(
  tx: PrismaClient | Prisma.TransactionClient,
  key: string,
): Promise<void> {
  const context = (tx as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context?.session) throw new Error('TRANSACTION_REQUIRED_FOR_LOCK');
  const locks = context.db.collection<StoredDocument>('_TransactionLocks');
  const result = await locks.updateOne(
    { _id: key },
    { $inc: { version: 1n }, $set: { updatedAt: new Date() } },
    { upsert: true, session: context.session },
  );
  if (result.matchedCount !== 1 && result.upsertedCount !== 1)
    throw new Error('TRANSACTION_LOCK_MISSING');
}

export async function initDatabase(uri: string): Promise<void> {
  const db = new MongoDatabase(uri);
  try {
    await db.init();
  } finally {
    await db.$disconnect();
  }
}

export function createMongoDb(uri: string): PrismaClient {
  const db = new MongoDatabase(uri);
  const result = new Proxy(db as unknown as Record<string, unknown>, {
    get(target, key) {
      if (typeof key === 'string' && modelNames.includes(key as ModelName))
        return db['context'].models.get(key as ModelName);
      if (key === '$transaction') return db.$transaction.bind(db);
      if (key === '$connect') return db.$connect.bind(db);
      if (key === '$disconnect') return db.$disconnect.bind(db);
      if (key === '__mongoContext') return db['context'];
      if (key === '$ping') return db.db.command({ ping: 1 });
      return Reflect.get(target, key);
    },
  });
  return result as unknown as PrismaClient;
}

export function mongoCollection(
  client: PrismaClient | Prisma.TransactionClient,
  model: ModelName,
): Collection<StoredDocument> {
  const context = (client as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context) throw new Error('MONGO_DATABASE_CONTEXT_MISSING');
  return context.db.collection<StoredDocument>(collectionName(model));
}

/** Shares the application's MongoDB session with modular native repositories. */
export function mongoContext(client: PrismaClient | Prisma.TransactionClient) {
  const context = (client as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context) throw new Error('MONGO_DATABASE_CONTEXT_MISSING');
  return { database: context.db, session: context.session };
}

export async function pingMongo(client: PrismaClient): Promise<void> {
  const context = (client as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context) throw new Error('MONGO_DATABASE_CONTEXT_MISSING');
  await context.db.command({ ping: 1 });
}

export async function dropMongoDatabase(client: PrismaClient): Promise<void> {
  const context = (client as unknown as { __mongoContext?: Context }).__mongoContext;
  if (!context) throw new Error('MONGO_DATABASE_CONTEXT_MISSING');
  await context.db.dropDatabase();
}

export function isMongoDuplicate(error: unknown): boolean {
  return error instanceof MongoDuplicateKeyError;
}
