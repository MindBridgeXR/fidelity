import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import { defaultIcon, iconSvgSchema } from './defaultIcon.js';
import { cardThemeSchema, themeDecoration } from '../cards/themes.js';
import { createAssetStore } from './assetStore.js';

const colorSchema = z.string().regex(/^#[0-9a-f]{6}$/i);
const stripInputSchema = z
  .object({
    stampCount: z.number().int().min(1).max(24),
    filled: z.number().int().min(0),
    iconSvg: iconSvgSchema.optional(),
    filledColor: colorSchema,
    emptyColor: colorSchema,
    bgColor: colorSchema,
    theme: cardThemeSchema.default('classic'),
  })
  .refine((input) => input.filled <= input.stampCount, 'Filled icons cannot exceed stamp count.');

export type StripInput = z.input<typeof stripInputSchema>;
export const stripHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const width = 1125;
const height = 432;

export async function renderStrip(input: StripInput): Promise<Buffer> {
  const options = stripInputSchema.parse(input);
  const rows = options.stampCount > 6 ? 2 : 1;
  const columns = Math.ceil(options.stampCount / rows);
  const cellWidth = (width - 96) / columns;
  const cellHeight = (height - 48) / rows;
  const size = Math.floor(Math.min(cellWidth * 0.65, cellHeight * 0.66));
  const mask = await sharp(Buffer.from(options.iconSvg ?? defaultIcon))
    .resize(size, size, { fit: 'contain', background: '#00000000' })
    .ensureAlpha()
    .png()
    .toBuffer();

  const tint = async (color: string) =>
    sharp({
      create: { width: size, height: size, channels: 4, background: color },
    })
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  const [filled, empty] = await Promise.all([tint(options.filledColor), tint(options.emptyColor)]);

  const icons = Array.from({ length: options.stampCount }, (_, index) => {
    const row = Math.floor(index / columns);
    const col = index % columns;
    const countInRow = Math.min(columns, options.stampCount - row * columns);
    const left = Math.round(
      (width - countInRow * cellWidth) / 2 + col * cellWidth + (cellWidth - size) / 2,
    );
    const top = Math.round(24 + row * cellHeight + (cellHeight - size) / 2);
    return { input: index < options.filled ? filled : empty, left, top };
  });

  const decoration = themeDecoration(options.theme, options.filledColor);
  return sharp({ create: { width, height, channels: 4, background: options.bgColor } })
    .composite([
      ...(decoration ? [{ input: Buffer.from(decoration), left: 0, top: 0 }] : []),
      ...icons,
    ])
    .png()
    .toBuffer();
}

export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function cacheStrip(
  input: StripInput,
  cacheDir: string,
  assets = createAssetStore(cacheDir),
) {
  const parsed = stripInputSchema.parse(input);
  // Explicit ordering and a renderer version make the key stable and safe to evolve.
  const normalized = {
    version: 2,
    stampCount: parsed.stampCount,
    filled: parsed.filled,
    iconSvg: parsed.iconSvg ?? defaultIcon,
    filledColor: parsed.filledColor.toUpperCase(),
    emptyColor: parsed.emptyColor.toUpperCase(),
    bgColor: parsed.bgColor.toUpperCase(),
    theme: parsed.theme,
  };
  const hash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  const cached = await assets.read('strip', hash);
  if (cached) return { hash, buffer: cached };
  const buffer = await renderStrip(parsed);
  await assets.write('strip', hash, buffer);
  return { hash, buffer };
}
