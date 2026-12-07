import 'dotenv/config';
import { createDb } from '../src/db/client.js';
import { initializeMongoDatabase } from '../src/db/mongo.js';
import { fixtureTarget } from '../seed/tierAcceptance.js';
import { seedCashierAcceptance } from '../seed/cashierAcceptance.js';
const db = createDb(fixtureTarget());
try {
  await db.$connect();
  await initializeMongoDatabase(db);
  console.log(JSON.stringify(await seedCashierAcceptance(db), null, 2));
} catch {
  console.error(
    'Cashier fixture creation failed. Select a separate _test database in development/test mode. Production verification is never bypassed.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
