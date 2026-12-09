import { it, expect, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { createTwilioVerify } from '../../src/enrollment/provider.js';
import type {
  VerificationDiagnostic,
  VerificationTrace,
} from '../../src/enrollment/diagnostics.js';
import { readVerificationNotice } from '../../src/enrollment/notice.js';
import { verificationPage } from '../../src/views/verification.js';
import type { EnrollmentVerification } from '../../src/enrollment/verification.js';
import { syntheticCode } from '../helpers/verification.js';
const phone = '+21620123456',
  account = `AC${'a'.repeat(32)}`,
  service = `VA${'b'.repeat(32)}`,
  sid = `VE${'c'.repeat(32)}`;
const token = randomBytes(24).toString('hex');
const config = loadConfig({
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb+srv://unit.mongodb.net/diagnostics_test',
  TWILIO_ACCOUNT_SID: account,
  TWILIO_AUTH_TOKEN: token,
  TWILIO_VERIFY_SERVICE_SID: service,
});
const response = (status = 'pending') => ({
  sid,
  service_sid: service,
  account_sid: account,
  to: phone,
  channel: 'sms',
  status,
  date_created: new Date().toISOString(),
});

it('sends the real Verify HTTP contract for Tunisia and records masked correlated status/SID only', async () => {
  const events: VerificationDiagnostic[] = [],
    calls: string[] = [],
    code = syntheticCode(),
    correlationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const transport = vi.fn(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push(String(url));
    if (init?.method === 'GET')
      return new Response(JSON.stringify({ sid: service, account_sid: account, code_length: 6 }));
    if (String(url).endsWith('/Verifications')) {
      expect(new URLSearchParams(String(init?.body)).get('To')).toBe(phone);
      return new Response(JSON.stringify(response()));
    }
    return new Response(JSON.stringify(response('approved')));
  });
  const provider = createTwilioVerify(config, transport as typeof fetch, (e) => events.push(e))!;
  // The orchestration context contains the phone internally; diagnostics must whitelist it out.
  const trace = { correlationId, phone, token, code } as VerificationTrace;
  await provider.send(phone, 'en', trace);
  await provider.check(sid, phone, code, trace);
  expect(calls).toHaveLength(3);
  expect(events.filter((e) => e.stage === 'provider_request_started').map((e) => e.action)).toEqual(
    ['service_settings', 'send', 'check'],
  );
  expect(events.find((e) => e.action === 'send' && e.stage === 'provider_response')).toMatchObject({
    country: 'TN',
    destination: '+216 •••• 56',
    httpStatus: 200,
    verificationSid: sid,
    correlationId,
  });
  const output = JSON.stringify(events);
  for (const secret of [
    phone,
    token,
    code,
    `Basic ${Buffer.from(`${account}:${token}`).toString('base64')}`,
  ])
    expect(output.includes(secret)).toBe(false);
});

it('reports actual 21608 without inferring trial status or exposing the response body', async () => {
  const events: VerificationDiagnostic[] = [];
  const provider = createTwilioVerify(
    config,
    vi.fn(
      async (_url, init) =>
        new Response(
          JSON.stringify(
            init?.method === 'GET'
              ? { sid: service, account_sid: account, code_length: 6 }
              : { code: 21608, message: `private provider body ${phone} ${token}` },
          ),
          { status: init?.method === 'GET' ? 200 : 403 },
        ),
    ) as typeof fetch,
    (e) => events.push(e),
  )!;
  await expect(provider.send(phone, 'en')).rejects.toMatchObject({
    problem: 'ACCOUNT_RESTRICTION',
    diagnostic: { httpStatus: 403, twilioCode: 21608 },
  });
  expect(events.at(-1)).toMatchObject({ action: 'send', httpStatus: 403, twilioCode: 21608 });
  expect(JSON.stringify(events).includes(phone)).toBe(false);
  expect(JSON.stringify(events).includes(token)).toBe(false);
});

