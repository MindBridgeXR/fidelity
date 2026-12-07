import type { PrismaClient } from '@prisma/client';
import type { Document } from 'mongodb';
import { mongoContext } from '../db/mongo.js';
import { billingStore } from '../billing/store.js';
import { evaluateEntitlement } from '../billing/domain.js';

export const collection = (db: PrismaClient, name: string) =>
  mongoContext(db).database.collection<Document & { _id: string }>(name);
export const literalSearch = (q: string) => ({
  $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  $options: 'i',
});
export async function serviceStates(db: PrismaClient, now = new Date()) {
  const s = billingStore(db);
  const [merchants, agreements, coverage, grants] = await Promise.all([
    collection(db, 'Restaurant')
      .find({}, { projection: { id: 1, billingPolicy: 1, name: 1, slug: 1, status: 1 } })
      .toArray(),
    s.agreements.find({}).toArray(),
    s.coverage.find({ active: true }).toArray(),
    s.grants.find({ expiresAt: { $gt: now } }).toArray(),
  ]);
  const agreementsById = new Map(agreements.map((a) => [a._id, a]));
  const periods = new Map<string, typeof coverage>(),
    access = new Map<string, typeof grants>();
  for (const p of coverage) {
    const items = periods.get(p.merchantId) ?? [];
    items.push(p);
    periods.set(p.merchantId, items);
  }
  for (const g of grants) {
    const items = access.get(g.merchantId) ?? [];
    items.push(g);
    access.set(g.merchantId, items);
  }
  return merchants.map((m) => ({
    id: String(m.id),
    name: String(m.name),
    slug: String(m.slug),
    status: String(m.status),
    service: evaluateEntitlement(
      m.billingPolicy === 'ENFORCED',
      agreementsById.get(m.id) ?? null,
      periods.get(m.id) ?? [],
      access.get(m.id) ?? [],
      now,
    ),
  }));
}
export async function companyOverview(db: PrismaClient, start: Date, end: Date, now = new Date()) {
  const date = { createdAt: { $gte: start, $lt: end } };
  const [merchants, memberships, purchaseTotals, refundTotals, failedWallets, loyaltyVisits] =
    await Promise.all([
      serviceStates(db, now),
      collection(db, 'Customer').countDocuments(),
      collection(db, 'Purchase')
        .aggregate<{ _id: string; count: number; totalMinor: number }>([
          { $match: date },
          { $group: { _id: '$currency', count: { $sum: 1 }, totalMinor: { $sum: '$totalMinor' } } },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
      collection(db, 'PurchaseRefund')
        .aggregate<{ _id: string; count: number; totalMinor: number }>([
          { $match: date },
          {
            $lookup: {
              from: 'Purchase',
              localField: 'purchaseId',
              foreignField: 'id',
              as: 'purchase',
            },
          },
          { $unwind: '$purchase' },
          {
            $group: {
              _id: '$purchase.currency',
              count: { $sum: 1 },
              totalMinor: { $sum: '$totalMinor' },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
      collection(db, 'WalletDelivery').countDocuments({ status: 'FAILED' }),
      collection(db, 'LoyaltyConfirmation')
        .aggregate<{ count: number }>([
          { $match: date },
          {
            $lookup: {
              from: 'LoyaltyConfirmationVoid',
              localField: 'id',
              foreignField: 'confirmationId',
              as: 'voids',
            },
          },
          { $match: { 'voids.0': { $exists: false } } },
          { $count: 'count' },
        ])
        .toArray(),
    ]);
  const statusCounts: Record<string, number> = {};
  for (const m of merchants)
    statusCounts[m.service.status] = (statusCounts[m.service.status] ?? 0) + 1;
  return {
    merchants: merchants.length,
    operational: merchants.filter((m) => m.status === 'ACTIVE').length,
    memberships,
    purchaseTotals,
    refundTotals,
    failedWallets,
    loyaltyConfirmations: loyaltyVisits[0]?.count ?? 0,
    statusCounts,
    nearingExpiry: merchants.filter(
      (m) =>
        m.service.paidThrough &&
        m.service.paidThrough > now &&
        m.service.paidThrough.getTime() <= now.getTime() + 7 * 86400000,
    ).length,
    grace: statusCounts.GRACE ?? 0,
  };
}
export async function directory(
  db: PrismaClient,
  name: string,
  filter: Document,
  offset: number,
  projection: Document,
) {
  const c = collection(db, name);
  const [rows, total] = await Promise.all([
    c.find(filter, { projection }).sort({ createdAt: -1, id: -1 }).skip(offset).limit(25).toArray(),
    c.countDocuments(filter),
  ]);
  return { rows, total };
}
