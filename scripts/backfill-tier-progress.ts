import 'dotenv/config';
import { createDb } from '../src/db/client.js';
import { resolveMongoUri } from '../src/db/target.js';
import { backfillTierProgress } from '../src/db/tierBackfill.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
if (apply && args.includes('--dry-run')) throw new Error('Choose --dry-run or --apply.');
const uri = resolveMongoUri();
const database = decodeURIComponent(new URL(uri).pathname.slice(1));
if (apply && !args.includes(`--confirm-database=${database}`))
  throw new Error('Apply requires --confirm-database=<exact database name>.');
const restaurantId = args
  .find((arg) => arg.startsWith('--restaurant='))
  ?.slice('--restaurant='.length);
const db = createDb(uri);
try {
  await db.$connect();
  console.log(
    JSON.stringify(
      await backfillTierProgress(db, { apply, restaurantId }),
      (_, value) => (typeof value === 'bigint' ? value.toString() : value),
      2,
    ),
  );
} finally {
  await db.$disconnect();
}
