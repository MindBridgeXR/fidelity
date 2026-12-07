import 'dotenv/config';
import { initDatabase } from '../db/mongo.js';
import { resolveMongoUri } from '../db/target.js';

try {
  await initDatabase(resolveMongoUri());
  console.info('MongoDB collections and indexes are initialized.');
} catch {
  console.error('MongoDB initialization failed. Check MONGODB_URI and replica-set readiness.');
  process.exitCode = 1;
}
