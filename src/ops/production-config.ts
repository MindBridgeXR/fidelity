import { isAbsolute } from 'node:path';
import { loadConfig } from '../config.js';
import { issuanceOrigin } from '../wallet/origin.js';

export class ProductionConfigurationError extends Error {
  constructor(readonly setting: string) {
    super(`Production configuration requires ${setting}.`);
  }
}

/** Offline validation only: never connects to Atlas, Twilio, Apple or the worker. */
export function productionConfig(env: NodeJS.ProcessEnv) {
  const requireValue = (value: string | undefined, setting: string) => {
    if (!value || /^(replace-with-|YOUR-|<)/i.test(value))
      throw new ProductionConfigurationError(setting);
  };
  const config = loadConfig(env);
  if (config.NODE_ENV !== 'production' || config.HOST !== '0.0.0.0' || config.PORT !== 3000)
    throw new ProductionConfigurationError('the production container host/port');
  const origin = issuanceOrigin(config.BASE_URL);
  if (new URL(origin).host !== env.PUBLIC_HOST)
    throw new ProductionConfigurationError('matching PUBLIC_HOST and BASE_URL');
  if (config.TRUST_PROXY_HOPS !== 1 || config.ASSET_STORAGE !== 'database')
    throw new ProductionConfigurationError('one trusted Caddy hop and Atlas asset storage');
  const atlas = new URL(config.MONGODB_URI);
  if (atlas.protocol !== 'mongodb+srv:' || !atlas.hostname.endsWith('.mongodb.net'))
    throw new ProductionConfigurationError('an Atlas SRV connection');
  requireValue(atlas.username, 'an Atlas database username');
  requireValue(atlas.password, 'an Atlas database password');
  if (
    /^YOUR-/i.test(atlas.hostname) ||
    /^USERNAME$/i.test(atlas.username) ||
    /^PASSWORD$/i.test(atlas.password)
  )
    throw new ProductionConfigurationError('real Atlas connection settings');
  if (config.WALLET_MOCK) throw new ProductionConfigurationError('WALLET_MOCK=false');
  for (const key of [
    'SESSION_SECRET',
    'TWILIO_AUTH_TOKEN',
    'APPLE_SIGNER_KEY_PASSPHRASE',
    'APPLE_TEAM_ID',
    'APPLE_PASS_TYPE_ID',
  ] as const)
    requireValue(config[key], key);
  if (
    !/^AC[0-9a-f]{32}$/i.test(config.TWILIO_ACCOUNT_SID ?? '') ||
    !/^VA[0-9a-f]{32}$/i.test(config.TWILIO_VERIFY_SERVICE_SID ?? '')
  )
    throw new ProductionConfigurationError('Twilio account and Verify service identifiers');
  const countries = config.TWILIO_VERIFY_ALLOWED_COUNTRIES.split(',').map((c) => c.trim());
  if (!countries.length || countries.some((c) => !/^[A-Z]{2}$/.test(c)))
    throw new ProductionConfigurationError('approved Twilio destination countries');
  for (const key of [
    'APPLE_SIGNER_CERT_PATH',
    'APPLE_SIGNER_KEY_PATH',
    'APPLE_WWDR_CERT_PATH',
  ] as const) {
    requireValue(config[key], key);
    if (!isAbsolute(config[key]!)) throw new ProductionConfigurationError(`an absolute ${key}`);
  }
  if (
    config.APPLE_SIGNER_CERT_BASE64 ||
    config.APPLE_SIGNER_KEY_BASE64 ||
    config.APPLE_WWDR_CERT_BASE64
  )
    throw new ProductionConfigurationError(
      'read-only credential files instead of embedded PEM data',
    );
  if (
    config.GOOGLE_WALLET_ENABLED &&
    (!/^\d+$/.test(config.GOOGLE_ISSUER_ID ?? '') ||
      !config.GOOGLE_SERVICE_ACCOUNT_JSON_PATH ||
      !isAbsolute(config.GOOGLE_SERVICE_ACCOUNT_JSON_PATH) ||
      config.GOOGLE_SERVICE_ACCOUNT_JSON)
  )
    throw new ProductionConfigurationError(
      'a Google issuer string and absolute read-only credentials file',
    );
  return config;
}
