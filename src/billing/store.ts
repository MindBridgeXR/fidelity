import type { Db, Document } from 'mongodb';
import type { PrismaClient, Prisma } from '@prisma/client';
import { mongoContext } from '../db/mongo.js';

export type Interval = 'MONTHLY' | 'ANNUAL';
export interface Plan extends Document {
  _id: string;
  name: string;
  currency: string;
  monthlyMinor: number | null;
  annualMinor: number | null;
  status: 'ACTIVE' | 'ARCHIVED';
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}
export interface Agreement extends Document {
  _id: string;
  planId: string;
  planName: string;
  planRevision: number;
  interval: Interval;
  priceMinor: number;
  currency: string;
  graceDays: number;
  startedAt: Date;
  updatedAt: Date;
  revision: number;
  status: 'UNPAID' | 'ACTIVE' | 'CANCEL_AT_PERIOD_END';
  cancelAtPeriodEnd: boolean;
  cancellationScheduledAt: Date | null;
  paidThrough: Date | null;
  graceDeadline: Date | null;
}
export interface Payment extends Document {
  _id: string;
  merchantId: string;
  key: string;
  inputHash: string;
  amountMinor: number;
  currency: string;
  receivedAt: Date;
  coverageStart: Date;
  coverageEnd: Date;
  method: 'BANK_TRANSFER' | 'CASH' | 'OTHER';
  externalReference: string | null;
  notes: string;
  actorId: string;
  createdAt: Date;
  agreement: Agreement;
}
export interface Coverage extends Document {
  _id: string;
  merchantId: string;
  startsAt: Date;
  endsAt: Date;
  active: boolean;
}
export interface Reversal extends Document {
  _id: string;
  merchantId: string;
  paymentId: string;
  reason: string;
  actorId: string;
  createdAt: Date;
  key: string;
  inputHash: string;
}
export interface Grant extends Document {
  _id: string;
  merchantId: string;
  kind: 'COMPLIMENTARY' | 'OVERRIDE';
  startsAt: Date;
  expiresAt: Date;
  reason: string;
  actorId: string;
  createdAt: Date;
  key: string;
  inputHash: string;
}
export interface BillingNote extends Document {
  _id: string;
  merchantId: string;
  actorId: string;
  action: string;
  subjectId: string;
  reason: string;
  createdAt: Date;
}
export function billingStore(db: PrismaClient | Prisma.TransactionClient) {
  const { database, session } = mongoContext(db);
  return {
    options: { session },
    plans: database.collection<Plan>('BillingPlan'),
    planVersions: database.collection<Document & { _id: string }>('BillingPlanVersion'),
    agreementVersions: database.collection<Document & { _id: string }>(
      'SubscriptionAgreementVersion',
    ),
    agreements: database.collection<Agreement>('MerchantSubscription'),
    payments: database.collection<Payment>('ExternalPayment'),
    coverage: database.collection<Coverage>('ServiceCoverage'),
    reversals: database.collection<Reversal>('BillingReversal'),
    grants: database.collection<Grant>('ServiceGrant'),
    notes: database.collection<BillingNote>('BillingAuditNote'),
  };
}
export async function initializeBillingIndexes(db: Db) {
  await db.collection('BillingPlan').createIndex(
    { creationKey: 1 },
    {
      unique: true,
      partialFilterExpression: { creationKey: { $type: 'string' } },
      name: 'plan_creation_request_unique',
    },
  );
  await db.collection('ExternalPayment').createIndexes([
    { key: { merchantId: 1, key: 1 }, unique: true, name: 'payment_request_unique' },
    {
      key: { merchantId: 1, externalReference: 1, correctionOf: 1 },
      unique: true,
      name: 'payment_external_reference_unique',
      partialFilterExpression: { externalReference: { $type: 'string' } },
    },
  ]);
  await db.collection('ServiceCoverage').createIndex({ merchantId: 1, active: 1, startsAt: 1 });
  await db.collection('BillingReversal').createIndexes([
    { key: { merchantId: 1, paymentId: 1 }, unique: true, name: 'payment_reversal_unique' },
    { key: { merchantId: 1, key: 1 }, unique: true, name: 'reversal_request_unique' },
  ]);
  await db
    .collection('ServiceGrant')
    .createIndex({ merchantId: 1, key: 1 }, { unique: true, name: 'grant_request_unique' });
}
