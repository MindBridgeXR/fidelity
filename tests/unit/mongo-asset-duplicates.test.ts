import { Collection, MongoServerError } from 'mongodb';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { createAssetStore } from '../../src/render/assetStore.js';

it('reopens a persisted wallet image cache after restart without failing on wrapped duplicate keys', async () => {
  // The driver is stubbed before any operation: no local or remote database is opened.
  const insert = vi
    .spyOn(Collection.prototype, 'insertOne')
    .mockRejectedValue(new MongoServerError({ code: 11000, message: 'Synthetic duplicate' }));
  const db = createDb('mongodb+srv://synthetic:synthetic@unit.mongodb.net/wallet_unit_test');
  const directory = await mkdtemp(join(tmpdir(), 'wallet-asset-unit-'));
  const key = 'a'.repeat(64),
    bytes = Buffer.from('synthetic cached asset bytes');
  try {
    await writeFile(join(directory, key + '.png'), bytes);
    expect(await createAssetStore(directory, db).read('strip', key)).toEqual(bytes);
    expect(await createAssetStore(directory, db).read('strip', key)).toEqual(bytes);
    expect(insert).toHaveBeenCalledTimes(2);
    await expect(
      db.storedAsset.createMany({
        data: [{ key: 'strip:' + key, content: new Uint8Array(bytes) }],
      }),
    ).rejects.toMatchObject({ code: 11000 });
  } finally {
    insert.mockRestore();
    await db.$disconnect();
    await rm(directory, { recursive: true, force: true });
  }
});

it('does not hide a genuine database failure when duplicate skipping is enabled', async () => {
  const failure = new MongoServerError({ code: 91, message: 'Synthetic database failure' });
  const insert = vi.spyOn(Collection.prototype, 'insertOne').mockRejectedValue(failure);
  const db = createDb('mongodb+srv://synthetic:synthetic@unit.mongodb.net/wallet_unit_test');
  try {
    await expect(
      db.storedAsset.createMany({
        data: [{ key: 'strip:' + 'b'.repeat(64), content: new Uint8Array([1]) }],
        skipDuplicates: true,
      }),
    ).rejects.toBe(failure);
  } finally {
    insert.mockRestore();
    await db.$disconnect();
  }
});
