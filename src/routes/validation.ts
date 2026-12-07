import { z } from 'zod';
import { languageSchema } from '../i18n/index.js';
import { callingCodeSchema } from '../catalogue/phoneCountries.js';

export const pageQuerySchema = z.object({ lang: languageSchema.optional() });
export const slugParamsSchema = z.object({
  slug: z
    .string()
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});
export const tokenParamsSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{22}$/) });
export const enrollmentSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    phone: z.string().trim().min(1).max(40),
    countryCode: callingCodeSchema.optional(),
    email: z
      .string()
      .trim()
      .max(254)
      .pipe(z.union([z.literal(''), z.string().email()]))
      .optional()
      .transform((value) => (value ? value.toLowerCase() : null)),
    csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
