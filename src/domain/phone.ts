import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/max';
import { z } from 'zod';

export const countrySchema = z.string().length(2).refine(isSupportedCountry);

export function normalizePhone(input: string, defaultCountry: string): string | null {
  const country = countrySchema.parse(defaultCountry) as CountryCode;
  const value = z.string().trim().min(1).max(40).safeParse(input);
  if (!value.success) return null;
  const phone = parsePhoneNumberFromString(value.data, { defaultCountry: country, extract: false });
  if (!phone || !phone.isValid() || phone.ext) return null;
  return phone.number;
}
