import type { PrismaClient, Prisma } from '@prisma/client';
import type { Document, Db } from 'mongodb';
import { mongoContext } from '../db/mongo.js';
import type { VerifyProblem } from './provider.js';
export interface Challenge extends Document {
  _id: string;
  pendingId: string;
  generation: string;
  merchantId: string;
  phoneE164: string;
  provider: string;
  status: 'SENDING' | 'SENT' | 'CHECKING' | 'UNKNOWN' | 'ERROR' | 'EXPIRED' | 'APPROVED';
  sid?: string;
  createdAt: Date;
  expiresAt: Date;
  providerExpiresAt?: Date;
  resendAt: Date;
  failedChecks: number;
  operation: string;
  busyUntil: Date;
  problem?: VerifyProblem;
  correlationId?: string;
}
export interface Approval extends Document {
  assurance?: 'TWILIO_VERIFY' | 'MOCK';
  _id: string;
  pendingId: string;
  generation: string;
  merchantId: string;
  phoneE164: string;
  challengeId: string;
  provider: string;
  sid: string;
  verifiedAt: Date;
  expiresAt: Date;
  consumedAt?: Date;
}
interface Limit extends Document {
  _id: string;
  send: Date[];
  check: Date[];
  expiresAt: Date;
}
interface ProviderAttempt extends Document {
  _id: string;
  failedChecks: number;
  operation: string;
  busyUntil: Date;
  unknown: boolean;
  expiresAt: Date;
}
export function verificationStore(db: PrismaClient | Prisma.TransactionClient) {
  const { database, session } = mongoContext(db);
  return {
    challenges: database.collection<Challenge>('EnrollmentChallenge'),
    approvals: database.collection<Approval>('EnrollmentApproval'),
    limits: database.collection<Limit>('EnrollmentVerifyLimit'),
    attempts: database.collection<ProviderAttempt>('EnrollmentProviderAttempt'),
    options: { session },
  };
}
export async function initializeVerificationIndexes(db: Db) {
  for (const name of [
    'EnrollmentChallenge',
    'EnrollmentApproval',
    'EnrollmentVerifyLimit',
    'EnrollmentProviderAttempt',
  ])
    await db
      .collection(name)
      .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'verification_expiry' });
  await db
    .collection('EnrollmentApproval')
    .createIndex(
      { provider: 1, sid: 1 },
      { unique: true, name: 'one_approval_per_provider_verification' },
    );
}
