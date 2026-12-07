import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { publishAsset } from './files.js';

export type AssetKind = 'strip' | 'logo';
export interface AssetStore {
  read(kind: AssetKind, key: string): Promise<Buffer | null>;
  write(kind: AssetKind, key: string, bytes: Buffer): Promise<void>;
}

export function createAssetStore(
  directory: string,
  database?: Pick<PrismaClient, 'storedAsset'>,
): AssetStore {
  const persisted = new Set<string>();
  const pending = new Map<string, Promise<void>>();
  const assetPath = (kind: AssetKind, key: string) => {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('INVALID_ASSET_KEY');
    return {
      directory: kind === 'logo' ? join(directory, 'logos') : directory,
      filename: `${key}.png`,
    };
  };
  async function persist(kind: AssetKind, key: string, bytes: Buffer) {
    if (!database) return;
    const id = `${kind}:${key}`;
    if (persisted.has(id)) return;
    let work = pending.get(id);
    if (!work) {
      work = database.storedAsset
        .createMany({ data: [{ key: id, content: new Uint8Array(bytes) }], skipDuplicates: true })
        .then(() => {
          if (persisted.size > 2000) persisted.clear();
          persisted.add(id);
        });
      pending.set(id, work);
    }
    try {
      await work;
    } finally {
      if (pending.get(id) === work) pending.delete(id);
    }
  }
  return {
    async read(kind, key) {
      const path = assetPath(kind, key);
      try {
        const bytes = await readFile(join(path.directory, path.filename));
        await persist(kind, key, bytes);
        return bytes;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      if (!database) return null;
      const stored = await database.storedAsset.findUnique({ where: { key: `${kind}:${key}` } });
      if (!stored) return null;
      const bytes = Buffer.from(stored.content);
      persisted.add(`${kind}:${key}`);
      await publishAsset(path.directory, path.filename, bytes).catch(() => {});
      return bytes;
    },
    async write(kind, key, bytes) {
      const path = assetPath(kind, key);
      await persist(kind, key, bytes);
      if (database) await publishAsset(path.directory, path.filename, bytes).catch(() => {});
      else await publishAsset(path.directory, path.filename, bytes);
    },
  };
}
