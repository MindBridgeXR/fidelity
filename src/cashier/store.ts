import type { PrismaClient, Prisma } from '@prisma/client';
import type { Document, Db } from 'mongodb';
import { mongoContext } from '../db/mongo.js';
export interface ScanSession extends Document {
  _id: string;
  merchantId: string;
  staffUserId: string;
  customerId: string;
  passId: string;
  programId: string;
  programRevision: number;
  passVersion: string;
  discountPct: number;
  tier: string;
  verifiedAt: string | null;
  verificationMode: 'MOBILE' | 'TEST';
  /** Historical test-session metadata only; never authorizes new confirmations. */
  verificationTestUntil?: string;
  createdAt: Date;
  expiresAt: Date;
  deleteAfter: Date;
  state: 'OPEN' | 'CONSUMED' | 'SUPERSEDED';
  confirmationId?: string;
}
export interface ConfirmationResult {
  confirmationId: string;
  customerName: string;
  appliedDiscountPct: number;
  previousTier: string;
  currentTier: string;
  currentDiscountPct: number;
  qualifyingPurchases: number;
  remainingPurchases: number;
  topTier: boolean;
  unlockedTier: boolean;
  confirmedAt: string;
  nextTier: string | null;
}
export interface LoyaltyConfirmation extends Document {
  verificationMode: 'MOBILE' | 'TEST';
  _id: string;
  id: string;
  merchantId: string;
  customerId: string;
  passId: string;
  staffUserId: string;
  customerName: string;
  staffName: string;
  createdAt: Date;
  programId: string;
  programRevision: number;
  tierRules: unknown;
  discountPct: number;
  grantedTier: string;
  idempotencyKey: string;
  inputHash: string;
  scanHash: string;
  result: ConfirmationResult;
}
export interface ConfirmationVoid extends Document {
  _id: string;
  id: string;
  merchantId: string;
  passId: string;
  confirmationId: string;
  actorId: string;
  createdAt: Date;
  reason: string;
  idempotencyKey: string;
  inputHash: string;
  result: {
    voidId: string;
    confirmationId: string;
    qualifyingPurchases: number;
    tier: string;
    discountPct: number;
    reversedPoints: number;
  };
}
export function cashierStore(db: PrismaClient | Prisma.TransactionClient) {
  const { database, session } = mongoContext(db);
  return {
    options: { session },
    scans: database.collection<ScanSession>('LoyaltyScanSession'),
    confirmations: database.collection<LoyaltyConfirmation>('LoyaltyConfirmation'),
    voids: database.collection<ConfirmationVoid>('LoyaltyConfirmationVoid'),
  };
}
export async function initializeCashierIndexes(db: Db) {
  await db
    .collection('LoyaltyScanSession')
    .createIndex({ deleteAfter: 1 }, { expireAfterSeconds: 0, name: 'loyalty_scan_cleanup' });
  await db.collection('LoyaltyConfirmation').createIndexes([
    { key: { idempotencyKey: 1 }, unique: true, name: 'loyalty_confirmation_key' },
    { key: { scanHash: 1 }, unique: true, name: 'loyalty_confirmation_scan' },
    { key: { merchantId: 1, createdAt: -1, id: -1 }, name: 'loyalty_confirmation_history' },
    { key: { passId: 1, createdAt: -1 }, name: 'loyalty_confirmation_pass' },
  ]);
  await db.collection('LoyaltyConfirmationVoid').createIndexes([
    { key: { confirmationId: 1 }, unique: true, name: 'loyalty_void_once' },
    { key: { idempotencyKey: 1 }, unique: true, name: 'loyalty_void_key' },
  ]);
}
