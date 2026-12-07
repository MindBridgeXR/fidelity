import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { enroll } from '../../src/db/enroll.js';
import { confirmDrink } from '../../src/db/drinks.js';
import { restaurantStats } from '../../src/db/stats.js';
import { requestWalletDelivery } from '../../src/db/walletDelivery.js';
import { failNextMongoOperationForTests } from '../../src/db/mongo.js';
import {
  DeliveryWorker,
  type DeliveryHandler,
  type DeliveryOptions,
} from '../../src/wallet/delivery.js';
import { seedRestaurant } from '../helpers/merchant.js';
import { isolatedDatabase } from '../helpers/database.js';
import { staffLogin } from '../helpers/staff-login.js';

describe('Durable wallet delivery and final hardening', () => {
  let workspace: Awaited<ReturnType<typeof isolatedDatabase>>;
  let restaurantId: string;
  let staffId: string;
  let logs = '';
  let sequence = 0;
  const workers: DeliveryWorker[] = [];
  const apps: FastifyInstance[] = [];
  const logger = pino(
    new Writable({
      write(chunk, _encoding, done) {
        logs += String(chunk);
        done();
      },
    }),
  );
  beforeAll(async () => {
    workspace = await isolatedDatabase();
  });
  beforeEach(async () => {
    logs = '';
    await workspace.db.walletDelivery.updateMany({
      data: { status: 'SUCCEEDED', leaseToken: null, lockedUntil: null },
    });
    const restaurant = await seedRestaurant(workspace.db, {
      slug: `hardening-${++sequence}`,
      name: 'Stats Café',
      timeZone: 'America/New_York',
      cooldownSeconds: 0,
      staff: [
        {
          name: 'Sara',
          email: `stats-${sequence}@example.com`,
          password: 'stats-test-password',
          role: 'MERCHANT',
        },
      ],
    });
    restaurantId = restaurant.id;
    staffId = (
      await workspace.db.staffUser.findUniqueOrThrow({
        where: { email: `stats-${sequence}@example.com` },
      })
    ).id;
  });
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.close()));
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });
  afterAll(async () => {
    await workspace?.cleanup();
  });
  const newPass = () => enroll(workspace.db, restaurantId, 'Private Customer', '+97455123456');
  const actor = () => ({ id: staffId, restaurantId });
  function worker(
    run: DeliveryHandler['run'],
    options: DeliveryOptions = {},
    retryable = () => true,
  ) {
    const result = new DeliveryWorker(workspace.db, { GOOGLE: { run, retryable } }, logger, {
      baseDelayMs: 20,
      pollIntervalMs: 10,
      concurrency: 1,
      ...options,
    });
    workers.push(result);
    return result;
  }

  it('commits wallet intents with enrollment and confirmation, without duplicating a replay', async () => {
    const pass = await newPass();
    const initial = await workspace.db.walletDelivery.findMany({ where: { passId: pass.id } });
    expect(initial.map((job) => job.provider).sort()).toEqual(['APPLE', 'GOOGLE']);
    expect(initial.every((job) => job.status === 'PENDING' && job.revision === 1n)).toBe(true);
    const key = randomUUID();
    const first = await confirmDrink(workspace.db, actor(), pass.token, key);
    const after = await workspace.db.walletDelivery.findMany({ where: { passId: pass.id } });
    expect(after.every((job) => job.revision === 2n)).toBe(true);
    expect(await confirmDrink(workspace.db, actor(), pass.token, key)).toEqual(first);
    expect(
      (await workspace.db.walletDelivery.findMany({ where: { passId: pass.id } })).every(
        (job) => job.revision === 2n,
      ),
    ).toBe(true);
  });

  it('rolls back the drink and pass version when persisting the delivery intent fails', async () => {
    const pass = await newPass();
    await workspace.db.walletDelivery.deleteMany({ where: { passId: pass.id } });
    failNextMongoOperationForTests('walletDelivery.create');
    await expect(confirmDrink(workspace.db, actor(), pass.token, randomUUID())).rejects.toThrow();
    expect(await workspace.db.drinkEvent.count({ where: { passId: pass.id } })).toBe(0);
    expect((await workspace.db.pass.findUniqueOrThrow({ where: { id: pass.id } })).updateTag).toBe(
      pass.updateTag,
    );
    expect(await workspace.db.walletDelivery.count({ where: { passId: pass.id } })).toBe(0);
    const before = await workspace.db.customer.count();
    failNextMongoOperationForTests('walletDelivery.create');
    await expect(
      enroll(workspace.db, restaurantId, 'Another Customer', '+97455123457'),
    ).rejects.toThrow();
    expect(await workspace.db.customer.count()).toBe(before);
  });

  it('recovers a pending retry after the original worker closes', async () => {
    const pass = await newPass();
    const first = worker(async () => {
      throw new Error('Private Customer secret');
    });
    const claimed = (await first.claim())!;
    await first.perform(claimed);
    expect(
      (await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: claimed.id } })).status,
    ).toBe('PENDING');
    await first.close();
    const run = vi.fn().mockResolvedValue(undefined);
    const replacement = worker(run);
    replacement.start();
    await vi.waitFor(
      async () =>
        expect(
          (await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: claimed.id } }))
            .status,
        ).toBe('SUCCEEDED'),
      { timeout: 3000 },
    );
    expect(run).toHaveBeenCalledWith(pass.id);
    expect(logs).not.toContain('Private Customer secret');
  });

  it('claims each job once and recovers a crashed worker after lease expiry', async () => {
    await newPass();
    const one = worker(async () => {});
    const two = worker(async () => {});
    const claims = await Promise.all([one.claim(), two.claim()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const original = claims.find(Boolean)!;
    expect(await two.claim()).toBeNull();
    await workspace.db.walletDelivery.update({
      where: { id: original.id },
      data: { lockedUntil: new Date(0) },
    });
    const recovered = (await two.claim())!;
    expect(recovered.id).toBe(original.id);
    expect(recovered.leaseToken).not.toBe(original.leaseToken);
    await two.perform(recovered);
    expect(
      (await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: original.id } })).status,
    ).toBe('SUCCEEDED');
  });

  it('coalesces changes during delivery and sends the latest ledger state afterward', async () => {
    const pass = await newPass();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const observed: number[] = [];
    const w = worker(async (id) => {
      observed.push(await workspace.db.drinkEvent.count({ where: { passId: id } }));
      if (observed.length === 1) await gate;
    });
    const original = (await w.claim())!;
    const processing = w.perform(original);
    try {
      await vi.waitFor(() => expect(observed).toEqual([0]));
      await confirmDrink(workspace.db, actor(), pass.token, randomUUID());
      await confirmDrink(workspace.db, actor(), pass.token, randomUUID());
    } finally {
      release();
    }
    await processing;
    const pending = await workspace.db.walletDelivery.findUniqueOrThrow({
      where: { id: original.id },
    });
    expect(pending).toMatchObject({ status: 'PENDING', attempts: 0, revision: 3n });
    await w.perform((await w.claim())!);
    expect(observed).toEqual([0, 2]);
  });

  it('renews a lease while delivery is active and drains active work on shutdown', async () => {
    await newPass();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;
    const w = worker(
      async () => {
        started = true;
        await gate;
      },
      { leaseMs: 1200 },
    );
    w.start();
    let closing: Promise<void> | undefined;
    let closed = false;
    try {
      await vi.waitFor(() => expect(started).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 1600));
      expect(await worker(async () => {}).claim()).toBeNull();
      closing = w.close().then(() => {
        closed = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(closed).toBe(false);
    } finally {
      release();
      await closing;
    }
    expect(closed).toBe(true);
  });

  it('retains a failed job when repeated crashes exhaust the attempt budget', async () => {
    await newPass();
    const w = worker(async () => {}, { maxAttempts: 1 });
    const job = (await w.claim())!;
    await workspace.db.walletDelivery.update({
      where: { id: job.id },
      data: { lockedUntil: new Date(0) },
    });
    expect(await w.claim()).toBeNull();
    expect(
      await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({ status: 'FAILED', lastErrorCode: 'LEASE_EXPIRED', attempts: 1 });
  });

  it('does not let an old acknowledgement overwrite a reclaimed lease', async () => {
    await newPass();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const oldWorker = worker(async () => gate, { leaseMs: 300000 });
    const newWorker = worker(async () => {});
    const old = (await oldWorker.claim())!;
    const work = oldWorker.perform(old);
    let fresh;
    try {
      await workspace.db.walletDelivery.update({
        where: { id: old.id },
        data: { lockedUntil: new Date(0) },
      });
      fresh = (await newWorker.claim())!;
      expect(fresh.leaseToken).not.toBe(old.leaseToken);
    } finally {
      release();
    }
    await work;
    expect(
      (await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: old.id } })).leaseToken,
    ).toBe(fresh!.leaseToken);
    await newWorker.perform(fresh!);
  });

  it('keeps permanent/exhausted failures inspectable and resets them for a newer update', async () => {
    const pass = await newPass();
    const w = worker(
      async () => {
        throw new Error('private failure detail');
      },
      { maxAttempts: 1 },
    );
    const job = (await w.claim())!;
    await w.perform(job);
    expect(
      await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({ status: 'FAILED', lastErrorCode: 'TRANSIENT_PROVIDER_FAILURE' });
    expect(await w.claim()).toBeNull();
    await workspace.db.$transaction((tx) => requestWalletDelivery(tx, pass.id, ['GOOGLE']));
    expect(
      await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } }),
    ).toMatchObject({ status: 'PENDING', attempts: 0, revision: 2n, lastErrorCode: null });
    const permanent = worker(
      async () => {
        throw new Error('private');
      },
      {},
      () => false,
    );
    await permanent.perform((await permanent.claim())!);
    expect(
      (await workspace.db.walletDelivery.findUniqueOrThrow({ where: { id: job.id } }))
        .lastErrorCode,
    ).toBe('PERMANENT_PROVIDER_FAILURE');
  });

  it.each([
    ['2026-03-08T12:00:00Z', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
    ['2026-11-01T12:00:00Z', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
  ])('uses local-day boundaries across DST at %s', async (now, start, end) => {
    const pass = await newPass();
    const times = [Date.parse(start) - 1, Date.parse(start), Date.parse(end) - 1, Date.parse(end)];
    await workspace.db.drinkEvent.createMany({
      data: times.map((time) => ({
        passId: pass.id,
        staffUserId: staffId,
        idempotencyKey: randomUUID(),
        createdAt: new Date(time),
      })),
    });
    const stats = await restaurantStats(workspace.db, restaurantId, new Date(now));
    expect(stats.today).toBe(2);
    expect(stats.timeZone).toBe('America/New_York');
    expect(stats.lastDrinkAt?.toISOString()).toBe(new Date(end).toISOString());
  });

  it('serves scoped, bilingual statistics behind staff authentication', async () => {
    const app = await buildApp({
      db: workspace.db,
      config: loadConfig({
        MONGODB_URI: workspace.url,
        NODE_ENV: 'test',
        STRIP_CACHE_DIR: workspace.cacheDir,
        LOG_LEVEL: 'silent',
      }),
    });
    apps.push(app);
    expect((await app.inject('/staff/stats')).statusCode).toBe(303);
    const headers = await staffLogin(app, `stats-${sequence}@example.com`, 'stats-test-password');
    const empty = await app.inject({ url: '/staff/stats', headers });
    expect(empty.body).toContain('No drinks have been confirmed yet');
    const pass = await newPass();
    await confirmDrink(workspace.db, actor(), pass.token, randomUUID());
    const another = await seedRestaurant(workspace.db, {
      slug: `other-${sequence}`,
      name: 'Other Café',
    });
    const foreign = await enroll(workspace.db, another.id, 'Foreign Customer', '+97455123456');
    await workspace.db.drinkEvent.createMany({
      data: Array.from({ length: 3 }, () => ({
        passId: foreign.id,
        staffUserId: staffId,
        idempotencyKey: randomUUID(),
      })),
    });
    const stats = await app.inject({ url: '/staff/stats?lang=ar', headers });
    expect(stats.statusCode).toBe(200);
    expect(stats.body).toContain('data-count="1"');
    expect(stats.body).toContain('dir="rtl"');
    expect(stats.body).toContain('المشروبات المؤكدة اليوم');
    expect(stats.body).not.toContain('Foreign Customer');
    expect(stats.body).not.toContain('55123456');
    expect(stats.headers['cache-control']).toBe('no-store');
    expect((await app.inject('/api/staff/stats')).statusCode).toBe(401);
    const dashboard = await app.inject({ url: '/api/staff/stats', headers });
    expect(dashboard.statusCode).toBe(200);
    expect(dashboard.json()).toMatchObject({ today: 1, totalDrinks: 1, customers: 1 });
    expect(dashboard.json().weekly).toHaveLength(7);
    expect(dashboard.json().recent).toHaveLength(1);
    expect(dashboard.body).not.toContain('Foreign Customer');
    expect(dashboard.body).not.toContain('55123456');
    expect(dashboard.headers['cache-control']).toBe('no-store');
    expect((await app.inject('/api/not-found')).json().error).toBe('NOT_FOUND');
  });

  it('trusts forwarded client addresses only when explicitly configured', async () => {
    for (const hops of ['0', '1']) {
      const app = await buildApp({
        db: workspace.db,
        config: loadConfig({
          MONGODB_URI: workspace.url,
          LOG_LEVEL: 'silent',
          TRUST_PROXY_HOPS: hops,
        }),
      });
      apps.push(app);
      app.get('/test-address', async (request) => ({ ip: request.ip, protocol: request.protocol }));
      const result = await app.inject({
        url: '/test-address',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': '198.51.100.5', 'x-forwarded-proto': 'https' },
      });
      expect(result.json()).toEqual(
        hops === '0'
          ? { ip: '127.0.0.1', protocol: 'http' }
          : { ip: '198.51.100.5', protocol: 'https' },
      );
    }
  });

  it('revokes existing sessions when onboarding rewrites staff credentials', async () => {
    const app = await buildApp({
      db: workspace.db,
      config: loadConfig({ MONGODB_URI: workspace.url, LOG_LEVEL: 'silent' }),
    });
    apps.push(app);
    const headers = await staffLogin(app, `stats-${sequence}@example.com`, 'stats-test-password');
    await seedRestaurant(workspace.db, {
      slug: `hardening-${sequence}`,
      name: 'Stats Café',
      staff: [
        { name: 'Sara', email: `stats-${sequence}@example.com`, password: 'replacement-password' },
      ],
    });
    expect((await app.inject({ url: '/staff/stats', headers })).statusCode).toBe(303);
    const refreshed = await staffLogin(
      app,
      `stats-${sequence}@example.com`,
      'replacement-password',
    );
    expect((await app.inject({ url: '/staff/stats', headers: refreshed })).statusCode).toBe(200);
  });
});
