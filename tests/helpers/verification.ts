import { randomInt, randomBytes } from 'node:crypto';
import {
  VerifyError,
  type VerificationProvider,
  type VerifyProblem,
} from '../../src/enrollment/provider.js';
/** Test-only provider. No real client or transport is involved. */
export class FakeVerificationProvider implements VerificationProvider {
  readonly key = 'test-provider';
  sends = 0;
  checks = 0;
  outcome: 'approved' | 'incorrect' = 'approved';
  sendError?: VerifyProblem;
  checkError?: VerifyProblem;
  sameSid = false;
  private sequence = 0;
  private prefix = randomBytes(12).toString('hex');
  private previous?: { sid: string; createdAt: Date };
  delaySend?: () => Promise<void>;
  delayCheck?: () => Promise<void>;
  lastLocale?: string;
  async send(_phone: string, locale: 'en' | 'ar') {
    this.sends++;
    this.lastLocale = locale;
    await this.delaySend?.();
    if (this.sendError) throw new VerifyError(this.sendError);
    if (this.sameSid && this.previous) return this.previous;
    return (this.previous = {
      sid: `VE${this.prefix}${(++this.sequence).toString(16).padStart(8, '0')}`,
      createdAt: new Date(),
    });
  }
  async check() {
    this.checks++;
    await this.delayCheck?.();
    if (this.checkError) throw new VerifyError(this.checkError);
    return this.outcome;
  }
}
export const syntheticCode = () => String(randomInt(100000, 1000000));
