import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createDb } from '../src/db/client.js';
import { resolveMongoUri } from '../src/db/target.js';
import { seedRestaurant } from './onboard.js';

const db = createDb(resolveMongoUri());
try {
  const path = process.argv[2] ?? 'seed/restaurant.example.json';
  const input: unknown = JSON.parse(await readFile(path, 'utf8'));
  const restaurant = await seedRestaurant(db, input);
  console.info(`Seed complete. Enrollment page: /join/${restaurant.slug}`);
} catch (error) {
  // Never dump the seed file or database errors (which can contain staff credentials).
  if (error instanceof z.ZodError) {
    console.error(
      'Invalid seed configuration:',
      error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  } else {
    console.error(
      'Seed failed. Check the JSON file, database connection, and staff email ownership.',
    );
  }
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
