import { z } from 'zod';
import type { Config } from '../config.js';
import {
  maskedVerificationDestination,
  newVerificationTrace,
  verificationFailure,
  type VerificationTrace,
  type VerificationFailure,
  type VerificationDiagnostics,
} from './diagnostics.js';
export type VerifyProblem =
  | 'UNAVAILABLE'
  | 'COUNTRY'
  | 'FRAUD_BLOCK'
  | 'TRIAL'
  | 'ACCOUNT_RESTRICTION'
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
  constructor(
    readonly problem: VerifyProblem,
    readonly diagnostic?: VerificationFailure,
  ) {
    super(`VERIFY_${problem}`);
  }
}
export interface VerificationProvider {
  readonly key: string;
  send(
    phone: string,
    locale: 'en' | 'ar',
    trace?: VerificationTrace,
  ): Promise<{ sid: string; createdAt: Date }>;
  check(
    sid: string,
    phone: string,
    code: string,
    trace?: VerificationTrace,
  ): Promise<'approved' | 'incorrect'>;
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
  diagnostics: VerificationDiagnostics = () => {},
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
  const request = async (
    path: string,
    phone: string,
    trace: VerificationTrace,
    body?: URLSearchParams,
  ) => {
    trace = verificationFailure(trace);
    const action: 'service_settings' | 'send' | 'check' =
      path === '' ? 'service_settings' : path === '/Verifications' ? 'send' : 'check';
    const base = {
      event: 'otp_verification' as const,
      action,
      ...trace,
      ...maskedVerificationDestination(phone),
    };
    if (config.NODE_ENV === 'test') {
      diagnostics({ ...base, stage: 'local_rejected', category: 'TEST_MODE' });
      throw new VerifyError('UNAVAILABLE', trace);
    }
    diagnostics({ ...base, stage: 'provider_request_started' });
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
      diagnostics({ ...base, stage: 'provider_network_error', category: 'TIMEOUT_OR_NETWORK' });
      throw new VerifyError('UNKNOWN', trace);
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      diagnostics({
        ...base,
        stage: 'provider_response',
        httpStatus: response.status,
        category: 'INVALID_JSON',
      });
      throw new VerifyError('UNKNOWN', { ...trace, httpStatus: response.status });
    }
    const numericCode = z.object({ code: z.number().int().positive() }).safeParse(data);
    const returnedSid = z.object({ sid }).safeParse(data);
    const diagnostic: VerificationFailure = {
      ...trace,
      httpStatus: response.status,
      ...(numericCode.success ? { twilioCode: numericCode.data.code } : {}),
      ...(returnedSid.success ? { verificationSid: returnedSid.data.sid } : {}),
    };
    diagnostics({ ...base, ...diagnostic, stage: 'provider_response' });
    if (!response.ok) {
      const n = diagnostic.twilioCode ?? 0;
      if (n === 21608) throw new VerifyError('ACCOUNT_RESTRICTION', diagnostic);
      if (n === 60410) throw new VerifyError('FRAUD_BLOCK', diagnostic);
      if ([21408, 60412, 60238].includes(n)) throw new VerifyError('COUNTRY', diagnostic);
      if ([60205, 60223, 60006, 60008, 21211, 21610].includes(n))
        throw new VerifyError('DESTINATION', diagnostic);
      if (n === 60202) throw new VerifyError('ATTEMPTS', diagnostic);
      if (n === 60203) throw new VerifyError('SEND_LIMIT', diagnostic);
      if (response.status === 429 || [60207, 60212, 60245].includes(n))
        throw new VerifyError('THROTTLED', diagnostic);
      if (response.status === 404 && path === '/VerificationCheck')
        throw new VerifyError('EXPIRED', diagnostic);
      if (response.status === 401 || response.status === 403 || n === 60217)
        throw new VerifyError('CONFIGURATION', diagnostic);
      throw new VerifyError(response.status >= 500 ? 'UNKNOWN' : 'UNAVAILABLE', diagnostic);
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
    async send(phone, locale, trace = newVerificationTrace()) {
      if (!configured) {
        const settings = z
          .object({
            sid: z.literal(service),
            account_sid: z.literal(account),
            code_length: z.literal(6),
          })
          .safeParse(await request('', phone, trace));
        if (!settings.success) throw new VerifyError('CONFIGURATION');
        configured = true;
      }
      const v = parsed(
        await request(
          '/Verifications',
          phone,
          trace,
          new URLSearchParams({ To: phone, Channel: 'sms', Locale: locale, RiskCheck: 'enable' }),
        ),
        phone,
      );
      if (v.status !== 'pending' || !v.date_created || !Number.isFinite(Date.parse(v.date_created)))
        throw new VerifyError('UNKNOWN');
      return { sid: v.sid, createdAt: new Date(v.date_created) };
    },
    async check(verificationSid, phone, code, trace = newVerificationTrace()) {
      sid.parse(verificationSid);
      const v = parsed(
        await request(
          '/VerificationCheck',
          phone,
          trace,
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
