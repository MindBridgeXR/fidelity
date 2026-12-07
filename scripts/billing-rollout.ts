import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createDb } from '../src/db/client.js';
import { resolveMongoUri } from '../src/db/target.js';
import { applyRollout, rolloutReport } from '../src/billing/service.js';
import { initializeMongoDatabase } from '../src/db/mongo.js';
const args = process.argv.slice(2);
if (
  args.some(
    (arg) =>
      !['--apply', '--dry-run'].includes(arg) &&
      !arg.startsWith('--file=') &&
      !arg.startsWith('--confirm-database='),
  )
)
  throw new Error('Unsupported rollout argument.');
const apply = args.includes('--apply');
if (apply && args.includes('--dry-run')) throw new Error('Choose dry run or apply.');
const uri = resolveMongoUri(),
  database = decodeURIComponent(new URL(uri).pathname.slice(1));
if (apply && !args.includes(`--confirm-database=${database}`))
  throw new Error('Apply requires --confirm-database=<exact database name>.');
const db = createDb(uri);
try {
  await db.$connect();
  if (!apply)
    console.log(JSON.stringify({ mode: 'dry-run', merchants: await rolloutReport(db) }, null, 2));
  else {
    const file = args.find((arg) => arg.startsWith('--file='))?.slice(7);
    if (!file) throw new Error('Apply requires a reviewed JSON file.');
    const input = z
      .object({
        actorId: z.string().uuid(),
        merchantId: z.string().uuid(),
        assignment: z.unknown().optional(),
        payment: z.unknown().optional(),
        grant: z.unknown().optional(),
      })
      .strict()
      .parse(JSON.parse(await readFile(file, 'utf8')));
    await initializeMongoDatabase(db);
    console.log(
      JSON.stringify({
        mode: 'apply',
        merchantId: input.merchantId,
        ...(await applyRollout(
          db,
          input.actorId,
          input.merchantId,
          input,
          z.coerce.number().int().min(0).max(90).default(7).parse(process.env.BILLING_GRACE_DAYS),
        )),
      }),
    );
  }
} catch {
  console.error(
    'Rollout failed. Verify the database confirmation, reviewed JSON, super-admin identity, price, dates and coverage. No payment provider is used.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
