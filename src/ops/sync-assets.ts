import 'dotenv/config';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createDb } from '../db/client.js';
import { loadConfig } from '../config.js';
import { createAssetStore, type AssetKind } from '../render/assetStore.js';

const config = loadConfig();
const db = createDb(config.MONGODB_URI);
try {
  const store = createAssetStore(config.STRIP_CACHE_DIR, db);
  let copied = 0;
  for (const kind of ['strip', 'logo'] as AssetKind[]) {
    const directory =
      kind === 'logo' ? join(config.STRIP_CACHE_DIR, 'logos') : config.STRIP_CACHE_DIR;
    const files = await readdir(directory).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.png$/.test(file)) continue;
      const bytes = await readFile(join(directory, file));
      if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
        throw new Error('INVALID_CACHED_IMAGE');
      await store.write(kind, file.slice(0, -4), bytes);
      copied++;
    }
  }
  let missingLogos = 0;
  const logos = await db.restaurantAsset.findMany({ select: { storageKey: true } });
  for (const logo of logos) if (!(await store.read('logo', logo.storageKey))) missingLogos++;
  console.info(JSON.stringify({ assetsProcessed: copied, missingLogos }));
  if (missingLogos) process.exitCode = 1;
} catch {
  console.error(
    'Asset synchronization failed. Check the selected database, migration status and local asset directory.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
