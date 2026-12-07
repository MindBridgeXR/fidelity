import type { Db, Document } from 'mongodb';
import type { PrismaClient, Prisma } from '@prisma/client';
import { mongoContext } from '../db/mongo.js';
export interface PendingEnrollment extends Document {
  _id: string;
  merchantId: string;
  phoneE164: string;
  name: string;
  email: string | null;
  generation: string;
  createdAt: Date;
  expiresAt: Date;
  status: 'PENDING' | 'COMPLETED';
  customerId?: string;
  completedAt?: Date;
  verificationApprovalId?: string;
  sendAttempts?: number;
  handoffHash?: string;
  handoffExpiresAt?: Date;
}
export function enrollmentStore(db: PrismaClient | Prisma.TransactionClient) {
  const { database, session } = mongoContext(db);
  return {
    pending: database.collection<PendingEnrollment>('PendingEnrollment'),
    options: { session },
  };
}
export async function initializeEnrollmentIndexes(db: Db) {
  await db.collection('PendingEnrollment').createIndexes([
    { key: { expiresAt: 1 }, expireAfterSeconds: 0, name: 'pending_enrollment_expiry' },
    { key: { merchantId: 1, phoneE164: 1 }, name: 'pending_enrollment_membership' },
  ]);
}
