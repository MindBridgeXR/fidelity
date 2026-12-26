import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { JWT } from 'google-auth-library';
import { walletobjects_v1 } from 'googleapis/build/src/apis/walletobjects/v1.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { LoyaltyClass, LoyaltyObject } from './payload.js';
import { publicWalletOrigin, issuanceOrigin } from './origin.js';
export { publicWalletOrigin } from './origin.js';

export interface GoogleWalletClient {
  readonly issuerId: string;
  getClass(id: string): Promise<void>;
  insertClass(value: LoyaltyClass): Promise<void>;
  patchClass(id: string, value: LoyaltyClass): Promise<void>;
  insertObject(value: LoyaltyObject): Promise<void>;
  patchObject(id: string, value: LoyaltyObject): Promise<void>;
  saveUrl(objectId: string): string;
}

export class GoogleRequestError extends Error {
  constructor(readonly status?: number) {
    super('GOOGLE_REQUEST_FAILED');
  }
}

export function retryableGoogleError(error: unknown): boolean {
  return (
    !(error instanceof GoogleRequestError) ||
    !error.status ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

const credentialsSchema = z.object({
  type: z.literal('service_account'),
  client_email: z.string().email(),
  private_key: z.string().min(1),
  private_key_id: z.string().min(1).optional(),
});

export function saveLinkSigner(credentials: unknown, baseUrl: string) {
  const parsed = credentialsSchema.parse(credentials);
  const key: KeyObject = createPrivateKey(parsed.private_key);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('GOOGLE_RSA_KEY_REQUIRED');
  }
  const origin = publicWalletOrigin(baseUrl);
  return (objectId: string, now = Math.floor(Date.now() / 1000)): string => {
    // Reference an already-created object: no customer name, phone, or QR token
    // goes into the URL, and it remains well below Google's safe link length.
    const header = Buffer.from(
      JSON.stringify({
        alg: 'RS256',
        typ: 'JWT',
        ...(parsed.private_key_id ? { kid: parsed.private_key_id } : {}),
      }),
    ).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        iss: parsed.client_email,
        aud: 'google',
        typ: 'savetowallet',
        iat: now,
        exp: now + 3600,
        origins: [origin],
        payload: { loyaltyObjects: [{ id: objectId }] },
      }),
    ).toString('base64url');
    const payload = `${header}.${claims}`;
    return `https://pay.google.com/gp/v/save/${payload}.${sign('RSA-SHA256', Buffer.from(payload), key).toString('base64url')}`;
  };
}

export async function createGoogleClient(config: Config): Promise<GoogleWalletClient | null> {
  if (!config.GOOGLE_WALLET_ENABLED || config.WALLET_MOCK) return null;
  const credentials = await loadGoogleCredentials(config);
  const issuerId = z.string().regex(/^\d+$/).parse(config.GOOGLE_ISSUER_ID);
  const saveUrl = saveLinkSigner(credentials, config.BASE_URL);
  const auth = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'],
    transporterOptions: { timeout: 10000, retry: false },
  });
  const api = new walletobjects_v1.Walletobjects({ auth });
  const requestOptions = { timeout: 10000, retry: false };
  async function request(operation: () => Promise<unknown>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      // SDK errors can contain bearer tokens, full request bodies and key data.
      const parsed = z.object({ response: z.object({ status: z.number() }) }).safeParse(error);
      throw new GoogleRequestError(parsed.success ? parsed.data.response.status : undefined);
    }
  }
  return {
    issuerId,
    saveUrl,
    getClass: (id) => request(() => api.loyaltyclass.get({ resourceId: id }, requestOptions)),
    insertClass: (value) =>
      request(() => api.loyaltyclass.insert({ requestBody: value }, requestOptions)),
    patchClass: (id, value) =>
      request(() => api.loyaltyclass.patch({ resourceId: id, requestBody: value }, requestOptions)),
    insertObject: (value) =>
      request(() => api.loyaltyobject.insert({ requestBody: value }, requestOptions)),
    patchObject: (id, value) =>
      request(() =>
        api.loyaltyobject.patch({ resourceId: id, requestBody: value }, requestOptions),
      ),
  };
}

/** Offline file/key validation. Never contacts Google or returns native error details. */
export async function loadGoogleCredentials(config: Config) {
  try {
    issuanceOrigin(config.BASE_URL);
    if (!config.GOOGLE_SERVICE_ACCOUNT_JSON_PATH || config.GOOGLE_SERVICE_ACCOUNT_JSON)
      throw new Error('FILE_REQUIRED');
    z.string().regex(/^\d+$/).parse(config.GOOGLE_ISSUER_ID);
    const credentials = credentialsSchema.parse(
      JSON.parse(await readFile(config.GOOGLE_SERVICE_ACCOUNT_JSON_PATH, 'utf8')),
    );
    saveLinkSigner(credentials, config.BASE_URL);
    return credentials;
  } catch {
    throw new Error('GOOGLE_CONFIGURATION_INVALID');
  }
}
