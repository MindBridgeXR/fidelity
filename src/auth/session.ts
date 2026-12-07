import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PrismaClient, StaffRole } from '@prisma/client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';

const sessionCookie = 'fidelity_staff';
const loginCookie = 'fidelity_login_csrf';
const sessionSeconds = 12 * 60 * 60;
const opaqueToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export interface StaffIdentity {
  id: string;
  restaurantId: string | null;
  role: StaffRole;
  name: string;
  restaurantName: string;
  restaurantSlug: string;
  sessionId: string;
  csrfToken: string;
  logoutCsrfToken?: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    staff: StaffIdentity | null;
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function equal(a: string, b: string): boolean {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

export function createSessions(db: PrismaClient, config: Config, secret: string) {
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.NODE_ENV === 'production' || config.BASE_URL.startsWith('https://'),
    signed: true,
  };
  const csrf = (token: string, context: string) =>
    createHmac('sha256', secret).update(`staff-csrf:${token}:${context}`).digest('base64url');

  function signedCookie(request: FastifyRequest, name: string): string | null {
    const value = request.cookies[name];
    if (!value) return null;
    const parsed = request.unsignCookie(value);
    return parsed.valid && parsed.value && opaqueToken.safeParse(parsed.value).success
      ? parsed.value
      : null;
  }

  function verifyOrigin(request: FastifyRequest) {
    const origin = request.headers.origin;
    if (request.headers['sec-fetch-site'] === 'cross-site')
      throw new AppError(403, 'CSRF_INVALID', 'forbidden');
    // Browsers can send Origin: null on form navigation under no-referrer.
    // Only accept that case with same-origin Fetch Metadata; a valid CSRF token
    // is still independently required for every state-changing request.
    if (origin === 'null') {
      if (request.headers['sec-fetch-site'] !== 'same-origin')
        throw new AppError(403, 'CSRF_INVALID', 'forbidden');
      return;
    }
    if (
      origin &&
      origin !== new URL(config.BASE_URL).origin &&
      origin !== `${request.protocol}://${request.host}`
    ) {
      throw new AppError(403, 'CSRF_INVALID', 'forbidden');
    }
  }

  return {
    issueLoginCsrf(reply: FastifyReply): string {
      const token = randomBytes(32).toString('base64url');
      reply.setCookie(loginCookie, token, { ...cookieOptions, maxAge: 15 * 60 });
      return token;
    },
    verifyLoginCsrf(request: FastifyRequest, value: string): void {
      verifyOrigin(request);
      const cookie = signedCookie(request, loginCookie);
      if (!cookie || !equal(value, cookie)) throw new AppError(403, 'CSRF_INVALID', 'forbidden');
    },
    async create(request: FastifyRequest, reply: FastifyReply, staffUserId: string): Promise<void> {
      const token = randomBytes(32).toString('base64url');
      const previous = signedCookie(request, sessionCookie);
      const now = new Date();
      await db.$transaction(async (tx) => {
        const staff = await tx.staffUser.findUnique({
          where: { id: staffUserId },
          include: { restaurant: true },
        });
        if (
          !staff ||
          staff.disabled ||
          !['MASTER_ADMIN', 'MERCHANT'].includes(staff.role) ||
          (staff.role === 'MERCHANT' && !staff.restaurant)
        )
          throw new AppError(403, 'FORBIDDEN', 'forbidden');
        if (previous) await tx.staffSession.deleteMany({ where: { tokenHash: digest(previous) } });
        await tx.staffSession.deleteMany({ where: { staffUserId, expiresAt: { lte: now } } });
        await tx.staffSession.create({
          data: {
            tokenHash: digest(token),
            staffUserId,
            expiresAt: new Date(now.getTime() + sessionSeconds * 1000),
          },
        });
      });
      reply.clearCookie(loginCookie, { path: '/' });
      reply.setCookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionSeconds });
    },
    async load(request: FastifyRequest): Promise<StaffIdentity | null> {
      const token = signedCookie(request, sessionCookie);
      if (!token) return null;
      const session = await db.staffSession.findUnique({
        where: { tokenHash: digest(token) },
        include: { staff: { include: { restaurant: true } } },
      });
      if (
        !session ||
        session.expiresAt <= new Date() ||
        session.staff.disabled ||
        !['MASTER_ADMIN', 'MERCHANT'].includes(session.staff.role) ||
        (session.staff.role === 'MERCHANT' &&
          (!session.staff.restaurantId || !session.staff.restaurant))
      )
        return null;
      const restaurant = session.staff.role === 'MASTER_ADMIN' ? null : session.staff.restaurant;
      return {
        id: session.staff.id,
        restaurantId: restaurant?.id ?? null,
        role: session.staff.role,
        name: session.staff.name,
        restaurantName: restaurant?.name ?? 'Fidelity',
        restaurantSlug: restaurant?.slug ?? '',
        sessionId: session.id,
        csrfToken: csrf(token, restaurant?.id ?? 'platform'),
      };
    },
    forMerchant(
      request: FastifyRequest,
      restaurant: { id: string; name: string; slug: string },
    ): StaffIdentity {
      const token = signedCookie(request, sessionCookie);
      if (!token || request.staff?.role !== 'MASTER_ADMIN')
        throw new AppError(403, 'FORBIDDEN', 'forbidden');
      return {
        ...request.staff,
        logoutCsrfToken: request.staff.csrfToken,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        restaurantSlug: restaurant.slug,
        csrfToken: csrf(token, restaurant.id),
      };
    },
    verifyCsrf(request: FastifyRequest, value: unknown): void {
      verifyOrigin(request);
      if (!request.staff || typeof value !== 'string' || !equal(value, request.staff.csrfToken)) {
        throw new AppError(403, 'CSRF_INVALID', 'forbidden');
      }
    },
    async destroy(request: FastifyRequest, reply: FastifyReply): Promise<void> {
      if (request.staff)
        await db.staffSession.deleteMany({ where: { id: request.staff.sessionId } });
      reply.clearCookie(sessionCookie, {
        path: '/',
        secure: cookieOptions.secure,
        sameSite: 'lax',
      });
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;

export function restaurantStaff(request: FastifyRequest): StaffIdentity & { restaurantId: string } {
  if (!request.staff?.restaurantId)
    throw new AppError(403, 'MERCHANT_CONTEXT_REQUIRED', 'forbidden');
  return {
    ...request.staff,
    restaurantId: request.staff.restaurantId,
  };
}

export function requireAdmin(request: FastifyRequest): void {
  if (!request.staff || !['MASTER_ADMIN', 'MERCHANT'].includes(request.staff.role))
    throw new AppError(403, 'FORBIDDEN', 'forbidden');
}

/** Only explicitly supported same-application destinations may override landing. */
export function safeReturnPath(value: unknown, role: StaffRole): string | null {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    value.includes('%')
  )
    return null;
  const allowed =
    role === 'MASTER_ADMIN'
      ? [
          '/platform',
          '/platform/merchants',
          '/platform/end-users',
          '/platform/loyalty',
          '/platform/subscriptions',
          '/platform/plans',
          '/platform/purchases',
          '/platform/staff',
          '/platform/wallets',
          '/platform/audit',
        ]
      : [
          '/staff/stats',
          '/staff/scan',
          '/staff/design',
          '/staff/billing',
          '/staff/purchases',
          '/staff/customers',
        ];
  return allowed.includes(value) ? value : null;
}
