import { z } from 'zod';
import { countrySchema } from '../src/domain/phone.js';
import { publishedTiersSchema as tiersSchema } from '../src/commerce/tiers.js';
import { iconSvgSchema } from '../src/render/defaultIcon.js';
import { timeZoneSchema } from '../src/timezone.js';
import { cardThemeSchema, stampIconSchema } from '../src/cards/themes.js';

export const restaurantSeedSchema = z
  .object({
    slug: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().trim().min(1).max(120),
    logoUrl: z
      .string()
      .url()
      .refine((url) => url.startsWith('https://'))
      .nullish(),
    brandColor: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .default('#B71C1C'),
    stampCount: z.number().int().min(1).max(24).default(8),
    defaultCountry: countrySchema.default('QA'),
    timeZone: timeZoneSchema.default('UTC'),
    cooldownSeconds: z.number().int().min(0).max(86400).default(10),
    iconSvg: iconSvgSchema.nullish(),
    programName: z.string().trim().min(1).max(120).nullish(),
    cardTagline: z.string().trim().max(160).nullish(),
    cardTheme: cardThemeSchema.default('classic'),
    stampIcon: stampIconSchema.default('cup'),
    tiers: tiersSchema.default([
      { name: 'Bronze', minPoints: 0, discountPct: 15, color: '#C62828' },
    ]),
    staff: z
      .array(
        z.object({
          email: z
            .string()
            .trim()
            .email()
            .transform((email) => email.toLowerCase()),
          name: z.string().trim().min(1).max(120),
          role: z.enum(['MERCHANT']).optional(),
          password: z
            .string()
            .min(8)
            .refine((password) => Buffer.byteLength(password) <= 72),
        }),
      )
      .default([]),
  })
  .superRefine((data, ctx) => {
    if (data.stampIcon === 'custom' && !data.iconSvg)
      ctx.addIssue({
        code: 'custom',
        path: ['stampIcon'],
        message: 'A custom stamp icon requires iconSvg.',
      });
    if (new Set(data.staff.map((user) => user.email)).size !== data.staff.length) {
      ctx.addIssue({ code: 'custom', message: 'Staff emails must be unique.' });
    }
  });
