import { z } from 'zod';
import type { Agreement, Coverage, Grant } from './store.js';

export const billingCurrency = z
  .string()
  .transform((value) => value.toUpperCase())
  .refine(
    (value) => Intl.supportedValuesOf('currency').includes(value),
    'Use a supported ISO currency.',
  );
export function billingMinor(value: string, currency: string) {
  billingCurrency.parse(currency);
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error('INVALID_BILLING_AMOUNT');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > digits) throw new Error('INVALID_BILLING_PRECISION');
  const amount =
    BigInt(whole!) * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, '0') || '0');
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error('INVALID_BILLING_AMOUNT');
  return Number(amount);
}
export function billingMoney(amount: number, currency: string, lang = 'en') {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  return new Intl.NumberFormat(lang, { style: 'currency', currency }).format(amount / 10 ** digits);
}
export function billingDecimal(amount: number, currency: string) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  const scale = 10n ** BigInt(digits),
    value = BigInt(amount);
  return `${value / scale}${digits ? '.' + String(value % scale).padStart(digits, '0') : ''}`;
}
export function coverageEnd(start: Date, interval: 'MONTHLY' | 'ANNUAL') {
  const end = new Date(start),
    day = start.getUTCDate();
  const last =
    day === new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(start.getUTCMonth() + (interval === 'ANNUAL' ? 12 : 1));
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(last ? lastDay : Math.min(day, lastDay));
  return end;
}
export type ServiceStatus =
  | 'LEGACY'
  | 'UNPAID'
  | 'PAID'
  | 'GRACE'
  | 'CANCELLATION_SCHEDULED'
  | 'CANCELED'
  | 'SUSPENDED'
  | 'COMPLIMENTARY'
  | 'OVERRIDE'
  | 'SCHEDULED';
export interface Entitlement {
  available: boolean;
  status: ServiceStatus;
  paidThrough: Date | null;
  graceDeadline: Date | null;
  expiresAt: Date | null;
  enforced: boolean;
}
export function evaluateEntitlement(
  enforced: boolean,
  agreement: Agreement | null,
  periods: Coverage[],
  grants: Grant[],
  now = new Date(),
): Entitlement {
  const result: Entitlement = {
    available: false,
    status: 'UNPAID',
    paidThrough: null,
    graceDeadline: null,
    expiresAt: null,
    enforced,
  };
  if (!enforced) return { ...result, available: true, status: 'LEGACY' };
  const sorted = periods
    .filter((p) => p.active)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const merged: { start: Date; end: Date }[] = [];
  for (const period of sorted) {
    const last = merged.at(-1);
    if (last && period.startsAt <= last.end) {
      if (period.endsAt > last.end) last.end = period.endsAt;
    } else merged.push({ start: period.startsAt, end: period.endsAt });
  }
  const current = merged.find((p) => p.start <= now && p.end > now);
  const previous = merged.filter((p) => p.end <= now).at(-1);
  const through = current?.end ?? previous?.end ?? null;
  result.paidThrough = through;
  result.graceDeadline =
    through && agreement && !agreement.cancelAtPeriodEnd
      ? new Date(through.getTime() + agreement.graceDays * 86400000)
      : null;
  const grant = grants
    .filter((g) => g.startsAt <= now && g.expiresAt > now)
    .sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())[0];
  if (grant) return { ...result, available: true, status: grant.kind, expiresAt: grant.expiresAt };
  if (current)
    return {
      ...result,
      available: true,
      status: agreement?.cancelAtPeriodEnd ? 'CANCELLATION_SCHEDULED' : 'PAID',
      expiresAt: current.end,
    };
  if (result.graceDeadline && now < result.graceDeadline)
    return { ...result, available: true, status: 'GRACE', expiresAt: result.graceDeadline };
  return {
    ...result,
    status: through
      ? agreement?.cancelAtPeriodEnd
        ? 'CANCELED'
        : 'SUSPENDED'
      : merged.length
        ? 'SCHEDULED'
        : 'UNPAID',
  };
}
