import { it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { createTwilioVerify } from '../../src/enrollment/provider.js';
import { syntheticCode } from '../helpers/verification.js';
const account = `AC${'a'.repeat(32)}`,
  service = `VA${'b'.repeat(32)}`,
  sid = `VE${'c'.repeat(32)}`,
  phone = '+97455112233';
const environment = {
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb://localhost:27018/provider_test?replicaSet=rs0',
  TWILIO_ACCOUNT_SID: account,
  TWILIO_AUTH_TOKEN: randomBytes(24).toString('hex'),
  TWILIO_VERIFY_SERVICE_SID: service,
};
it('uses Twilio localized SMS and Check by verification SID with fraud checks enabled and no send-as-approval', async () => {
  const calls: { path: string; body: URLSearchParams }[] = [];
  const transport = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const path = new URL(String(input)).pathname,
      body = new URLSearchParams(String(init?.body ?? ''));
    calls.push({ path, body });
    const data =
      init?.method === 'GET'
        ? { sid: service, account_sid: account, code_length: 6 }
        : {
            sid,
            service_sid: service,
            account_sid: account,
            to: phone,
            channel: 'sms',
            status: path.endsWith('VerificationCheck') ? 'approved' : 'pending',
            date_created: new Date().toISOString(),
          };
    return new Response(JSON.stringify(data), { status: 200 });
  });
  const provider = createTwilioVerify(loadConfig(environment), transport as typeof fetch)!;
  const sent = await provider.send(phone, 'ar');
  expect(sent.sid).toBe(sid);
  const send = calls[1]!.body;
  expect(send.get('Locale')).toBe('ar');
  expect(send.get('Channel')).toBe('sms');
  expect(send.get('RiskCheck')).toBe('enable');
  expect(send.has('CustomCode')).toBe(false);
  expect(await provider.check(sid, phone, syntheticCode())).toBe('approved');
  expect(calls[2]!.body.get('VerificationSid')).toBe(sid);
  expect(calls[2]!.body.has('To')).toBe(false);
});
it('blocks real adapter calls in test mode and keeps missing credentials unavailable', async () => {
  const transport = vi.fn();
  const provider = createTwilioVerify(loadConfig({ ...environment, NODE_ENV: 'test' }), transport)!;
  await expect(provider.send(phone, 'en')).rejects.toMatchObject({ problem: 'UNAVAILABLE' });
  expect(transport).not.toHaveBeenCalled();
  expect(
    createTwilioVerify(loadConfig({ NODE_ENV: 'test', MONGODB_URI: environment.MONGODB_URI })),
  ).toBeNull();
});
it.each([
  [21608, 400, 'ACCOUNT_RESTRICTION'],
  [60410, 403, 'FRAUD_BLOCK'],
  [60202, 429, 'ATTEMPTS'],
  [60203, 429, 'SEND_LIMIT'],
  [60212, 429, 'THROTTLED'],
  [60205, 400, 'DESTINATION'],
  [20404, 404, 'EXPIRED'],
  [60403, 503, 'UNKNOWN'],
])(
  'sanitizes provider errors without retaining response bodies (%i)',
  async (code, status, problem) => {
    const provider = createTwilioVerify(
      loadConfig(environment),
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code, message: 'Provider response must never be surfaced' }),
            { status: Number(status) },
          ),
      ) as typeof fetch,
    )!;
    await expect(provider.check(sid, phone, syntheticCode())).rejects.toMatchObject({ problem });
  },
);
it('rejects mismatched provider responses and ambiguous network failures', async () => {
  const wrong = createTwilioVerify(
    loadConfig(environment),
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            sid,
            account_sid: account,
            service_sid: service,
            to: '+97455998877',
            channel: 'sms',
            status: 'approved',
          }),
        ),
    ) as typeof fetch,
  )!;
  await expect(wrong.check(sid, phone, syntheticCode())).rejects.toMatchObject({
    problem: 'UNKNOWN',
  });
  const timeout = createTwilioVerify(
    loadConfig(environment),
    vi.fn(async () => {
      throw new Error('Transport details must not escape');
    }) as typeof fetch,
  )!;
  await expect(timeout.check(sid, phone, syntheticCode())).rejects.toMatchObject({
    problem: 'UNKNOWN',
  });
});
