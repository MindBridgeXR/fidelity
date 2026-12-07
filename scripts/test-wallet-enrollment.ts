import 'dotenv/config';
import { spawn } from 'node:child_process';
import { testMongoUri } from './test-database.js';

// Derive only a disposable Atlas target, never pass the application's database to tests.
const target = new URL(process.env.MONGODB_TEST_URI ?? process.env.MONGODB_URI ?? '');
if (!process.env.MONGODB_TEST_URI) target.pathname = '/fidelity_wallet_test';
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'test',
  MONGODB_URI: target.toString(),
  MONGODB_TEST_URI: target.toString(),
};
// Integration fixtures supply synthetic providers/certificates, never the operator's credentials.
for (const key of Object.keys(env))
  if (key.startsWith('TWILIO_') || key.startsWith('APPLE_')) delete env[key];
testMongoUri(env);
const child = spawn(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--project',
    'unit',
    '--project',
    'integration',
    '--testTimeout=180000',
    '--hookTimeout=180000',
    '--maxWorkers=1',
    '--no-file-parallelism',
    '--reporter=verbose',
    ...(process.argv.length > 2
      ? process.argv.slice(2)
      : [
          'wallet-enrollment.test.ts',
          'sms-verification.test.ts',
          'verify-provider.test.ts',
          'pending-enrollment.test.ts',
          'apple.test.ts',
          'apple-signing-config.test.ts',
          'config-and-views.test.ts',
        ]),
  ],
  { env, stdio: 'inherit' },
);
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
