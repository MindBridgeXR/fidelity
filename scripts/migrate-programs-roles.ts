import 'dotenv/config';
import { z } from 'zod';
import { createDb } from '../src/db/client.js';
import { resolveMongoUri } from '../src/db/target.js';
import { transitionReport, applyTransition } from '../src/programs/migration.js';
import { initializeMongoDatabase } from '../src/db/mongo.js';
const args = process.argv.slice(2);
if (
  args.some(
    (a) =>
      a !== '--dry-run' &&
      a !== '--apply' &&
      !a.startsWith('--actor=') &&
      !a.startsWith('--confirm-database='),
  )
)
  throw new Error('Unsupported argument');
if (args.includes('--apply') && args.includes('--dry-run'))
  throw new Error('Choose dry run or apply');
const uri = resolveMongoUri(),
  name = decodeURIComponent(new URL(uri).pathname.slice(1)),
  apply = args.includes('--apply');
if (apply && !args.includes(`--confirm-database=${name}`))
  throw new Error('Apply requires --confirm-database=<exact database name>');
const db = createDb(uri);
try {
  await db.$connect();
  const report = await transitionReport(db);
  if (!apply) console.log(JSON.stringify({ mode: 'dry-run', ...report }, null, 2));
  else {
    const actorId = z
      .string()
      .uuid()
      .parse(args.find((a) => a.startsWith('--actor='))?.slice(8));
    if (report.issues)
      throw new Error('Resolve reported account, invitation and rule issues first');
    await initializeMongoDatabase(db);
    console.log(JSON.stringify({ mode: 'apply', ...(await applyTransition(db, actorId)) }));
  }
} catch {
  console.error(
    'Transition failed. Run --dry-run, resolve reported issues, and verify the enabled master actor and exact database confirmation. No credentials are printed.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
