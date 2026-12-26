import { z } from 'zod';
import { resolveMongoUri } from './db/target.js';

const optionalSecret = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().optional(),
);

export const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(1).default(0),
    BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(90).default(7),
    WALLET_POLL_INTERVAL_MS: z.coerce.number().int().min(20).max(60000).default(1000),
    WALLET_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    WALLET_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    ASSET_STORAGE: z.enum(['filesystem', 'database']).default('database'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    MONGODB_URI: z.string().url(),
    BASE_URL: z
      .string()
      .url()
      .refine((url) => /^https?:\/\//.test(url))
      .default('http://localhost:3000'),
    SESSION_SECRET: z.string().min(32).optional(),
    STRIP_CACHE_DIR: z.string().min(1).default('.cache/strips'),
    WALLET_MOCK: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    APPLE_PASS_TYPE_ID: optionalSecret,
    TWILIO_ACCOUNT_SID: optionalSecret,
    TWILIO_AUTH_TOKEN: optionalSecret,
    TWILIO_VERIFY_SERVICE_SID: optionalSecret,
    TWILIO_VERIFY_ALLOWED_COUNTRIES: z.string().default(''),
    TWILIO_VERIFY_CODE_TTL_SECONDS: z.coerce.number().int().min(120).max(86400).default(600),
    VERIFY_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(60).max(86400).default(3600),
    VERIFY_PHONE_SEND_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
    VERIFY_IP_SEND_LIMIT: z.coerce.number().int().min(1).max(1000).default(10),
    VERIFY_PHONE_CHECK_LIMIT: z.coerce.number().int().min(1).max(1000).default(15),
    VERIFY_IP_CHECK_LIMIT: z.coerce.number().int().min(1).max(10000).default(30),
    APPLE_TEAM_ID: optionalSecret,
    APPLE_SIGNER_CERT_PATH: optionalSecret,
    APPLE_SIGNER_KEY_PATH: optionalSecret,
    APPLE_SIGNER_KEY_PASSPHRASE: optionalSecret,
    APPLE_WWDR_CERT_PATH: optionalSecret,
    APPLE_SIGNER_CERT_BASE64: optionalSecret,
    APPLE_SIGNER_KEY_BASE64: optionalSecret,
    APPLE_WWDR_CERT_BASE64: optionalSecret,
    GOOGLE_WALLET_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    GOOGLE_ISSUER_ID: optionalSecret,
    GOOGLE_SERVICE_ACCOUNT_JSON_PATH: optionalSecret,
    GOOGLE_SERVICE_ACCOUNT_JSON: optionalSecret,
  })
  .superRefine((config, ctx) => {
    let origin: URL;
    try {
      origin = new URL(config.BASE_URL);
    } catch {
      return;
    }
    if (
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash ||
      origin.username ||
      origin.password ||
      (config.NODE_ENV === 'production' && origin.protocol !== 'https:')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['BASE_URL'],
        message: 'Use a root origin without credentials, path or query; production requires HTTPS.',
      });
    }
    if (
      config.NODE_ENV === 'production' &&
      (!config.SESSION_SECRET || config.SESSION_SECRET.startsWith('replace-with-'))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SECRET'],
        message: 'Set a random SESSION_SECRET for production.',
      });
    }
  });

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return configSchema.parse({ ...env, MONGODB_URI: resolveMongoUri(env) });
}
