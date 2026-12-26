import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { Config } from '../config.js';
import type { WalletUpdates } from '../wallet/update.js';
import { normalizeEnrollmentPhone } from '../enrollment/phone.js';
import {
  enrollmentEligibility,
  beginEnrollment,
  readPendingEnrollment,
  enrollmentHandleSchema,
  verifiedEnrollmentLifetimeMs,
} from '../enrollment/service.js';
import { enrollmentMessages } from '../enrollment/messages.js';
import { messages, resolveLanguage, type Language } from '../i18n/index.js';
import { serviceDisclosure } from '../views/service.js';
import { errorPage, page, escapeHtml as e } from '../views/html.js';
import { joinPage } from '../views/join.js';
import { enrollmentSchema, pageQuerySchema, slugParamsSchema } from './validation.js';
import { AppError } from '../errors.js';
import { issuanceOrigin } from '../wallet/origin.js';
import { enrollmentWalletMembership } from '../enrollment/wallet.js';
import { enrollmentWalletPage } from '../views/enrollmentWallet.js';
import { readCardData } from '../render/card.js';
import { sendAppleDownload } from './appleWebService.js';
import { z } from 'zod';
import type { EnrollmentVerification } from '../enrollment/verification.js';
import { verificationHash } from '../enrollment/verification.js';
import { enrollmentStore } from '../enrollment/store.js';
import { VerifyError } from '../enrollment/provider.js';
import { verificationPage } from '../views/verification.js';
import { readVerificationNotice } from '../enrollment/notice.js';

