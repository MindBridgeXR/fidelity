import { z } from 'zod';
import { verificationProblem } from './verificationMessages.js';
import type { VerifyProblem } from './provider.js';

export interface VerificationNotice {
  problem: VerifyProblem;
  correlationId?: string;
}
const noticeSchema = z
  .object({
    slug: z.string(),
    session: z.string(),
    expiresAt: z.number().int(),
    problem: z.string(),
    correlationId: z.string().uuid().optional(),
  })
  .strict();

/** Caller must first verify the cookie signature. Browser query parameters are never trusted. */
export function readVerificationNotice(
  value: string | null | undefined,
  slug: string,
  session: string,
  now = Date.now(),
): VerificationNotice | undefined {
  if (!value) return;
  try {
    const n = noticeSchema.parse(JSON.parse(value)),
      problem = verificationProblem(n.problem);
    if (
      !problem ||
      n.slug !== slug ||
      n.session !== session ||
      n.expiresAt <= now ||
      n.expiresAt > now + 120000
    )
      return;
    return { problem, ...(n.correlationId ? { correlationId: n.correlationId } : {}) };
  } catch {
    return;
  }
}
