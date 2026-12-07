import { z } from 'zod';

export function testMongoUri(env: NodeJS.ProcessEnv = process.env): URL {
  if (env.NODE_ENV !== 'test')
    throw new Error('Disposable MongoDB is available only in test mode.');
  const parsed = z.string().url().parse(env.MONGODB_TEST_URI);
  const uri = new URL(parsed);
  const host = uri.hostname.toLowerCase();
  const database = decodeURIComponent(uri.pathname.slice(1));
  if (
    !['mongodb:', 'mongodb+srv:'].includes(uri.protocol) ||
    !database.endsWith('_test') ||
    uri.protocol !== 'mongodb+srv:' ||
    !host.endsWith('.mongodb.net')
  ) {
    throw new Error(
      'MONGODB_TEST_URI must target MongoDB Atlas and an isolated database ending in _test.',
    );
  }
  return uri;
}
