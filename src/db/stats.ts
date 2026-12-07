import { qualifyingCount, isFullyRefunded } from '../commerce/tiers.js';
import { cashierStore } from '../cashier/store.js';
import { Prisma } from './compat.js';
import type { Prisma as PrismaTypes, PrismaClient } from '@prisma/client';

export async function restaurantStats(db: PrismaClient, restaurantId: string, now = new Date()) {
  return db.$transaction((tx) => readStats(tx, restaurantId, now), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    timeout: 15000,
  });
}

function localDay(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function precedingDays(today: string): string[] {
  const [year, month, day] = today.split('-').map(Number);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.UTC(year!, month! - 1, day! - 6 + index));
    return date.toISOString().slice(0, 10);
  });
}

async function readStats(db: PrismaTypes.TransactionClient, restaurantId: string, now: Date) {
  const restaurant = await db.restaurant.findUnique({
    where: { id: restaurantId },
    select: { timeZone: true },
  });
  if (!restaurant) throw new Error('RESTAURANT_NOT_FOUND');
  const today = localDay(now, restaurant.timeZone);
  const days = precedingDays(today);
  const oldest = new Date(`${days[0]}T00:00:00.000Z`);
  oldest.setUTCDate(oldest.getUTCDate() - 1);
  const customers = await db.customer.count({ where: { restaurantId } });
  const cards = await db.pass.findMany({ where: { customer: { restaurantId } } });
  const eligible = new Set(
    cards.filter((card) => card.tierProgressVersion === 1).map((card) => card.id),
  );
  const purchases = await db.purchase.findMany({
    where: { restaurantId },
    include: {
      lines: true,
      refunds: { include: { lines: true } },
      pass: { include: { customer: true } },
      staff: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const qualifying = purchases.filter(
    (purchase) => eligible.has(purchase.passId) && !isFullyRefunded(purchase),
  );
  const s = cashierStore(db);
  const visits = await s.confirmations
    .aggregate<{
      id: string;
      passId: string;
      createdAt: Date;
      customerName: string;
      staffName: string;
    }>(
      [
        { $match: { merchantId: restaurantId } },
        {
          $lookup: {
            from: 'LoyaltyConfirmationVoid',
            localField: 'id',
            foreignField: 'confirmationId',
            as: 'voids',
          },
        },
        { $match: { 'voids.0': { $exists: false } } },
      ],
      s.options,
    )
    .toArray();
  const activity = [
    ...qualifying.map((p) => ({
      id: p.id,
      createdAt: p.createdAt,
      customerName: p.pass.customer.name,
      staffName: p.staff.name,
    })),
    ...visits
      .filter((v) => eligible.has(v.passId))
      .map((v) => ({
        id: v.id,
        createdAt: v.createdAt,
        customerName: v.customerName,
        staffName: v.staffName,
      })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  const totalDrinks = cards.reduce((sum, card) => sum + qualifyingCount(card), 0);
  const last = activity[0];
  const recent = activity.slice(0, 10);
  const inWindow = activity.filter((event) => event.createdAt >= oldest && event.createdAt <= now);
  const counts = new Map(days.map((day) => [day, 0]));
  for (const event of inWindow) {
    const day = localDay(event.createdAt, restaurant.timeZone);
    if (counts.has(day)) counts.set(day, counts.get(day)! + 1);
  }
  return {
    today: counts.get(today) ?? 0,
    totalDrinks,
    customers,
    lastDrinkAt: last?.createdAt ?? null,
    timeZone: restaurant.timeZone,
    refreshedAt: now,
    weekly: days.map((day) => ({ day, drinks: counts.get(day) ?? 0 })),
    recent: recent.map((event) => ({
      id: event.id,
      createdAt: event.createdAt,
      customerName: event.customerName,
      staffName: event.staffName,
    })),
  };
}
