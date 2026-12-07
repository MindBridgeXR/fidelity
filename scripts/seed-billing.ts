import 'dotenv/config';
import { createDb } from '../src/db/client.js';
import { initializeMongoDatabase } from '../src/db/mongo.js';
import { fixtureTarget } from '../seed/tierAcceptance.js';
import { seedBillingAcceptance } from '../seed/billingAcceptance.js';
const db = createDb(fixtureTarget());
try {
  await db.$connect();
  await initializeMongoDatabase(db);
  console.log(JSON.stringify(await seedBillingAcceptance(db), null, 2));
} catch {
  console.error(
    'Billing fixture creation failed. Use a separate explicitly selected _test database, development/test mode and unclaimed fixture identifiers. No reset/deletion is performed.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
