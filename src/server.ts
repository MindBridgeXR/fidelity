import 'dotenv/config';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { initializeMongoDatabase } from './db/mongo.js';
import { DatabaseConfigurationError } from './db/target.js';

async function main() {
  const config = loadConfig();
  const db = createDb(config.MONGODB_URI);
  const app = await buildApp({ config, db });
  const shutdown = async () => {
    // Drain active wallet work before disconnecting its database client.
    try {
      await app.close();
    } finally {
      await db.$disconnect();
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await db.$connect();
    await initializeMongoDatabase(db);
    await app.listen({ port: config.PORT, host: config.HOST });
  } catch (error) {
    await shutdown();
    throw error;
  }
}

main().catch((error: unknown) => {
  if (error instanceof DatabaseConfigurationError) console.error(error.message);
  console.error(
    'Startup failed. Check environment settings, the database connection, and the listening port.',
  );
  process.exitCode = 1;
});
