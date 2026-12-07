import { describe, expect, it } from 'vitest';
import {
  billingMinor,
  billingDecimal,
  coverageEnd,
  evaluateEntitlement,
} from '../../src/billing/domain.js';
import type { Agreement, Coverage, Grant } from '../../src/billing/store.js';
const agreement: Agreement = {
  _id: 'm',
  planId: 'p',
  planName: 'TEST',
  planRevision: 1,
  interval: 'MONTHLY',
  priceMinor: 10000,
  currency: 'QAR',
  graceDays: 7,
  startedAt: new Date('2030-01-01Z'),
  updatedAt: new Date('2030-01-01Z'),
  revision: 1,
  status: 'ACTIVE',
  cancelAtPeriodEnd: false,
  cancellationScheduledAt: null,
  paidThrough: null,
  graceDeadline: null,
};
const coverage: Coverage = {
  _id: 'payment',
  merchantId: 'm',
  startsAt: new Date('2030-01-01T00:00:00Z'),
  endsAt: new Date('2030-02-01T00:00:00Z'),
  active: true,
};
describe('manual billing boundaries and precision', () => {
  it('stores currency-aware integer minor units and rejects invalid precision', () => {
    expect(billingMinor('100.25', 'QAR')).toBe(10025);
    expect(billingMinor('1.123', 'TND')).toBe(1123);
    expect(billingMinor('12', 'JPY')).toBe(12);
    expect(billingMinor('1.123', 'KWD')).toBe(1123);
    expect(billingDecimal(1123, 'KWD')).toBe('1.123');
    for (const [amount, currency] of [
      ['1.234', 'QAR'],
      ['1.1', 'JPY'],
      ['-1', 'QAR'],
      ['0', 'QAR'],
      ['99999999999999999999', 'USD'],
      ['10', 'ZZZ'],
    ])
      expect(() => billingMinor(amount!, currency!)).toThrow();
  });
  it('uses calendar intervals and preserves month-end and leap-day coverage', () => {
    expect(coverageEnd(new Date('2030-01-31T00:00:00Z'), 'MONTHLY').toISOString()).toBe(
      '2030-02-28T00:00:00.000Z',
    );
    expect(coverageEnd(new Date('2030-02-28T00:00:00Z'), 'MONTHLY').toISOString()).toBe(
      '2030-03-31T00:00:00.000Z',
    );
    expect(coverageEnd(new Date('2028-02-29T00:00:00Z'), 'ANNUAL').toISOString()).toBe(
      '2029-02-28T00:00:00.000Z',
    );
  });
  it('enforces paid, grace, and cancellation boundaries using server time', () => {
    expect(evaluateEntitlement(true, null, [], [], new Date('2030-01-01Z')).available).toBe(false);
    expect(
      evaluateEntitlement(true, agreement, [coverage], [], new Date('2030-01-31T23:59:59Z')).status,
    ).toBe('PAID');
    expect(
      evaluateEntitlement(true, agreement, [coverage], [], new Date('2030-02-01T00:00:00Z')).status,
    ).toBe('GRACE');
    expect(
      evaluateEntitlement(true, agreement, [coverage], [], new Date('2030-02-07T23:59:59.999Z'))
        .available,
    ).toBe(true);
    expect(
      evaluateEntitlement(true, agreement, [coverage], [], new Date('2030-02-08T00:00:00Z'))
        .available,
    ).toBe(false);
    expect(
      evaluateEntitlement(
        true,
        { ...agreement, cancelAtPeriodEnd: true },
        [coverage],
        [],
        coverage.endsAt,
      ),
    ).toMatchObject({ available: false, status: 'CANCELED', graceDeadline: null });
  });
  it('does not activate future coverage early or grant grace for complimentary access', () => {
    expect(
      evaluateEntitlement(true, agreement, [coverage], [], new Date('2029-12-31Z')).status,
    ).toBe('SCHEDULED');
    const grant: Grant = {
      _id: 'g',
      merchantId: 'm',
      kind: 'COMPLIMENTARY',
      startsAt: new Date('2030-01-01Z'),
      expiresAt: new Date('2030-01-05Z'),
      reason: 'Demo',
      actorId: 'admin',
      createdAt: new Date(),
      key: 'k',
      inputHash: 'h',
    };
    expect(evaluateEntitlement(true, null, [], [grant], new Date('2030-01-04Z'))).toMatchObject({
      available: true,
      status: 'COMPLIMENTARY',
      paidThrough: null,
    });
    expect(evaluateEntitlement(true, null, [], [grant], grant.expiresAt)).toMatchObject({
      available: false,
      graceDeadline: null,
    });
    expect(evaluateEntitlement(false, null, [], [], new Date())).toMatchObject({
      available: true,
      status: 'LEGACY',
    });
  });
  it('joins contiguous renewals but does not bridge uncovered gaps', () => {
    const renewal = {
      ...coverage,
      _id: 'renewal',
      startsAt: coverage.endsAt,
      endsAt: new Date('2030-03-01Z'),
    };
    expect(
      evaluateEntitlement(true, agreement, [coverage, renewal], [], new Date('2030-01-15Z'))
        .paidThrough,
    ).toEqual(renewal.endsAt);
    const gap = { ...renewal, startsAt: new Date('2030-02-20Z') };
    expect(
      evaluateEntitlement(true, agreement, [coverage, gap], [], new Date('2030-02-15Z')).available,
    ).toBe(false);
  });
});
