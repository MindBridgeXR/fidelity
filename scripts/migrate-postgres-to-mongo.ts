import 'dotenv/config';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Client } from 'pg';
import { MongoClient, MongoServerError, type Document } from 'mongodb';
import { initDatabase } from '../src/db/mongo.js';

type MongoDocument = Document & { _id: string | number };
type MigrationState = MongoDocument & {
  _id: string;
  table?: string | null;
  offset?: number;
  completedThrough?: string | null;
};

const tables = [
  'Restaurant',
  'RestaurantAsset',
  'StoredAsset',
  'Tier',
  'StaffUser',
  'StaffSession',
  'Customer',
  'Pass',
  'AppleDevice',
  'AppleRegistration',
  'PassUpdateClock',
  'WalletDelivery',
  'DrinkEvent',
  'StaffInvitation',
  'AuditEvent',
  'MenuItem',
  'Purchase',
  'PurchaseLine',
  'LoyaltyProgram',
  'LoyaltyEntry',
  'PurchaseRefund',
  'RefundLine',
] as const;

const bigintFields = new Set([
  'updateTag',
  'value',
  'revision',
  'rewardBalanceMilli',
  'earnedMilli',
  'redeemedMilli',
  'rewardCostMilli',
  'amountMilli',
  'earnedReversedMilli',
  'redeemedRestoredMilli',
]);
const referenceChecks = [
  ['RestaurantAsset', 'restaurantId', 'Restaurant', 'id', false],
  ['Tier', 'restaurantId', 'Restaurant', 'id', false],
  ['StaffUser', 'restaurantId', 'Restaurant', 'id', true],
  ['StaffSession', 'staffUserId', 'StaffUser', 'id', false],
  ['StaffSession', 'restaurantContextId', 'Restaurant', 'id', true],
  ['Customer', 'restaurantId', 'Restaurant', 'id', false],
  ['Pass', 'customerId', 'Customer', 'id', false],
  ['AppleRegistration', 'passId', 'Pass', 'id', false],
  ['AppleRegistration', 'deviceId', 'AppleDevice', 'id', false],
  ['WalletDelivery', 'passId', 'Pass', 'id', false],
  ['DrinkEvent', 'passId', 'Pass', 'id', false],
  ['DrinkEvent', 'staffUserId', 'StaffUser', 'id', false],
  ['DrinkEvent', 'purchaseId', 'Purchase', 'id', true],
  ['StaffInvitation', 'restaurantId', 'Restaurant', 'id', false],
  ['MenuItem', 'restaurantId', 'Restaurant', 'id', false],
  ['Purchase', 'restaurantId', 'Restaurant', 'id', false],
  ['Purchase', 'passId', 'Pass', 'id', false],
  ['Purchase', 'staffUserId', 'StaffUser', 'id', false],
  ['Purchase', 'loyaltyProgramId', 'LoyaltyProgram', 'id', true],
  ['Restaurant', 'currentLoyaltyProgramId', 'LoyaltyProgram', 'id', true],
  ['PurchaseLine', 'purchaseId', 'Purchase', 'id', false],
  ['PurchaseLine', 'menuItemId', 'MenuItem', 'id', false],
  ['LoyaltyProgram', 'restaurantId', 'Restaurant', 'id', false],
  ['LoyaltyEntry', 'passId', 'Pass', 'id', false],
  ['LoyaltyEntry', 'purchaseId', 'Purchase', 'id', false],
  ['LoyaltyEntry', 'programId', 'LoyaltyProgram', 'id', false],
  ['LoyaltyEntry', 'refundId', 'PurchaseRefund', 'id', true],
  ['PurchaseRefund', 'purchaseId', 'Purchase', 'id', false],
  ['RefundLine', 'refundId', 'PurchaseRefund', 'id', false],
  ['RefundLine', 'purchaseLineId', 'PurchaseLine', 'id', false],
] as const;
const uniqueChecks = [
  ['Restaurant', ['slug']],
  ['RestaurantAsset', ['storageKey']],
  ['Tier', ['restaurantId', 'minPoints']],
  ['StaffUser', ['email']],
  ['StaffSession', ['tokenHash']],
  ['Customer', ['restaurantId', 'phoneE164']],
  ['Pass', ['customerId']],
  ['Pass', ['token']],
  ['Pass', ['appleSerial']],
  ['Pass', ['appleAuthToken']],
  ['Pass', ['googleObjectId']],
  ['AppleDevice', ['deviceLibraryId']],
  ['AppleRegistration', ['passId', 'deviceId']],
  ['WalletDelivery', ['passId', 'provider']],
  ['DrinkEvent', ['idempotencyKey']],
  ['StaffInvitation', ['tokenHash']],
  ['LoyaltyProgram', ['restaurantId', 'revision']],
  ['Purchase', ['idempotencyKey']],
  ['PurchaseRefund', ['idempotencyKey']],
  ['RefundLine', ['refundId', 'purchaseLineId']],
] as const;
const batchSize = 20;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running the migration.`);
  return value;
}

function quoted(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier))
    throw new Error('Invalid PostgreSQL schema identifier.');
  return `"${identifier}"`;
}

function mongoDatabaseName(value: string): string {
  const url = new URL(value);
  if (!['mongodb:', 'mongodb+srv:'].includes(url.protocol))
    throw new Error('MONGODB_MIGRATION_URI must be a MongoDB URI.');
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!name || ['admin', 'local', 'config'].includes(name))
    throw new Error('The MongoDB target must be an application database.');
  return name;
}

function sourceKey(
  schema: string,
  database: string,
  host: string,
  counts: Record<string, number>,
): string {
  return createHash('sha256')
    .update(JSON.stringify({ schema, database, host, counts }))
    .digest('hex');
}

function orderBy(table: string): string {
  const fields: Record<string, string> = {
    StoredAsset: '"key"',
    AppleRegistration: '"passId", "deviceId"',
    PassUpdateClock: '"id"',
  };
  return fields[table] ?? '"id"';
}

function documentId(table: string, row: Record<string, unknown>): string | number {
  if (table === 'StoredAsset') {
    if (typeof row.key !== 'string') throw new Error('StoredAsset.key is missing.');
    return row.key;
  }
  if (table === 'AppleRegistration') {
    if (typeof row.passId !== 'string' || typeof row.deviceId !== 'string')
      throw new Error('AppleRegistration composite identifier is invalid.');
    return `${row.passId}:${row.deviceId}`;
  }
  if (table === 'PassUpdateClock') {
    if (typeof row.id !== 'number') throw new Error('PassUpdateClock.id is invalid.');
    return row.id;
  }
  if (typeof row.id !== 'string' || !row.id) throw new Error(`${table}.id is missing.`);
  return row.id;
}

export function migrateRow(table: string, source: Record<string, unknown>): Document {
  const row: Document = {};
  for (const [field, original] of Object.entries(source)) {
    if (bigintFields.has(field)) {
      if (original === null || original === undefined) row[field] = original;
      else {
        let value: bigint;
        try {
          value = typeof original === 'bigint' ? original : BigInt(String(original));
        } catch {
          throw new Error(`${table}.${field} contains an invalid integer value.`);
        }
        if (value < -(1n << 63n) || value > (1n << 63n) - 1n)
          throw new Error(`${table}.${field} exceeds the signed 64-bit MongoDB integer range.`);
        row[field] = value;
      }
    } else if (
      typeof original === 'number' &&
      !Number.isSafeInteger(original) &&
      Number.isInteger(original)
    ) {
      throw new Error(`${table}.${field} contains an unsafe integer.`);
    } else {
      row[field] = original;
    }
  }
  const id = documentId(table, row);
  row._id = id;
  return row;
}

async function validateSource(client: Client, schema: string): Promise<Record<string, number>> {
  const schemaName = quoted(schema);
  const existing = await client.query(
    'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = $2',
    [schema, 'BASE TABLE'],
  );
  const available = new Set(existing.rows.map((row: { table_name: string }) => row.table_name));
  for (const table of tables) {
    if (!available.has(table)) throw new Error(`Source table ${schema}.${table} does not exist.`);
  }
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const result = await client.query(
      `SELECT COUNT(*)::text AS count FROM ${schemaName}."${table}"`,
    );
    const count = Number(result.rows[0].count);
    if (!Number.isSafeInteger(count))
      throw new Error(`Source table ${table} exceeds safe migration limits.`);
    counts[table] = count;
  }
  for (const [table, column, parent, parentColumn, optional] of referenceChecks) {
    const nullable = optional ? `AND child."${column}" IS NOT NULL` : '';
    const result = await client.query(
      `SELECT COUNT(*)::text AS count FROM ${schemaName}."${table}" child ` +
        `LEFT JOIN ${schemaName}."${parent}" parent ON parent."${parentColumn}" = child."${column}" ` +
        `WHERE parent."${parentColumn}" IS NULL ${nullable}`,
    );
    if (Number(result.rows[0].count) > 0)
      throw new Error(`Reference validation failed for ${schema}.${table}.${column}.`);
  }
  for (const [table, columns] of uniqueChecks) {
    const selection = columns.map((column) => `"${column}"`).join(', ');
    const result = await client.query(
      `SELECT 1 FROM ${schemaName}."${table}" GROUP BY ${selection} HAVING COUNT(*) > 1 LIMIT 1`,
    );
    if (result.rowCount) throw new Error(`Uniqueness validation failed for ${schema}.${table}.`);
  }
  const clock = await client.query(`SELECT "id" FROM ${schemaName}."PassUpdateClock"`);
  if (counts.PassUpdateClock !== 1 || clock.rows[0]?.id !== 1)
    throw new Error('PassUpdateClock must contain its singleton row.');
  return counts;
}

async function validateNumericRows(client: Client, schema: string): Promise<void> {
  const schemaName = quoted(schema);
  for (const table of tables) {
    let offset = 0;
    for (;;) {
      const result = await client.query(
        `SELECT * FROM ${schemaName}."${table}" ORDER BY ${orderBy(table)} LIMIT $1 OFFSET $2`,
        [batchSize, offset],
      );
      if (result.rows.length === 0) break;
      for (const row of result.rows) migrateRow(table, row);
      offset += result.rows.length;
    }
  }
}

async function validateTargetRows(
  postgres: Client,
  target: ReturnType<MongoClient['db']>,
  schema: string,
): Promise<void> {
  for (const table of tables) {
    let offset = 0;
    for (;;) {
      const source = await postgres.query(
        `SELECT * FROM ${quoted(schema)}."${table}" ORDER BY ${orderBy(table)} LIMIT $1 OFFSET $2`,
        [batchSize, offset],
      );
      if (!source.rows.length) break;
      const expected = source.rows.map((row: Record<string, unknown>) => migrateRow(table, row));
      const ids = expected.map((document) => document._id);
      const actual = await target
        .collection<MongoDocument>(table)
        .find({ _id: { $in: ids } })
        .toArray();
      const byId = new Map(actual.map((document) => [document._id, document]));
      for (const document of expected) {
        const found = byId.get(document._id);
        if (!found || !isDeepStrictEqual(document, found))
          throw new Error(
            `Exact record validation failed for ${table} id ${String(document._id)}.`,
          );
      }
      offset += source.rows.length;
    }
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const dryRun = process.argv.includes('--dry-run') || !apply;
  const resume = process.argv.includes('--resume');
  if (apply && dryRun) throw new Error('Use either --dry-run or --apply.');
  const sourceUrl = required('POSTGRES_MIGRATION_URL');
  const targetUrl = required('MONGODB_MIGRATION_URI');
  const targetName = mongoDatabaseName(targetUrl);
  const schema = process.env.POSTGRES_MIGRATION_SCHEMA || 'fidelity';
  quoted(schema);
  const confirmTarget = process.argv.find((argument) => argument.startsWith('--confirm-target='));
  if (apply && confirmTarget?.slice('--confirm-target='.length) !== targetName)
    throw new Error('For writes, pass --confirm-target=<exact MongoDB database name>.');

  const postgres = new Client({ connectionString: sourceUrl });
  const mongo = new MongoClient(targetUrl, { useBigInt64: true, promoteBuffers: true });
  try {
    await postgres.connect();
    await postgres.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const databaseResult = await postgres.query('SELECT current_database() AS database');
    const counts = await validateSource(postgres, schema);
    await validateNumericRows(postgres, schema);
    const sourceHost = new URL(sourceUrl).host;
    const fingerprint = sourceKey(schema, databaseResult.rows[0].database, sourceHost, counts);

    await mongo.connect();
    const hello = await mongo.db(targetName).admin().command({ hello: 1 });
    if (!hello.setName && !hello.msg?.includes('isdbgrid'))
      throw new Error('MongoDB replica set is required; standalone MongoDB is not supported.');
    const target = mongo.db(targetName);
    const existing = await Promise.all(
      tables.map(
        async (table) => [table, await target.collection(table).countDocuments()] as const,
      ),
    );
    const targetCounts = Object.fromEntries(existing);
    const state = await target
      .collection<MigrationState>('_FidelityMigration')
      .findOne({ _id: fingerprint });

    if (dryRun) {
      await postgres.query('COMMIT');
      console.info(
        JSON.stringify(
          {
            mode: 'dry-run',
            sourceSchema: schema,
            sourceDatabase: databaseResult.rows[0].database,
            targetDatabase: targetName,
            sourceCounts: counts,
            targetCounts,
            resumableStateFound: Boolean(state),
            validated: true,
          },
          null,
          2,
        ),
      );
      return;
    }

    if (!resume && state) throw new Error('Migration state exists; use --resume to continue.');
    const hasImportedBusinessData = tables.some((table) => {
      if (table !== 'PassUpdateClock') return targetCounts[table]! > 0;
      return targetCounts[table]! > 1;
    });
    const existingClock = await target
      .collection<MongoDocument>('PassUpdateClock')
      .findOne({ _id: 1 });
    const clockIsClean = !existingClock || existingClock.value === 0n;
    if (!state && hasImportedBusinessData)
      throw new Error('MongoDB target collections are not empty; refusing to overwrite data.');
    if (!state && !clockIsClean)
      throw new Error('MongoDB PassUpdateClock is not empty; refusing to overwrite data.');
    if (apply) await initDatabase(targetUrl);
    for (const table of tables) {
      const collection = target.collection<MongoDocument>(table);
      const migrationState = target.collection<MigrationState>('_FidelityMigration');
      const offsetFromState =
        state?.table === table
          ? (state.offset ?? 0)
          : state?.completedThrough === table
            ? counts[table]!
            : 0;
      const startIndex =
        state?.completedThrough &&
        tables.indexOf(state.completedThrough as (typeof tables)[number]) > tables.indexOf(table)
          ? counts[table]!
          : 0;
      let offset = Math.max(offsetFromState, startIndex);
      while (offset < counts[table]!) {
        const result = await postgres.query(
          `SELECT * FROM ${quoted(schema)}."${table}" ORDER BY ${orderBy(table)} LIMIT $1 OFFSET $2`,
          [batchSize, offset],
        );
        if (!result.rows.length) break;
        const documents = result.rows.map((row: Record<string, unknown>) => migrateRow(table, row));
        const session = mongo.startSession();
        try {
          await session.withTransaction(async () => {
            await collection.bulkWrite(
              documents.map((document) => ({
                replaceOne: {
                  filter: { _id: document._id },
                  replacement: document,
                  upsert: true,
                },
              })),
              { ordered: true, session },
            );
            await migrationState.updateOne(
              { _id: fingerprint },
              {
                $set: { table, offset: offset + documents.length, updatedAt: new Date() },
                $setOnInsert: {
                  sourceCounts: counts,
                  schema,
                  sourceDatabase: databaseResult.rows[0].database,
                },
              },
              { upsert: true, session },
            );
          });
        } finally {
          await session.endSession();
        }
        offset += documents.length;
      }
      const session = mongo.startSession();
      try {
        await session.withTransaction(async () => {
          await migrationState.updateOne(
            { _id: fingerprint },
            { $set: { completedThrough: table, table: null, offset: 0, updatedAt: new Date() } },
            { upsert: true, session },
          );
        });
      } finally {
        await session.endSession();
      }
    }

    for (const table of tables) {
      const actual = await target.collection(table).countDocuments();
      if (actual !== counts[table])
        throw new Error(
          `Count validation failed for ${table}: expected ${counts[table]}, found ${actual}.`,
        );
    }
    await validateTargetRows(postgres, target, schema);
    console.info(
      JSON.stringify(
        { mode: 'apply', targetDatabase: targetName, counts, validated: true },
        null,
        2,
      ),
    );
    await postgres.query('COMMIT');
  } catch (error) {
    try {
      await postgres.query('ROLLBACK');
    } catch {
      // The PostgreSQL session may already have ended.
    }
    throw error;
  } finally {
    await postgres.end().catch(() => undefined);
    await mongo.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    const message =
      error instanceof MongoServerError
        ? (error.codeName ?? 'MongoDB operation failed')
        : error instanceof Error
          ? error.message
          : 'Unknown migration failure.';
    console.error(`PostgreSQL-to-MongoDB migration failed: ${message}`);
    process.exitCode = 1;
  });
}
