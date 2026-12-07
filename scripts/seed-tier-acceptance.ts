import 'dotenv/config';
import { createDb } from '../src/db/client.js';
import { initializeMongoDatabase } from '../src/db/mongo.js';
import { fixtureTarget, createTierAcceptanceFixtures } from '../seed/tierAcceptance.js';

const uri = fixtureTarget();
const db = createDb(uri);
try {
  await db.$connect();
  await initializeMongoDatabase(db);
  console.log(JSON.stringify(await createTierAcceptanceFixtures(db), null, 2));
} catch {
  console.error(
    'Fixture creation failed. Check the explicit test target, reserved slugs, and test database connection. No reset or deletion is performed.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
