import 'dotenv/config';
import { createDb } from '../db/client.js';
import { resolveMongoUri } from '../db/target.js';

const db = createDb(resolveMongoUri());
try {
  const command = process.argv[2] ?? 'status';
  if (command === 'status') {
    const rows = await db.walletDelivery.groupBy({
      by: ['provider', 'status'],
      _count: { _all: true },
      _min: { availableAt: true },
    });
    console.info(
      JSON.stringify(
        rows.map((row) => ({
          provider: row.provider,
          status: row.status,
          count: row._count._all,
          earliestAvailable: row._min.availableAt,
        })),
        null,
        2,
      ),
    );
  } else if (command === 'retry-failed') {
    const result = await db.walletDelivery.updateMany({
      where: { status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, availableAt: new Date(), lastErrorCode: null },
    });
    console.info(JSON.stringify({ requeued: result.count }));
  } else throw new Error('INVALID_COMMAND');
} catch {
  console.error(
    'Wallet operation failed. Use status or retry-failed and check the selected database target.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