it('distinguishes a failed settings probe from a Verify send that never started', async () => {
  const events: VerificationDiagnostic[] = [],
    transport = vi.fn(async () => new Response(JSON.stringify({ code: 20003 }), { status: 401 }));
  const provider = createTwilioVerify(config, transport as typeof fetch, (e) => events.push(e))!;
  await expect(provider.send(phone, 'en')).rejects.toMatchObject({ problem: 'CONFIGURATION' });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(events.map((e) => e.action)).toEqual(['service_settings', 'service_settings']);
  expect(events.at(-1)).toMatchObject({ httpStatus: 401, twilioCode: 20003 });
});

it('never maps network failures, invalid JSON or generic HTTP errors to an account restriction', async () => {
  for (const mode of ['network', 'invalid-json', 'server'] as const) {
    const events: VerificationDiagnostic[] = [];
    const transport = vi.fn(async () => {
      if (mode === 'network') throw new Error(`private network details ${phone} ${token}`);
      return mode === 'invalid-json'
        ? new Response('not-json', { status: 502 })
        : new Response(JSON.stringify({ code: 60403, message: phone }), { status: 503 });
    });
    await expect(
      createTwilioVerify(config, transport as typeof fetch, (e) => events.push(e))!.send(
        phone,
        'en',
      ),
    ).rejects.toMatchObject({ problem: 'UNKNOWN' });
    expect(JSON.stringify(events).includes(phone)).toBe(false);
    expect(JSON.stringify(events).includes(token)).toBe(false);
    expect(events.at(-1)).toMatchObject(
      mode === 'network'
        ? { stage: 'provider_network_error' }
        : { stage: 'provider_response', httpStatus: mode === 'invalid-json' ? 502 : 503 },
    );
  }
});

it('blocks the test runtime before any provider request and diagnoses that local restriction', async () => {
  const events: VerificationDiagnostic[] = [],
    transport = vi.fn();
  const provider = createTwilioVerify({ ...config, NODE_ENV: 'test' }, transport, (e) =>
    events.push(e),
  )!;
  await expect(provider.send(phone, 'en')).rejects.toMatchObject({ problem: 'UNAVAILABLE' });
  expect(transport).not.toHaveBeenCalled();
  expect(events).toMatchObject([{ stage: 'local_rejected', category: 'TEST_MODE', country: 'TN' }]);
});

it('ignores a forged/stale trial query notice and renders legacy stored failures neutrally', () => {
  const state = {
    pending: {} as never,
    configured: true,
    allowed: true,
    sent: true,
    maskedPhone: '+216 •••• 56',
    problem: undefined,
    canCheck: true,
    busy: false,
    retrySeconds: 0,
    sendsLeft: 2,
    canResume: false,
  } as Awaited<ReturnType<EnrollmentVerification['state']>>;
  const clean = verificationPage('Test Merchant', 'test', 'en', 'csrf', state, 'TRIAL' as never);
  expect(clean).not.toContain('provider restricted');
  expect(clean).not.toContain('trial account');
  const legacy = verificationPage('Test Merchant', 'test', 'en', 'csrf', {
    ...state,
    problem: 'TRIAL',
  });
  expect(legacy).toContain('provider restricted');
  expect(legacy).not.toContain('trial account');
  expect(legacy).not.toContain('upgrade');
});

it('accepts only a fresh server notice bound to the same merchant and pending session', () => {
  const now = Date.now(),
    value = JSON.stringify({
      slug: 'cafe',
      session: 'session-hash',
      expiresAt: now + 120000,
      problem: 'THROTTLED',
      correlationId: randomUUID(),
    });
  expect(readVerificationNotice(value, 'cafe', 'session-hash', now)?.problem).toBe('THROTTLED');
  expect(readVerificationNotice(value, 'other', 'session-hash', now)).toBeUndefined();
  expect(readVerificationNotice(value, 'cafe', 'another-session', now)).toBeUndefined();
  expect(readVerificationNotice(value, 'cafe', 'session-hash', now + 120001)).toBeUndefined();
  expect(readVerificationNotice('TRIAL', 'cafe', 'session-hash', now)).toBeUndefined();
});
