import type { PrismaClient, WalletDelivery, WalletProvider } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import {
  acknowledgeWalletDelivery,
  claimWalletDelivery,
  renewWalletLease,
} from '../db/walletDelivery.js';

export interface DeliveryOptions {
  baseDelayMs?: number;
  maxAttempts?: number;
  pollIntervalMs?: number;
  leaseMs?: number;
  concurrency?: number;
}
export interface DeliveryHandler {
  run(passId: string): Promise<void>;
  retryable(error: unknown): boolean;
}

export class DeliveryWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private pumping?: Promise<void>;
  private readonly active = new Set<Promise<void>>();
  private stopped = true;
  private closed = false;
  private draining?: Promise<number>;
  private readonly providers: WalletProvider[];
  readonly options: Required<DeliveryOptions>;

  constructor(
    private readonly db: PrismaClient,
    private readonly handlers: Partial<Record<WalletProvider, DeliveryHandler>>,
    private readonly logger: FastifyBaseLogger,
    options: DeliveryOptions = {},
  ) {
    this.providers = Object.keys(handlers) as WalletProvider[];
    this.options = {
      baseDelayMs: options.baseDelayMs ?? 1000,
      maxAttempts: options.maxAttempts ?? 5,
      pollIntervalMs: options.pollIntervalMs ?? Math.min(1000, options.baseDelayMs ?? 1000),
      leaseMs: options.leaseMs ?? 120000,
      concurrency: options.concurrency ?? 2,
    };
  }

  start() {
    if (this.closed) return;
    this.stopped = false;
    this.wake();
  }

  /** A bounded batch for request/cron runtimes; no polling timer survives it. */
  drain(options: { maxJobs?: number; budgetMs?: number } = {}): Promise<number> {
    if (this.closed) return Promise.resolve(0);
    if (this.draining) return this.draining;
    this.draining = this.runBatch(options.maxJobs ?? 4, options.budgetMs ?? 180000).finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private async runBatch(maxJobs: number, budgetMs: number) {
    const deadline = Date.now() + budgetMs;
    let processed = 0;
    while (!this.closed && processed < maxJobs && Date.now() < deadline) {
      const job = await this.claim();
      if (!job) break;
      const work = this.perform(job);
      this.active.add(work);
      try {
        await work;
        processed++;
      } finally {
        this.active.delete(work);
      }
    }
    return processed;
  }

  wake(): void {
    if (this.stopped || !this.providers.length) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.pumping)
        this.pumping = this.pump().finally(() => {
          this.pumping = undefined;
          this.schedule();
        });
    }, 0);
    this.timer.unref();
  }

  private schedule() {
    if (this.stopped || this.timer || !this.providers.length) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.wake();
    }, this.options.pollIntervalMs);
    this.timer.unref();
  }

  async claim(): Promise<WalletDelivery | null> {
    if (!this.providers.length) return null;
    const { job, exhausted } = await claimWalletDelivery(
      this.db,
      this.providers,
      this.options.maxAttempts,
      this.options.leaseMs,
    );
    if (exhausted)
      this.logger.warn(
        { code: 'WALLET_LEASE_EXHAUSTED', count: exhausted },
        'Wallet deliveries exhausted their retry budget',
      );
    return job;
  }

  private async pump() {
    try {
      while (!this.stopped && this.active.size < this.options.concurrency) {
        const job = await this.claim();
        if (!job) break;
        const running = this.perform(job);
        this.active.add(running);
        void running.then(() => {
          this.active.delete(running);
          this.wake();
        });
      }
    } catch {
      this.logger.error({ code: 'WALLET_WORKER_DB_FAILED' }, 'Wallet delivery polling failed');
    }
  }

  async perform(job: WalletDelivery): Promise<void> {
    const handler = this.handlers[job.provider]!;
    let heartbeatRunning = false;
    let heartbeatWork: Promise<unknown> = Promise.resolve();
    const heartbeat = setInterval(
      () => {
        if (heartbeatRunning) return;
        heartbeatRunning = true;
        heartbeatWork = renewWalletLease(this.db, job, this.options.leaseMs)
          .catch(() => {
            this.logger.error(
              { code: 'WALLET_LEASE_RENEWAL_FAILED', jobId: job.id },
              'Wallet delivery lease renewal failed',
            );
          })
          .finally(() => {
            heartbeatRunning = false;
          });
      },
      Math.max(10, Math.floor(this.options.leaseMs / 3)),
    );
    heartbeat.unref();
    try {
      let success = false;
      let retryable = false;
      try {
        await handler.run(job.passId);
        success = true;
      } catch (error) {
        retryable = handler.retryable(error);
      }
      const status = await acknowledgeWalletDelivery(this.db, {
        job,
        success,
        retryable,
        maxAttempts: this.options.maxAttempts,
        baseDelayMs: this.options.baseDelayMs,
      });
      if (status) {
        const fields = {
          code: 'WALLET_DELIVERY_RESULT',
          provider: job.provider,
          jobId: job.id,
          attempt: job.attempts,
          status,
        };
        if (success) this.logger.info(fields, 'Wallet delivery completed');
        else this.logger.warn(fields, 'Wallet delivery failed');
      }
    } catch {
      // Leave the lease intact when acknowledgement fails. Another worker can
      // reclaim it after expiry, including after a process restart.
      this.logger.error(
        { code: 'WALLET_ACK_FAILED', jobId: job.id },
        'Wallet delivery acknowledgement failed',
      );
    } finally {
      clearInterval(heartbeat);
      await heartbeatWork;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.pumping;
    await this.draining;
    await Promise.allSettled(this.active);
  }
}
