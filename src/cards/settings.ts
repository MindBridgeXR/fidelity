import { z } from 'zod';
import { publishedTiersSchema } from '../commerce/tiers.js';
import { tierSchema } from '../domain/loyalty.js';
import { cardThemeSchema, stampIconSchema } from './themes.js';

export const logoChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('keep') }).strict(),
  z.object({ action: z.literal('remove') }).strict(),
  z.object({ action: z.literal('replace'), assetId: z.string().uuid() }).strict(),
]);
const designerTier = tierSchema
  .extend({
    minPoints: z.number().int().min(0).max(1000000),
    color: tierSchema.shape.color.transform((value) => value.toUpperCase()),
  })
  .strict();

export const cardSettingsSchema = z
  .object({
    revision: z.number().int().min(0).max(2147483647),
    programName: z.string().trim().min(1).max(120),
    cardTagline: z.string().trim().max(160),
    cardBackgroundColor: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .transform((value) => value.toUpperCase())
      .optional(),
    cardAccentColor: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .transform((value) => value.toUpperCase())
      .optional(),
    hero: logoChangeSchema.optional(),
    cardTheme: cardThemeSchema,
    stampIcon: stampIconSchema,
    stampCount: z.number().int().min(1).max(24),
    tiers: z
      .array(designerTier)
      .min(1)
      .max(8)
      .superRefine((value, ctx) => {
        const result = publishedTiersSchema.safeParse(value);
        if (!result.success) for (const issue of result.error.issues) ctx.addIssue(issue);
      }),
    logo: logoChangeSchema,
  })
  .strict()
  .superRefine((settings, context) => {
    const first = settings.tiers[0];
    if (first && (first.minPoints !== 0 || first.discountPct !== 15))
      context.addIssue({
        code: 'custom',
        path: ['tiers', 0],
        message: 'A starting tier at zero purchases with 15% discount is required.',
      });
    const names = new Set<string>();
    settings.tiers.forEach((tier, index) => {
      const name = tier.name.normalize('NFKC').toLowerCase();
      if (names.has(name))
        context.addIssue({
          code: 'custom',
          path: ['tiers', index, 'name'],
          message: 'Level names must be unique.',
        });
      names.add(name);
      const previous = settings.tiers[index - 1];
      if (previous && tier.minPoints <= previous.minPoints)
        context.addIssue({
          code: 'custom',
          path: ['tiers', index, 'minPoints'],
          message: 'Thresholds must increase.',
        });
      if (previous && tier.discountPct <= previous.discountPct)
        context.addIssue({
          code: 'custom',
          path: ['tiers', index, 'discountPct'],
          message: 'Discounts must strictly increase.',
        });
    });
  });
export type CardSettings = z.infer<typeof cardSettingsSchema>;
export const designerPreviewSchema = z
  .object({ settings: cardSettingsSchema, points: z.number().int().min(0).max(1000000) })
  .strict();
