import 'dotenv/config';
import { hash } from 'bcryptjs';
import { z } from 'zod';
import { createDb } from '../db/client.js';
import { resolveMongoUri } from '../db/target.js';
import { emailSchema, passwordSchema } from '../commerce/schemas.js';
import { audit } from '../db/administration.js';

const db = createDb(resolveMongoUri());
try {
  const input = z
    .object({
      email: emailSchema,
      name: z.string().trim().min(1).max(120),
      password: passwordSchema,
    })
    .parse({
      email: process.env.FIDELITY_ADMIN_EMAIL,
      name: process.env.FIDELITY_ADMIN_NAME,
      password: process.env.FIDELITY_ADMIN_PASSWORD,
    });
  const passwordHash = await hash(input.password, 12);
  await db.$transaction(async (tx) => {
    const user = await tx.staffUser.create({
      data: { email: input.email, name: input.name, passwordHash, role: 'MASTER_ADMIN' },
    });
    await audit(tx, user.id, null, 'MASTER_ADMIN_BOOTSTRAPPED', user.id);
  });
  console.info('Master admin created. Sign in at /staff/login.');
} catch {
  console.error(
    'Bootstrap failed. Supply FIDELITY_ADMIN_EMAIL, FIDELITY_ADMIN_NAME and FIDELITY_ADMIN_PASSWORD (12 characters minimum, 72 bytes maximum). Existing accounts are never overwritten.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
