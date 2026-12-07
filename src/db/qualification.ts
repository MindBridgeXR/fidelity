import { cooldownRemainingSeconds } from '../domain/loyalty.js';
export function qualificationCooldown(
  lastPurchase: Date | null,
  lastVisit: Date | null | undefined,
  now: Date,
  seconds: number,
) {
  const last =
    lastPurchase && lastVisit
      ? lastPurchase > lastVisit
        ? lastPurchase
        : lastVisit
      : (lastPurchase ?? lastVisit ?? null);
  return cooldownRemainingSeconds(last, now, seconds);
}
