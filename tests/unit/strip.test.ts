import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { cacheStrip, renderStrip, type StripInput } from '../../src/render/strip.js';
import { iconSvgSchema } from '../../src/render/defaultIcon.js';

const input: StripInput = {
  stampCount: 8,
  filled: 2,
  filledColor: '#FFFFFF',
  emptyColor: '#AA7777',
  bgColor: '#C62828',
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('stamp strip renderer', () => {
  it.each([1, 6, 7, 8, 24])('renders a high-resolution PNG for %i stamps', async (stampCount) => {
    const png = await renderStrip({ ...input, stampCount, filled: stampCount });
    expect(await sharp(png).metadata()).toMatchObject({ format: 'png', width: 1125, height: 432 });
  });
  it('produces different images for empty, partial and completed cards', async () => {
    const buffers = await Promise.all([0, 2, 8].map((filled) => renderStrip({ ...input, filled })));
    expect(buffers[0]?.equals(buffers[1]!)).toBe(false);
    expect(buffers[1]?.equals(buffers[2]!)).toBe(false);
  });
  it('supports a custom SVG silhouette', async () => {
    const png = await renderStrip({
      ...input,
      iconSvg:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="white"/></svg>',
    });
    expect(png.equals(await renderStrip(input))).toBe(false);
  });
  it('reuses disk cache across invocations, with stable keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fidelity-strip-'));
    directories.push(dir);
    const first = await cacheStrip(input, dir);
    const before = await stat(join(dir, `${first.hash}.png`));
    const second = await cacheStrip({ ...input, filledColor: '#ffffff' }, dir);
    expect(second.hash).toBe(first.hash);
    expect(second.buffer.equals(first.buffer)).toBe(true);
    expect((await stat(join(dir, `${first.hash}.png`))).mtimeMs).toBe(before.mtimeMs);
    expect((await cacheStrip({ ...input, filled: 3 }, dir)).hash).not.toBe(first.hash);
    expect((await cacheStrip({ ...input, bgColor: '#222222' }, dir)).hash).not.toBe(first.hash);
  });
  it('publishes one complete image during concurrent generation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fidelity-strip-race-'));
    directories.push(dir);
    const results = await Promise.all(Array.from({ length: 5 }, () => cacheStrip(input, dir)));
    const result = results[0]!;
    expect(await readdir(dir)).toEqual([`${result.hash}.png`]);
    expect((await readFile(join(dir, `${result.hash}.png`))).equals(result.buffer)).toBe(true);
  });
  it('rejects invalid colors, excessive fill and external SVG content', async () => {
    await expect(renderStrip({ ...input, filled: 9 })).rejects.toThrow();
    await expect(renderStrip({ ...input, bgColor: 'red" onload="bad' })).rejects.toThrow();
    for (const svg of [
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///secret"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path style="fill:url(https://bad)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="bad"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>',
    ])
      expect(iconSvgSchema.safeParse(svg).success).toBe(false);
  });
});