export function joinRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  wallets: WalletUpdates,
  config: Config,
  secret: string,
  verification: EnrollmentVerification,
) {
  const cookieName = 'fidelity_enrollment';
  const handoffCookie = 'fidelity_enrollment_handoff';
  const noticeCookie = 'fidelity_verification_notice';
  function verificationFailure(
    reply: FastifyReply,
    slug: string,
    token: string,
    lang: Language,
    error: VerifyError,
  ) {
    reply.setCookie(
      noticeCookie,
      JSON.stringify({
        slug,
        session: verificationHash(token),
        problem: error.problem,
        correlationId: error.diagnostic?.correlationId,
        expiresAt: Date.now() + 120000,
      }),
      {
        path: `/join/${slug}`,
        httpOnly: true,
        sameSite: 'lax',
        signed: true,
        secure: config.NODE_ENV === 'production' || config.BASE_URL.startsWith('https:'),
        maxAge: 120,
      },
    );
    return reply.redirect(`/join/${slug}/pending?lang=${lang}`, 303);
  }
  const csrf = (handle: string, slug: string) =>
    createHmac('sha256', secret).update(`enrollment:${slug}:${handle}`).digest('base64url');
  function handle(request: FastifyRequest) {
    const value = request.cookies[cookieName];
    return enrollmentHandleSchema.safeParse(value).success ? value! : null;
  }
  function session(request: FastifyRequest, reply: FastifyReply, slug: string) {
    const value = handle(request) ?? randomBytes(32).toString('base64url');
    reply.setCookie(cookieName, value, {
      path: `/join/${slug}`,
      httpOnly: true,
      sameSite: 'lax',
      secure: config.NODE_ENV === 'production' || config.BASE_URL.startsWith('https:'),
      // Server records still expire unverified enrollment after 15 minutes.
      maxAge: verifiedEnrollmentLifetimeMs / 1000,
    });
    return value;
  }
  async function complete(
    request: FastifyRequest,
    reply: FastifyReply,
    slug: string,
    token: string,
    lang: Language,
  ) {
    const p = await readPendingEnrollment(db, slug, token);
    if (p.status !== 'COMPLETED')
      throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
    const grant = createHmac('sha256', secret)
      .update(`handoff:${slug}:${token}:${p.generation}`)
      .digest('base64url');
    const expires =
      p.handoffExpiresAt && p.handoffExpiresAt > new Date()
        ? p.handoffExpiresAt
        : new Date(Math.min(p.expiresAt.getTime(), Date.now() + 10 * 60 * 1000));
    if (expires <= new Date()) throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
    const s = enrollmentStore(db);
    await s.pending.updateOne(
      { _id: p._id, generation: p.generation, status: 'COMPLETED' },
      { $set: { handoffHash: verificationHash(grant), handoffExpiresAt: expires } },
      s.options,
    );
    session(request, reply, slug);
    reply.setCookie(handoffCookie, grant, {
      path: `/join/${slug}`,
      httpOnly: true,
      sameSite: 'lax',
      secure: config.NODE_ENV === 'production' || config.BASE_URL.startsWith('https:'),
      maxAge: Math.max(1, Math.floor((expires.getTime() - Date.now()) / 1000)),
    });
    return reply.redirect(`/join/${slug}/wallet?lang=${lang}`, 303);
  }
  const unavailable = (reply: FastifyReply, lang: Language, error: unknown) => {
    if (!(error instanceof AppError)) throw error;
    return reply
      .code(error.statusCode === 410 ? 410 : 403)
      .type('text/html')
      .send(
        errorPage(
          lang,
          error.code === 'ENROLLMENT_EXPIRED'
            ? enrollmentMessages[lang].expired
            : enrollmentMessages[lang].unavailable,
        ),
      );
  };
  app.get(
    '/join/:slug',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { slug } = slugParamsSchema.parse(request.params),
        lang = resolveLanguage(
          pageQuerySchema.parse(request.query),
          request.headers['accept-language'],
        );
      try {
        const eligible = await enrollmentEligibility(db, slug);
        const token = session(request, reply, slug);
        try {
          const pending = await readPendingEnrollment(db, slug, token);
          if (pending.status === 'COMPLETED') return complete(request, reply, slug, token, lang);
          const state = await verification.state(slug, token);
          if (state.canResume) return reply.redirect(`/join/${slug}/pending?lang=${lang}`, 303);
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== 'ENROLLMENT_EXPIRED') throw error;
        }
        return reply.type('text/html').send(
          joinPage(eligible.merchant, lang, {
            program: eligible.program,
            csrfToken: csrf(token, slug),
          }),
        );
      } catch (error) {
        return unavailable(reply, lang, error);
      }
    },
  );
  app.post(
    '/join/:slug',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { slug } = slugParamsSchema.parse(request.params),
        lang = resolveLanguage(
          pageQuerySchema.parse(request.query),
          request.headers['accept-language'],
        ),
        t = messages[lang],
        m = enrollmentMessages[lang];
      try {
        const eligible = await enrollmentEligibility(db, slug),
          token = handle(request),
          raw =
            request.body && typeof request.body === 'object'
              ? (request.body as Record<string, unknown>)
              : {};
        const form = (error: string, field?: 'name' | 'phone' | 'countryCode' | 'email') =>
          joinPage(eligible.merchant, lang, {
            program: eligible.program,
            csrfToken: csrf(session(request, reply, slug), slug),
            error,
            field,
            name: typeof raw.name === 'string' ? raw.name.slice(0, 100) : '',
            phone: typeof raw.phone === 'string' ? raw.phone.slice(0, 40) : '',
            email: typeof raw.email === 'string' ? raw.email.slice(0, 254) : '',
            countryCode:
              typeof raw.countryCode === 'string' ? raw.countryCode.slice(0, 20) : undefined,
          });
        const supplied =
            typeof raw.csrfToken === 'string' ? Buffer.from(raw.csrfToken) : Buffer.alloc(0),
          expected = Buffer.from(token ? csrf(token, slug) : '');
        if (!token || supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
          return reply.code(403).type('text/html').send(form(m.csrf));
        const parsed = enrollmentSchema.safeParse(raw);
        if (!parsed.success) {
          const field = parsed.error.issues[0]?.path[0];
          return reply
            .code(400)
            .type('text/html')
            .send(
              form(
                field === 'name'
                  ? t.invalidName
                  : field === 'phone'
                    ? t.invalidPhone
                    : field === 'countryCode'
                      ? t.invalidCountryCode
                      : field === 'email'
                        ? m.invalidEmail
                        : t.invalidRequest,
                field === 'name' ||
                  field === 'phone' ||
                  field === 'countryCode' ||
                  field === 'email'
                  ? field
                  : undefined,
              ),
            );
        }
        const phoneE164 = normalizeEnrollmentPhone(
          parsed.data.phone,
          parsed.data.countryCode,
          eligible.merchant.defaultCountry,
        );
        if (!phoneE164)
          return reply.code(400).type('text/html').send(form(t.invalidPhone, 'phone'));
        await beginEnrollment(db, slug, token, {
          name: parsed.data.name,
          email: parsed.data.email,
          phoneE164,
        });
        session(request, reply, slug);
        reply.clearCookie(noticeCookie, { path: `/join/${slug}` });
        try {
          await verification.send(slug, token, request.ip, lang, true);
        } catch (error) {
          if (!(error instanceof VerifyError)) throw error;
          return verificationFailure(reply, slug, token, lang, error);
        }
        return reply.redirect(`/join/${slug}/pending?lang=${lang}`, 303);
      } catch (error) {
        return unavailable(reply, lang, error);
      }
    },
  );
  for (const action of ['send', 'verify', 'change-number'] as const)
    app.post(
      `/join/:slug/${action}`,
      { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const { slug } = slugParamsSchema.parse(request.params),
          lang = resolveLanguage(
            pageQuerySchema.parse(request.query),
            request.headers['accept-language'],
          );
        const token = handle(request);
        if (!token)
          return unavailable(
            reply,
            lang,
            new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest'),
          );
        const parsed = z
          .object({
            csrfToken: z.string(),
            ...(action === 'verify'
              ? {
                  code: z.string().max(12).optional(),
                }
              : {}),
          })
          .strict()
          .safeParse(request.body);
        const expected = Buffer.from(csrf(token, slug)),
          given = Buffer.from(parsed.success ? parsed.data.csrfToken : '');
        if (
          !parsed.success ||
          given.length !== expected.length ||
          !timingSafeEqual(given, expected)
        )
          return reply
            .code(403)
            .type('text/html')
            .send(errorPage(lang, enrollmentMessages[lang].csrf));
        try {
          reply.clearCookie(noticeCookie, { path: `/join/${slug}` });
          if (action === 'change-number') {
            await verification.changeNumber(slug, token);
            reply.clearCookie(handoffCookie, { path: `/join/${slug}` });
            return reply.redirect(`/join/${slug}?lang=${lang}`, 303);
          }
          if (action === 'send') await verification.send(slug, token, request.ip, lang);
          else {
            await verification.check(
              slug,
              token,
              request.ip,
              'code' in parsed.data ? String(parsed.data.code ?? '') : '',
            );
            wallets.wake();
            return complete(request, reply, slug, token, lang);
          }
          return reply.redirect(`/join/${slug}/pending?lang=${lang}`, 303);
        } catch (error) {
          if (error instanceof VerifyError)
            return verificationFailure(reply, slug, token, lang, error);
          return unavailable(reply, lang, error);
        }
      },
    );
  for (const stage of ['pending', 'wallet'] as const)
    app.get(
      `/join/:slug/${stage}`,
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const { slug } = slugParamsSchema.parse(request.params),
          lang = resolveLanguage(
            pageQuerySchema.parse(request.query),
            request.headers['accept-language'],
          );
        try {
          const token = handle(request);
          if (!token) throw new AppError(410, 'ENROLLMENT_EXPIRED', 'invalidRequest');
          const pending = await readPendingEnrollment(db, slug, token),
            { merchant } = await enrollmentEligibility(db, slug);
          if (stage === 'pending' && pending.status === 'COMPLETED')
            return complete(request, reply, slug, token, lang);
          if (stage === 'pending' && (await verification.state(slug, token)).canResume) {
            await verification.check(slug, token, request.ip, '');
            wallets.wake();
            return complete(request, reply, slug, token, lang);
          }
          if (stage === 'wallet' && pending.status !== 'COMPLETED')
            return reply.redirect(`/join/${slug}/pending?lang=${lang}`, 303);
          if (stage === 'pending') {
            const cookie = request.cookies[noticeCookie];
            const signed = cookie ? request.unsignCookie(cookie) : undefined;
            const notice = readVerificationNotice(
              signed?.valid ? signed.value : undefined,
              slug,
              verificationHash(token),
            );
            reply.clearCookie(noticeCookie, { path: `/join/${slug}` });
            return reply
              .type('text/html')
              .send(
                verificationPage(
                  merchant.name,
                  slug,
                  lang,
                  csrf(token, slug),
                  await verification.state(slug, token),
                  notice,
                ),
              );
          }
          if (
            !request.cookies[handoffCookie] ||
            !pending.handoffExpiresAt ||
            pending.handoffExpiresAt <= new Date()
          )
            return complete(request, reply, slug, token, lang);
          const { customer } = await enrollmentWalletMembership(
            db,
            slug,
            token,
            request.cookies[handoffCookie],
          );
          const card = await readCardData(db, customer.pass!.token);
          if (!card) throw new AppError(404, 'CARD_NOT_FOUND', 'cardNotFound');
          let ready = false;
          let googleReady = false;
          try {
            issuanceOrigin(config.BASE_URL);
            await enrollmentWalletMembership(db, slug, token, request.cookies[handoffCookie], true);
            ready = !config.WALLET_MOCK && wallets.apple.mode === 'live';
            googleReady =
              !config.WALLET_MOCK && config.GOOGLE_WALLET_ENABLED && wallets.mode === 'live';
          } catch {
            /* No real issuance for mock approvals or incomplete configuration. */
          }
          return reply
            .header('Cache-Control', 'private, no-store')
            .type('text/html')
            .send(
              enrollmentWalletPage(
                card,
                lang,
                ready,
                request.headers['user-agent'],
                googleReady,
                csrf(token, slug),
              ),
            );
        } catch (error) {
          return unavailable(reply, lang, error);
        }
      },
    );
  app.post(
    '/join/:slug/google',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer');
      const { slug } = slugParamsSchema.parse(request.params);
      pageQuerySchema.parse(request.query);
      const token = handle(request);
      if (!token) throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
      const input = z.object({ csrfToken: z.string() }).strict().parse(request.body);
      const expected = Buffer.from(csrf(token, slug)),
        supplied = Buffer.from(input.csrfToken);
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied))
        throw new AppError(403, 'INVALID_CSRF', 'invalidRequest');
      const { customer, merchant } = await enrollmentWalletMembership(
        db,
        slug,
        token,
        request.cookies[handoffCookie],
        true,
      );
      try {
        issuanceOrigin(config.BASE_URL);
      } catch {
        throw new AppError(503, 'WALLET_ORIGIN_UNAVAILABLE', 'walletOriginUnavailable');
      }
      if (config.WALLET_MOCK || !config.GOOGLE_WALLET_ENABLED || wallets.mode !== 'live')
        throw new AppError(503, 'GOOGLE_UNAVAILABLE', 'googleUnavailable');
      const saveUrl = await wallets.saveUrl(customer.pass!.token);
      if (request.headers.accept?.includes('application/json')) return { saveUrl };
      const lang = resolveLanguage(request.query, request.headers['accept-language']);
      const label = lang === 'ar' ? 'إضافة إلى Google Wallet' : 'Add to Google Wallet';
      return reply
        .type('text/html')
        .send(
          page(
            label,
            lang,
            `<section class="form-panel"><h1>${label}</h1><h2>${e(merchant.name)}</h2><p>${e(customer.name)}</p>${serviceDisclosure(lang, merchant.name)}<p>${lang === 'ar' ? 'أكمل الحفظ في Google Wallet.' : 'Complete the save in Google Wallet.'}</p><a href="${e(saveUrl)}"><img src="/assets/add-to-google-wallet-${lang}.svg" height="48" alt="${label}"></a></section>`,
          ),
        );
    },
  );
  app.get(
    '/join/:slug/apple.pkpass',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { slug } = slugParamsSchema.parse(request.params);
      pageQuerySchema.parse(request.query);
      const token = handle(request);
      if (!token) throw new AppError(403, 'VERIFICATION_REQUIRED', 'walletVerificationRequired');
      const { customer } = await enrollmentWalletMembership(
        db,
        slug,
        token,
        request.cookies[handoffCookie],
        true,
      );
      try {
        issuanceOrigin(config.BASE_URL);
      } catch {
        throw new AppError(503, 'WALLET_ORIGIN_UNAVAILABLE', 'walletOriginUnavailable');
      }
      if (config.WALLET_MOCK || wallets.apple.mode !== 'live')
        throw new AppError(503, 'APPLE_UNAVAILABLE', 'appleUnavailable');
      const download = await wallets.apple.download(customer.pass!.token);
      // Download is not proof of installation; Apple device registrations remain authoritative.
      await db.auditEvent.create({
        data: {
          actorId: '00000000-0000-0000-0000-000000000000',
          restaurantId: customer.restaurantId,
          action: 'APPLE_PASS_DOWNLOADED',
          subjectId: customer.pass!.id,
        },
      });
      return sendAppleDownload(reply, download);
    },
  );
}
