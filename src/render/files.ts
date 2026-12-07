import { randomUUID } from 'node:crypto';
import { link, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Publish complete immutable assets; a concurrent publisher reuses the winner. */
export async function publishAsset(
  directory: string,
  filename: string,
  bytes: Buffer,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `${filename}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    try {
      await link(temporary, join(directory, filename));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
