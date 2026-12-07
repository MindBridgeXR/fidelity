import { z } from 'zod';
import type { Config } from '../config.js';
export type VerifyProblem =
  | 'UNAVAILABLE'
  | 'COUNTRY'
  | 'TRIAL'
  | 'DESTINATION'
  | 'THROTTLED'
  | 'EXPIRED'
  | 'ATTEMPTS'
  | 'UNKNOWN'
  | 'INCORRECT'
  | 'BUSY'
  | 'SEND_LIMIT'
  | 'CONFIGURATION';
export class VerifyError extends Error {
  constructor(readonly problem: VerifyProblem) {
    super(`VERIFY_${problem}`);
  }
}
export interface VerificationProvider {
  readonly key: string;
  send(phone: string, locale: 'en' | 'ar'): Promise<{ sid: string; createdAt: Date }>;
  check(sid: string, phone: string, code: string): Promise<'approved' | 'incorrect'>;
}
const sid = z.string().regex(/^VE[0-9a-fA-F]{32}$/);
const responseSchema = z.object({
  sid,
  service_sid: z.string(),
  account_sid: z.string(),
  to: z.string(),
  channel: z.literal('sms'),
  status: z.string(),
  date_created: z.string().optional(),
});
export function createTwilioVerify(
  config: Config,
  transport: typeof fetch = fetch,
): VerificationProvider | null {
  const {
    TWILIO_ACCOUNT_SID: account,
    TWILIO_AUTH_TOKEN: token,
    TWILIO_VERIFY_SERVICE_SID: service,
  } = config;
  if (
    !account ||
    !token ||
    !service ||
    !/^AC[0-9a-fA-F]{32}$/.test(account) ||
    !/^VA[0-9a-fA-F]{32}$/.test(service)
  )
    return null;
  const request = async (path: string, body?: URLSearchParams) => {
    if (config.NODE_ENV === 'test') throw new VerifyError('UNAVAILABLE');
    let response: Response;
    try {
      response = await transport(`https://verify.twilio.com/v2/Services/${service}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: `Basic ${Buffer.from(`${account}:${token}`).toString('base64')}`,
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new VerifyError('UNKNOWN');
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new VerifyError('UNKNOWN');
    }
    if (!response.ok) {
      const code = z.object({ code: z.number() }).safeParse(data),
        n = code.success ? code.data.code : 0;
      if (n === 21608) throw new VerifyError('TRIAL');
      if ([21408, 60410, 60412, 60238].includes(n)) throw new VerifyError('COUNTRY');
      if ([60205, 60223, 60006, 60008, 21211, 21610].includes(n))
        throw new VerifyError('DESTINATION');
      if (n === 60202) throw new VerifyError('ATTEMPTS');
      if (n === 60203) throw new VerifyError('SEND_LIMIT');
      if (response.status === 429 || [60207, 60212, 60245].includes(n))
        throw new VerifyError('THROTTLED');
      if (response.status === 404 && path === '/VerificationCheck')
        throw new VerifyError('EXPIRED');
      if (response.status === 401 || response.status === 403 || n === 60217)
        throw new VerifyError('CONFIGURATION');
      throw new VerifyError(response.status >= 500 ? 'UNKNOWN' : 'UNAVAILABLE');
    }
    return data;
  };
  let configured = false;
  const parsed = (data: unknown, phone: string) => {
    const v = responseSchema.safeParse(data);
    if (
      !v.success ||
      v.data.service_sid !== service ||
      v.data.account_sid !== account ||
      v.data.to !== phone
    )
      throw new VerifyError('UNKNOWN');
    return v.data;
  };
  return {
    key: `twilio:${account}:${service}`,
    async send(phone, locale) {
      if (!configured) {
        const settings = z
          .object({
            sid: z.literal(service),
            account_sid: z.literal(account),
            code_length: z.literal(6),
          })
          .safeParse(await request(''));
        if (!settings.success) throw new VerifyError('CONFIGURATION');
        configured = true;
      }
      const v = parsed(
        await request(
          '/Verifications',
          new URLSearchParams({ To: phone, Channel: 'sms', Locale: locale, RiskCheck: 'enable' }),
        ),
        phone,
      );
      if (v.status !== 'pending' || !v.date_created || !Number.isFinite(Date.parse(v.date_created)))
        throw new VerifyError('UNKNOWN');
      return { sid: v.sid, createdAt: new Date(v.date_created) };
    },
    async check(verificationSid, phone, code) {
      sid.parse(verificationSid);
      const v = parsed(
        await request(
          '/VerificationCheck',
          new URLSearchParams({ VerificationSid: verificationSid, Code: code }),
        ),
        phone,
      );
      if (v.sid !== verificationSid) throw new VerifyError('UNKNOWN');
      if (v.status === 'approved') return 'approved';
      if (v.status === 'pending') return 'incorrect';
      if (['expired', 'canceled', 'deleted'].includes(v.status)) throw new VerifyError('EXPIRED');
      if (v.status === 'max_attempts_reached') throw new VerifyError('ATTEMPTS');
      throw new VerifyError('UNKNOWN');
    },
  };
}
