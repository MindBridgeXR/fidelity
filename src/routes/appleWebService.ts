import { timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  changedAppleSerials,
  registerApplePass,
  unregisterApplePass,
} from '../db/appleRegistrations.js';
import { AppError } from '../errors.js';
import { passTypeIdSchema } from '../wallet/apple.js';
import type { AppleDownload, AppleUpdates } from '../wallet/appleUpdates.js';
import type { WalletUpdates } from '../wallet/update.js';

const deviceIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._-]+$/);
const passParams = z.object({ passTypeId: passTypeIdSchema, serial: z.string().uuid() });
const deviceParams = passParams.extend({ deviceId: deviceIdSchema });
const collectionParams = z.object({ deviceId: deviceIdSchema, passTypeId: passTypeIdSchema });
const registrationBody = z
  .object({
    pushToken: z
      .string()
      .regex(/^[a-fA-F0-9]{2,1024}$/)
      .refine((value) => value.length % 2 === 0)
      .transform((value) => value.toLowerCase()),
  })
  .strict();
const sinceSchema = z
  .object({
    passesUpdatedSince: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^\d{1,19}$/)
        .transform(BigInt)
        .refine((value) => value <= 9223372036854775807n)
        .optional(),
    ),
  })
  .strict();
const emptyQuery = z.object({}).strict();

export function sendAppleDownload(reply: FastifyReply, download: AppleDownload) {
  reply.header('Cache-Control', 'private, no-store');
  reply.header('Pragma', 'no-cache');
  reply.header('ETag', download.etag);
  if (download.lastModified) reply.header('Last-Modified', download.lastModified);
  if (download.notModified) return reply.code(304).send();
  return reply
    .type('application/vnd.apple.pkpass')
    .header('Content-Disposition', 'attachment; filename="loyalty.pkpass"')
    .send(download.buffer);
}

export function appleWebService(app: FastifyInstance, db: PrismaClient, wallets: WalletUpdates) {
  const apple: AppleUpdates = wallets.apple;
  function requireService() {
    if (apple.mode !== 'live') throw new AppError(503, 'APPLE_UNAVAILABLE', 'appleUnavailable');
  }
  async function authenticate(
    request: FastifyRequest,
    reply: FastifyReply,
    params: z.infer<typeof passParams>,
  ) {
    requireService();
    const pass =
      params.passTypeId === apple.passTypeId
        ? await db.pass.findUnique({ where: { appleSerial: params.serial } })
        : null;
    const match = /^ApplePass ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
    const supplied = Buffer.from(match?.[1] ?? '');
    const expected = Buffer.from(pass?.appleAuthToken ?? '');
    if (
      !pass ||
      !match ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      reply.header('WWW-Authenticate', 'ApplePass');
      throw new AppError(401, 'APPLE_UNAUTHORIZED', 'appleUnauthorized');
    }
    return pass;
  }
  const rateLimit = { max: 120, timeWindow: '1 minute' };
  app.post(
    '/v1/devices/:deviceId/registrations/:passTypeId/:serial',
    { config: { rateLimit } },
    async (request, reply) => {
      const params = deviceParams.parse(request.params);
      emptyQuery.parse(request.query);
      const pass = await authenticate(request, reply, params);
      const { pushToken } = registrationBody.parse(request.body);
      const registration = await registerApplePass(db, pass.id, params.deviceId, pushToken);
      // Close the race where the card changed between download and registration.
      if (registration.inserted || registration.tokenChanged) wallets.wake();
      return reply.code(registration.inserted ? 201 : 200).send();
    },
  );
  app.delete(
    '/v1/devices/:deviceId/registrations/:passTypeId/:serial',
    { config: { rateLimit } },
    async (request, reply) => {
      const params = deviceParams.parse(request.params);
      emptyQuery.parse(request.query);
      const pass = await authenticate(request, reply, params);
      await unregisterApplePass(db, pass.id, params.deviceId);
      return reply.code(200).send();
    },
  );
  app.get(
    '/v1/devices/:deviceId/registrations/:passTypeId',
    { config: { rateLimit } },
    async (request, reply) => {
      requireService();
      const { deviceId, passTypeId } = collectionParams.parse(request.params);
      const { passesUpdatedSince } = sinceSchema.parse(request.query);
      if (passTypeId !== apple.passTypeId) return reply.code(404).send();
      // The device-library ID is this endpoint's shared secret. Apple does not
      // supply a per-pass Authorization header when requesting a collection.
      const rows = await changedAppleSerials(db, deviceId, passesUpdatedSince);
      if (!rows.length) return reply.code(204).send();
      return {
        serialNumbers: rows.map((row) => row.serial),
        lastUpdated: rows[rows.length - 1]!.tag.toString(),
      };
    },
  );
  app.get('/v1/passes/:passTypeId/:serial', { config: { rateLimit } }, async (request, reply) => {
    const params = passParams.parse(request.params);
    emptyQuery.parse(request.query);
    const pass = await authenticate(request, reply, params);
    return sendAppleDownload(
      reply,
      await apple.download(pass.token, {
        ifModifiedSince: request.headers['if-modified-since'],
        ifNoneMatch: request.headers['if-none-match'],
      }),
    );
  });
  app.post(
    '/v1/log',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      emptyQuery.parse(request.query);
      const { logs } = z
        .object({ logs: z.array(z.string().max(2000)).max(50) })
        .strict()
        .parse(request.body);
      request.log.info(
        { code: 'APPLE_CLIENT_LOG', count: logs.length },
        'Apple Wallet client reported diagnostics',
      );
      return reply.code(200).send();
    },
  );
}
