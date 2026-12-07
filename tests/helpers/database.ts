import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from '../../src/db/client.js';
import { mongoContext, initializeMongoDatabase } from '../../src/db/mongo.js';
import { testMongoUri } from '../../scripts/test-database.js';

export async function isolatedDatabase() {
  const uri = testMongoUri();
  // Atlas shared tiers cap database names at 38 bytes; retain 96 bits of randomness.
  const database = `fidelity_${randomUUID().replaceAll('-', '').slice(0, 24)}_test`;
  uri.pathname = `/${database}`;
  const url = uri.toString();
  const db = createDb(url.toString());
  const cacheDir = await mkdtemp(join(tmpdir(), 'fidelity-staff-'));
  // Atlas readWrite users can drop their test collections without the broader dropDatabase privilege.
  async function clearDatabase() {
    const { database: target } = mongoContext(db);
    if (target.databaseName !== database || !database.endsWith('_test'))
      throw new Error('ISOLATED_TEST_CLEANUP_REQUIRED');
    for (const collection of await target.listCollections({}, { nameOnly: true }).toArray())
      await target.dropCollection(collection.name);
  }
  try {
    await db.$connect();
    await initializeMongoDatabase(db);
  } catch (error) {
    try {
      await clearDatabase();
    } finally {
      await db.$disconnect();
      await rm(cacheDir, { recursive: true, force: true });
    }
    throw error;
  }
  return {
    db,
    url: url.toString(),
    cacheDir,
    async cleanup() {
      try {
        await clearDatabase();
      } finally {
        await db.$disconnect();
        await rm(cacheDir, { recursive: true, force: true });
      }
    },
  };
}
