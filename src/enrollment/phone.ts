import {
  countryForCode,
  defaultPhoneCountry,
  phoneCountries,
} from '../catalogue/phoneCountries.js';
import { normalizePhone } from '../domain/phone.js';

export function normalizeEnrollmentPhone(
  input: string,
  code: string | undefined,
  restaurantCountry: string,
): string | null {
  const selected = code ? countryForCode(code) : defaultPhoneCountry(restaurantCountry);
  if (!selected) return null;
  const normalized = normalizePhone(input, selected.iso);
  if (!normalized) return null;
  // Full international numbers may be pasted, but must match an explicitly selected code.
  if (code) return normalized.startsWith(selected.dialCode) ? normalized : null;
  // Existing clients can omit the new field; only supported countries may enroll.
  return phoneCountries.some((country) => normalized.startsWith(country.dialCode))
    ? normalized
    : null;
}
