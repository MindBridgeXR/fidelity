import { z } from 'zod';
import { timeZoneSchema } from '../timezone.js';

export const currencySchema = z.enum(['QAR', 'TND', 'DZD']);
export const emailSchema = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((s) => s.toLowerCase());
export const passwordSchema = z
  .string()
  .min(12)
  .refine((s) => Buffer.byteLength(s) <= 72);
export const merchantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z
      .string()
      .max(80)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    defaultCountry: z.enum(['QA', 'TN', 'DZ']),
    currency: currencySchema,
    timeZone: timeZoneSchema,
  })
  .strict();
export const invitationSchema = z
  .object({
    email: emailSchema,
    name: z.string().trim().min(1).max(120),
    role: z.enum(['MERCHANT']),
  })
  .strict();
export const menuSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    currency: currencySchema,
    items: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            name: z.string().trim().min(1).max(120),
            category: z.string().trim().min(1).max(80),
            variant: z.string().trim().max(80),
            price: z.string().regex(/^\d{1,8}(?:\.\d{1,3})?$/),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .refine((v) => {
    const ids = v.items.flatMap((i) => (i.id ? [i.id] : []));
    return new Set(ids).size === ids.length;
  });
export const basketSchema = z
  .array(
    z
      .object({
        menuItemId: z.string().uuid(),
        quantity: z.number().int().min(1).max(50),
      })
      .strict(),
  )
  .min(1)
  .max(50)
  .refine((lines) => new Set(lines.map((l) => l.menuItemId)).size === lines.length)
  .refine((lines) => lines.reduce((n, l) => n + l.quantity, 0) <= 50);

export function minorUnits(price: string, currency: z.infer<typeof currencySchema>): number {
  if (!/^\d+(?:\.\d+)?$/.test(price)) throw new Error('INVALID_PRICE');
  const digits = currency === 'TND' ? 3 : 2;
  const [whole, fraction = ''] = price.split('.');
  if (!/^\d+$/.test(whole!) || !/^\d*$/.test(fraction) || fraction.length > digits)
    throw new Error('INVALID_PRICE');
  const amount = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 10000000)
    throw new Error('INVALID_PRICE');
  return amount;
}

export function money(amount: number, currency: string, lang = 'en'): string {
  return new Intl.NumberFormat(lang, { style: 'currency', currency }).format(
    amount / (currency === 'TND' ? 1000 : 100),
  );
}
