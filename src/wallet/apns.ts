import { connect } from 'node:http2';
import type { AppleCredentials } from './apple.js';

export interface ApnsClient {
  send(pushToken: string): Promise<'sent' | 'invalid-token'>;
  close(): Promise<void>;
}

export class ApnsError extends Error {
  constructor(
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super('APNS_REQUEST_FAILED');
  }
}
export const retryableApnsError = (error: unknown) =>
  !(error instanceof ApnsError) || error.retryable;

export function createApnsClient(
  credentials: AppleCredentials,
  connection: typeof connect = connect,
): ApnsClient {
  const active = new Set<Promise<'sent' | 'invalid-token'>>();
  let closed = false;
  return {
    send(pushToken) {
      if (closed) return Promise.reject(new ApnsError(false));
      const work = new Promise<'sent' | 'invalid-token'>((resolve, reject) => {
        // Wallet passes use the production APNs service and the pass certificate.
        let session: ReturnType<typeof connect>;
        try {
          session = connection('https://api.push.apple.com', {
            cert: Buffer.concat([credentials.signerCert, credentials.wwdr]),
            key: credentials.signerKey,
          });
        } catch {
          reject(new ApnsError(true));
          return;
        }
        let finished = false;
        let status = 0;
        let body = '';
        const finish = (error?: ApnsError, result: 'sent' | 'invalid-token' = 'sent') => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          session.destroy();
          if (error) reject(error);
          else resolve(result);
        };
        const timer = setTimeout(() => finish(new ApnsError(true)), 10000);
        timer.unref();
        session.on('error', () => finish(new ApnsError(true)));
        let request;
        try {
          request = session.request({
            ':method': 'POST',
            ':path': `/3/device/${pushToken}`,
            'apns-topic': credentials.passTypeId,
            'apns-priority': '5',
            'apns-expiration': '0',
            'content-type': 'application/json',
          });
        } catch {
          finish(new ApnsError(true));
          return;
        }
        request.on('response', (headers) => {
          status = Number(headers[':status']);
        });
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 4096) finish(new ApnsError(true));
        });
        request.on('error', () => finish(new ApnsError(true)));
        request.on('end', () => {
          if (status === 200) return finish();
          let reason = '';
          try {
            reason = (JSON.parse(body) as { reason?: string }).reason ?? '';
          } catch {
            /* Sanitized below. */
          }
          if (status === 410 || (status === 400 && reason === 'BadDeviceToken'))
            return finish(undefined, 'invalid-token');
          finish(
            new ApnsError(
              status === 0 || status === 408 || status === 429 || status >= 500,
              status,
            ),
          );
        });
        request.on('close', () => {
          if (!finished) finish(new ApnsError(true));
        });
        request.end('{}');
      });
      active.add(work);
      void work.then(
        () => active.delete(work),
        () => active.delete(work),
      );
      return work;
    },
    async close() {
      closed = true;
      await Promise.allSettled(active);
    },
  };
}
