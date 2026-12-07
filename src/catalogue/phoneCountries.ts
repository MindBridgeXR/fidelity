import { z } from 'zod';

/** Single source of truth for enrollment's supported calling codes. */
export const phoneCountries = [
  { iso: 'QA', dialCode: '+974', nameKey: 'countryQatar', example: '55123456' },
  { iso: 'TN', dialCode: '+216', nameKey: 'countryTunisia', example: '20123456' },
  { iso: 'DZ', dialCode: '+213', nameKey: 'countryAlgeria', example: '0550123456' },
] as const;

export const callingCodeSchema = z
  .string()
  .trim()
  .refine((value) => phoneCountries.some((country) => country.dialCode === value));
export const countryForCode = (code: string) =>
  phoneCountries.find((country) => country.dialCode === code);
export const defaultPhoneCountry = (iso: string) =>
  phoneCountries.find((country) => country.iso === iso) ?? phoneCountries[0];
