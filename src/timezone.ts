import { z } from 'zod';

export const timeZoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    if (value !== 'UTC' && !/^[A-Za-z_]+\/[A-Za-z0-9_+/-]+$/.test(value)) return false;
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  }, 'Use a valid IANA timezone, for example Asia/Qatar or America/New_York.');
