import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { Config } from '../config.js';
import {
  maskedVerificationDestination,
  newVerificationTrace,
  verificationFailure,
  type VerificationTrace,
  type VerificationDiagnostics,
} from './diagnostics.js';
import { AppError } from '../errors.js';
import { acquireTransactionLock } from '../db/mongo.js';
import { lockRestaurantProgram } from '../db/programLocks.js';
import { phoneCountries } from '../catalogue/phoneCountries.js';
import { enrollmentStore, type PendingEnrollment } from './store.js';
import { verificationStore, type Challenge } from './verificationStore.js';
import {
  createTwilioVerify,
  VerifyError,
  type VerificationProvider,
  type VerifyProblem,
} from './provider.js';
import {
  enrollmentHandleSchema,
  enrollmentEligibility,
  finalizeVerifiedEnrollment,
  verifiedEnrollmentLifetimeMs,
  pendingLifetimeMs,
} from './service.js';
export const verificationHash = (value: string) => createHash('sha256').update(value).digest('hex');
interface OperationTrace extends VerificationTrace {
  phone?: string;
  providerInvoked: boolean;
}
export function createEnrollmentVerification(
  db: PrismaClient,
  config: Config,
  providerOverride?: VerificationProvider,
  diagnostics: VerificationDiagnostics = () => {},
) {
  if (providerOverride && config.NODE_ENV !== 'test')
    throw new Error('VERIFY_TEST_PROVIDER_FORBIDDEN');
  const provider = providerOverride ?? createTwilioVerify(config, fetch, diagnostics);
  async function observed<T>(
    action: 'send' | 'check',
    task: (trace: OperationTrace) => Promise<T>,
  ) {
    const trace: OperationTrace = { ...newVerificationTrace(), providerInvoked: false };
    try {
      return await task(trace);
    } catch (error) {
      const diagnostic = verificationFailure(
        trace,
        error instanceof VerifyError ? error.diagnostic : undefined,
      );
      diagnostics({
        event: 'otp_verification',
        action,
        stage: trace.providerInvoked ? 'operation_failed' : 'local_rejected',
        ...maskedVerificationDestination(trace.phone),
        ...diagnostic,
        category:
          error instanceof VerifyError
            ? error.problem
            : error instanceof AppError
              ? error.code
              : 'INTERNAL',
      });
      if (error instanceof VerifyError) throw new VerifyError(error.problem, diagnostic);
      throw error;
    }
  }
  function skipped(trace: OperationTrace, action: 'send' | 'check', category: string) {
    diagnostics({
      event: 'otp_verification',
      action,
      stage: 'local_skipped',
      category,
      correlationId: trace.correlationId,
      ...maskedVerificationDestination(trace.phone),
    });
  }
  const countries = config.TWILIO_VERIFY_ALLOWED_COUNTRIES.split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  const configured = Boolean(provider && countries.length);
  const challengeId = (p: PendingEnrollment) => `${p._id}:${p.generation}`;
  const receiptId = (c: Challenge) => verificationHash(`${c.provider}:${c.sid}`);
  async function locked<T>(
    slug: string,
    handle: string,
    fn: (tx: Prisma.TransactionClient, p: PendingEnrollment, now: Date) => Promise<T>,
    eligible = true,
    trace?: OperationTrace,
  ) {
    const id = verificationHash(enrollmentHandleSchema.parse(handle));
    return db.$transaction(async (tx) => {
      const merchant = await tx.restaurant.findUnique({ where: { slug }, select: { id: true } });
      if (!merchant) throw new AppError(403, 'ENROLLMENT_UNAVAILABLE', 'serviceUnavailable');
      await lockRestaurantProgram(tx, merchant.id, 'read');
      await acquireTransactionLock(tx, `pending-enrollment:${id}`);
      const now = new Date(),
        s = enrollmentStore(tx),
        p = await s.pending.findOne({ _id: id, merchantId: merchant.id }, s.options);
      if (trace && p) trace.phone = p.phoneE164;
      if (!p || p.expiresAt <= now) throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
      if (eligible) await enrollmentEligibility(tx, slug, now);
      return fn(tx, p, now);
    });
  }
  function countryAllowed(p: PendingEnrollment) {
    return phoneCountries.some(
      (c) => countries.includes(c.iso) && p.phoneE164.startsWith(c.dialCode),
    );
  }
  async function limits(
    tx: Prisma.TransactionClient,
    p: PendingEnrollment,
    ip: string,
    kind: 'send' | 'check',
    now: Date,
  ) {
    const s = verificationStore(tx),
      windowMs = config.VERIFY_LIMIT_WINDOW_SECONDS * 1000;
    const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
    const keys = [
      {
        id: `phone:${verificationHash(p.phoneE164)}`,
        max: kind === 'send' ? config.VERIFY_PHONE_SEND_LIMIT : config.VERIFY_PHONE_CHECK_LIMIT,
      },
      {
        id: `ip:${verificationHash(normalized)}`,
        max: kind === 'send' ? config.VERIFY_IP_SEND_LIMIT : config.VERIFY_IP_CHECK_LIMIT,
      },
    ].sort((a, b) => a.id.localeCompare(b.id));
    for (const key of keys) {
      await acquireTransactionLock(tx, `verify-limit:${key.id}`);
      const existing = await s.limits.findOne({ _id: key.id }, s.options);
      const times = (existing?.[kind] ?? []).filter((d) => d.getTime() > now.getTime() - windowMs);
      if (times.length >= key.max) throw new VerifyError('THROTTLED');
      if (
        kind === 'send' &&
        key.id.startsWith('phone:') &&
        times.some((d) => d.getTime() > now.getTime() - 60000)
      )
        throw new VerifyError('THROTTLED');
      await s.limits.updateOne(
        { _id: key.id },
        {
          $set: { [kind]: [...times, now], expiresAt: new Date(now.getTime() + windowMs) },
          $setOnInsert: { [kind === 'send' ? 'check' : 'send']: [] },
        },
        { ...s.options, upsert: true },
      );
    }
  }
  function isBusy(c: Challenge | null, now: Date) {
    return c && ['SENDING', 'CHECKING'].includes(c.status) && c.busyUntil > now;
  }
  async function send(
    trace: OperationTrace,
    slug: string,
    handle: string,
    ip: string,
    locale: 'en' | 'ar',
    initialOnly = false,
  ) {
    const reserved = await locked(
      slug,
      handle,
      async (tx, p, now) => {
        trace.phone = p.phoneE164;
        if (p.status === 'COMPLETED') {
          skipped(trace, 'send', 'COMPLETED');
          return null;
        }
        if (!provider) throw new VerifyError('UNAVAILABLE');
        if (!countryAllowed(p)) throw new VerifyError('COUNTRY');
        const s = verificationStore(tx),
          existing = await s.challenges.findOne({ _id: challengeId(p) }, s.options);
        if (initialOnly && existing) {
          skipped(trace, 'send', 'EXISTING_CHALLENGE');
          return null;
        } // Duplicate form POST never resends.
        if (existing?.status === 'APPROVED') {
          skipped(trace, 'send', 'APPROVAL_ALREADY_STORED');
          return null;
        }
        if (isBusy(existing, now)) throw new VerifyError('BUSY');
        if (existing && existing.resendAt > now) throw new VerifyError('THROTTLED');
        if ((p.sendAttempts ?? 0) >= 3) throw new VerifyError('SEND_LIMIT');
        await limits(tx, p, ip, 'send', now);
        const operation = randomUUID(),
          record: Challenge = {
            _id: challengeId(p),
            pendingId: p._id,
            generation: p.generation,
            merchantId: p.merchantId,
            phoneE164: p.phoneE164,
            provider: provider.key,
            correlationId: trace.correlationId,
            status: 'SENDING',
            createdAt: now,
            expiresAt: p.expiresAt,
            resendAt: new Date(now.getTime() + 60000),
            failedChecks: existing?.failedChecks ?? 0,
            operation,
            busyUntil: new Date(now.getTime() + 30000),
            ...(existing?.sid
              ? { sid: existing.sid, providerExpiresAt: existing.providerExpiresAt }
              : {}),
          };
        await s.challenges.replaceOne({ _id: record._id }, record, { ...s.options, upsert: true });
        await enrollmentStore(tx).pending.updateOne(
          { _id: p._id },
          { $inc: { sendAttempts: 1 } },
          s.options,
        );
        return record;
      },
      true,
      trace,
    );
    if (!reserved) return;
    try {
      trace.providerInvoked = true;
      if (providerOverride)
        diagnostics({
          event: 'otp_verification',
          stage: 'mock_provider_invoked',
          action: 'send',
          correlationId: trace.correlationId,
          ...maskedVerificationDestination(trace.phone),
        });
      const sent = await provider!.send(reserved.phoneE164, locale, trace);
      if (
        !sent.sid ||
        sent.sid.length > 200 ||
        !Number.isFinite(sent.createdAt.getTime()) ||
        sent.createdAt.getTime() > Date.now() + 5000
      )
        throw new VerifyError('UNKNOWN');
      await locked(
        slug,
        handle,
        async (tx, p, now) => {
          if (challengeId(p) !== reserved._id) return;
          const s = verificationStore(tx),
            expires = new Date(
              Math.min(
                p.expiresAt.getTime(),
                sent.createdAt.getTime() + config.TWILIO_VERIFY_CODE_TTL_SECONDS * 1000,
              ),
            );
          const prior = await s.attempts.findOne(
            { _id: verificationHash(`${provider!.key}:${sent.sid}`) },
            s.options,
          );
          await s.challenges.updateOne(
            { _id: reserved._id, operation: reserved.operation },
            {
              $set: {
                status: expires <= now ? 'EXPIRED' : prior?.unknown ? 'UNKNOWN' : 'SENT',
                sid: sent.sid,
                providerExpiresAt: expires,
                failedChecks: prior?.failedChecks ?? 0,
                busyUntil: now,
                ...(prior?.unknown ? { problem: 'UNKNOWN' as const } : {}),
                ...(prior?.unknown
                  ? { resendAt: new Date(Math.max(reserved.resendAt.getTime(), expires.getTime())) }
                  : {}),
              },
            },
            s.options,
          );
        },
        false,
      );
    } catch (error) {
      const problem = error instanceof VerifyError ? error.problem : 'UNKNOWN';
      await locked(
        slug,
        handle,
        async (tx, p, now) => {
          if (challengeId(p) !== reserved._id) return;
          const s = verificationStore(tx);
          await s.challenges.updateOne(
            { _id: reserved._id, operation: reserved.operation },
            {
              $set: {
                status: problem === 'UNKNOWN' ? 'UNKNOWN' : 'ERROR',
                problem,
                busyUntil: now,
              },
            },
            s.options,
          );
        },
        false,
      );
      throw new VerifyError(problem, error instanceof VerifyError ? error.diagnostic : undefined);
    }
  }
  async function finalize(slug: string, handle: string, c: Challenge) {
    await finalizeVerifiedEnrollment(db, slug, handle, receiptId(c), {
      verifyAndConsume: async (tx, binding, proof) => {
        const s = verificationStore(tx),
          a = await s.approvals.findOne(
            {
              _id: proof as string,
              pendingId: binding.pendingId,
              generation: binding.generation,
              merchantId: binding.merchantId,
              phoneE164: binding.phoneE164,
            },
            s.options,
          );
        if (!a || a.consumedAt || a.expiresAt <= new Date()) return null;
        await s.approvals.updateOne(
          { _id: a._id, consumedAt: { $exists: false } },
          { $set: { consumedAt: new Date() } },
          s.options,
        );
        return { verifiedAt: a.verifiedAt, approvalId: a._id };
      },
    });
  }
  async function check(
    trace: OperationTrace,
    slug: string,
    handle: string,
    ip: string,
    code: string,
  ) {
    const reservation = await locked(
      slug,
      handle,
      async (tx, p, now) => {
        trace.phone = p.phoneE164;
        if (p.status === 'COMPLETED') {
          skipped(trace, 'check', 'COMPLETED');
          return { done: true as const };
        }
        const s = verificationStore(tx),
          c = await s.challenges.findOne({ _id: challengeId(p) }, s.options);
        if (!c) throw new VerifyError('EXPIRED');
        if (c.status === 'APPROVED') {
          skipped(trace, 'check', 'APPROVAL_ALREADY_STORED');
          return { done: false as const, c, approved: true };
        }
        if (!/^[0-9]{6}$/.test(code)) throw new VerifyError('INCORRECT');
        if (!provider || c.provider !== provider.key) throw new VerifyError('UNAVAILABLE');
        if (isBusy(c, now)) throw new VerifyError('BUSY');
        if (c.status === 'UNKNOWN' || ['SENDING', 'CHECKING'].includes(c.status))
          throw new VerifyError('UNKNOWN');
        if (c.status !== 'SENT' || !c.sid || !c.providerExpiresAt || c.providerExpiresAt <= now)
          throw new VerifyError('EXPIRED');
        const key = receiptId(c);
        await acquireTransactionLock(tx, `provider-check:${key}`);
        const used = await s.approvals.findOne({ _id: key }, s.options);
        if (used && (used.pendingId !== p._id || used.generation !== p.generation))
          throw new VerifyError('EXPIRED');
        const attempt = await s.attempts.findOne({ _id: key }, s.options);
        if (attempt?.unknown) throw new VerifyError('UNKNOWN');
        if ((attempt?.failedChecks ?? c.failedChecks) >= 5) throw new VerifyError('ATTEMPTS');
        if (attempt && attempt.busyUntil > now) throw new VerifyError('BUSY');
        await limits(tx, p, ip, 'check', now);
        c.operation = randomUUID();
        c.correlationId = trace.correlationId;
        c.status = 'CHECKING';
        c.busyUntil = new Date(now.getTime() + 30000);
        await s.challenges.replaceOne({ _id: c._id }, c, s.options);
        await s.attempts.updateOne(
          { _id: key },
          {
            $set: {
              operation: c.operation,
              busyUntil: c.busyUntil,
              expiresAt: c.providerExpiresAt,
            },
            $setOnInsert: { failedChecks: 0, unknown: false },
          },
          { ...s.options, upsert: true },
        );
        return { done: false as const, c, approved: false };
      },
      true,
      trace,
    );
    if (reservation.done) return;
    const c = reservation.c;
    if (reservation.approved) return finalize(slug, handle, c);
    let outcome: 'approved' | 'incorrect';
    try {
      trace.providerInvoked = true;
      if (providerOverride)
        diagnostics({
          event: 'otp_verification',
          stage: 'mock_provider_invoked',
          action: 'check',
          correlationId: trace.correlationId,
          ...maskedVerificationDestination(trace.phone),
        });
      outcome = await provider!.check(c.sid!, c.phoneE164, code, trace);
    } catch (error) {
      const problem = error instanceof VerifyError ? error.problem : 'UNKNOWN';
      await settle(problem);
      throw new VerifyError(problem, error instanceof VerifyError ? error.diagnostic : undefined);
    }
    if (outcome === 'incorrect') {
      await settle('INCORRECT');
      throw new VerifyError('INCORRECT');
    }
    if (outcome !== 'approved') {
      await settle('UNKNOWN');
      throw new VerifyError('UNKNOWN');
    }
    // Persist Twilio approval separately, before the retryable membership transaction.
    // Retrying this write uses the in-memory approved response, never the consumed OTP.
    let persisted = false;
    for (let attempt = 0; attempt < 3 && !persisted; attempt++) {
      try {
        await locked(
          slug,
          handle,
          async (tx, p, now) => {
            if (challengeId(p) !== c._id) throw new VerifyError('EXPIRED');
            const s = verificationStore(tx),
              current = await s.challenges.findOne(
                { _id: c._id, operation: c.operation },
                s.options,
              );
            if (!current) throw new VerifyError('EXPIRED');
            const id = receiptId(c),
              prior = await s.approvals.findOne({ _id: id }, s.options);
            if (prior && (prior.pendingId !== p._id || prior.generation !== p.generation))
              throw new VerifyError('EXPIRED');
            if (!prior)
              await s.approvals.insertOne(
                {
                  _id: id,
                  pendingId: p._id,
                  generation: p.generation,
                  merchantId: p.merchantId,
                  phoneE164: p.phoneE164,
                  challengeId: c._id,
                  provider: c.provider,
                  assurance: providerOverride ? 'MOCK' : 'TWILIO_VERIFY',
                  sid: c.sid!,
                  verifiedAt: now,
                  expiresAt: new Date(now.getTime() + verifiedEnrollmentLifetimeMs),
                },
                s.options,
              );
            await s.challenges.updateOne(
              { _id: c._id, operation: c.operation },
              {
                $set: {
                  status: 'APPROVED',
                  busyUntil: now,
                  expiresAt: new Date(now.getTime() + verifiedEnrollmentLifetimeMs),
                },
              },
              s.options,
            );
            await s.attempts.updateOne(
              { _id: id, operation: c.operation },
              { $set: { busyUntil: now } },
              s.options,
            );
            // Retain approved evidence even if membership finalization or Wallet delivery fails.
            await enrollmentStore(tx).pending.updateOne(
              { _id: p._id, generation: p.generation },
              { $set: { expiresAt: new Date(now.getTime() + verifiedEnrollmentLifetimeMs) } },
              s.options,
            );
          },
          false,
        );
        persisted = true;
      } catch (error) {
        if (error instanceof VerifyError || attempt === 2) throw error;
      }
    }
    return finalize(slug, handle, c);
    async function settle(problem: VerifyProblem) {
      await locked(
        slug,
        handle,
        async (tx, p, now) => {
          const s = verificationStore(tx),
            key = receiptId(c);
          await s.attempts.updateOne(
            { _id: key, operation: c.operation },
            {
              $set: {
                busyUntil: now,
                unknown: problem === 'UNKNOWN',
                ...(problem === 'ATTEMPTS' ? { failedChecks: 5 } : {}),
              },
              ...(problem === 'INCORRECT' ? { $inc: { failedChecks: 1 } } : {}),
            },
            s.options,
          );
          if (challengeId(p) !== c._id) return;
          await s.challenges.updateOne(
            { _id: c._id, operation: c.operation },
            {
              $set: {
                status:
                  problem === 'UNKNOWN'
                    ? 'UNKNOWN'
                    : problem === 'EXPIRED' || problem === 'ATTEMPTS'
                      ? 'EXPIRED'
                      : 'SENT',
                problem,
                busyUntil: now,
                ...(problem === 'UNKNOWN' && c.providerExpiresAt
                  ? {
                      resendAt: new Date(
                        Math.max(c.resendAt.getTime(), c.providerExpiresAt.getTime()),
                      ),
                    }
                  : {}),
              },
              ...(problem === 'INCORRECT' ? { $inc: { failedChecks: 1 } } : {}),
            },
            s.options,
          );
        },
        false,
      );
    }
  }
  async function state(slug: string, handle: string) {
    return locked(slug, handle, async (tx, p, now) => {
      const s = verificationStore(tx),
        c = await s.challenges.findOne({ _id: challengeId(p) }, s.options);
      const staleBusy = c && ['SENDING', 'CHECKING'].includes(c.status) && c.busyUntil <= now;
      return {
        pending: p,
        maskedPhone: `${p.phoneE164.slice(0, 4)} •••• ${p.phoneE164.slice(-2)}`,
        configured,
        allowed: countryAllowed(p),
        sent: Boolean(c?.sid),
        ...(c?.correlationId ? { correlationId: c.correlationId } : {}),
        problem:
          c?.status === 'APPROVED'
            ? undefined
            : staleBusy
              ? ('UNKNOWN' as const)
              : c && c.failedChecks >= 5
                ? ('ATTEMPTS' as const)
                : c && c.providerExpiresAt && c.providerExpiresAt <= now
                  ? ('EXPIRED' as const)
                  : c?.problem,
        canCheck: Boolean(
          c?.status === 'SENT' &&
          c.providerExpiresAt &&
          c.providerExpiresAt > now &&
          c.failedChecks < 5,
        ),
        busy: Boolean(isBusy(c, now)),
        retrySeconds: c ? Math.max(0, Math.ceil((c.resendAt.getTime() - now.getTime()) / 1000)) : 0,
        sendsLeft: Math.max(0, 3 - (p.sendAttempts ?? 0)),
        canResume: c?.status === 'APPROVED',
      };
    });
  }
  async function changeNumber(slug: string, handle: string) {
    await locked(slug, handle, async (tx, p, now) => {
      if (p.status === 'COMPLETED') throw new VerifyError('EXPIRED');
      const s = enrollmentStore(tx);
      await s.pending.updateOne(
        { _id: p._id },
        {
          $set: {
            generation: randomUUID(),
            expiresAt: new Date(Math.min(p.expiresAt.getTime(), now.getTime() + pendingLifetimeMs)),
          },
        },
        s.options,
      );
    });
  }
  return {
    send: (slug: string, handle: string, ip: string, locale: 'en' | 'ar', initialOnly = false) =>
      observed('send', (trace) => send(trace, slug, handle, ip, locale, initialOnly)),
    check: (slug: string, handle: string, ip: string, code: string) =>
      observed('check', (trace) => check(trace, slug, handle, ip, code)),
    state,
    changeNumber,
  };
}
export type EnrollmentVerification = ReturnType<typeof createEnrollmentVerification>;
