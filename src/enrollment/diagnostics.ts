import { randomUUID } from 'node:crypto';
import { phoneCountries } from '../catalogue/phoneCountries.js';

export interface VerificationTrace {
  correlationId: string;
}
export interface VerificationFailure extends VerificationTrace {
  httpStatus?: number;
  twilioCode?: number;
  verificationSid?: string;
}
export interface VerificationDiagnostic extends VerificationTrace {
  event: 'otp_verification';
  stage:
    | 'local_rejected'
    | 'local_skipped'
    | 'mock_provider_invoked'
    | 'operation_failed'
    | 'provider_request_started'
    | 'provider_response'
    | 'provider_network_error';
  action: 'send' | 'check' | 'service_settings';
  category?: string;
  destination: string;
  country: string;
  httpStatus?: number;
  twilioCode?: number;
  verificationSid?: string;
}
export type VerificationDiagnostics = (event: VerificationDiagnostic) => void;
export const newVerificationTrace = (): VerificationTrace => ({ correlationId: randomUUID() });
/** Whitelist fields; never spread a caller's operation context into a log/error. */
export function verificationFailure(
  trace: VerificationTrace,
  data?: Partial<VerificationFailure>,
): VerificationFailure {
  return {
    correlationId: trace.correlationId,
    ...(Number.isInteger(data?.httpStatus) ? { httpStatus: data!.httpStatus } : {}),
    ...(Number.isInteger(data?.twilioCode) ? { twilioCode: data!.twilioCode } : {}),
    ...(data?.verificationSid && /^VE[0-9a-f]{32}$/i.test(data.verificationSid)
      ? { verificationSid: data.verificationSid }
      : {}),
  };
}
export function maskedVerificationDestination(phone?: string) {
  if (!phone || !/^\+[1-9][0-9]{6,14}$/.test(phone))
    return { destination: 'unavailable', country: 'unknown' };
  const country = phoneCountries.find((c) => phone.startsWith(c.dialCode));
  return {
    destination: `${country?.dialCode ?? ''} •••• ${phone.slice(-2)}`,
    country: country?.iso ?? 'unknown',
  };
}
