import { z } from 'zod';

const mongoUriSchema = z
  .string()
  .url()
  .refine((value) => value.startsWith('mongodb://') || value.startsWith('mongodb+srv://'), {
    message: 'Use a MongoDB connection URI.',
  })
  .refine((value) => Boolean(new URL(value).pathname.slice(1)), {
    message: 'MONGODB_URI must include a database name.',
  });

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

export function resolveMongoUri(env: NodeJS.ProcessEnv = process.env): string {
  const parsed = mongoUriSchema.safeParse(env.MONGODB_URI);
  if (!parsed.success) {
    throw new DatabaseConfigurationError(
      'Set MONGODB_URI to an authenticated MongoDB replica-set URI with a database name.',
    );
  }
  const uri = new URL(parsed.data);
  const database = decodeURIComponent(uri.pathname.slice(1));
  if (database === 'admin' || database === 'local' || database === 'config') {
    throw new DatabaseConfigurationError('MONGODB_URI must use an application database.');
  }
  return parsed.data;
}
