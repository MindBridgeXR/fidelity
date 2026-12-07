import { EventEmitter } from 'node:events';
import type { connect } from 'node:http2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApnsError, createApnsClient } from '../../src/wallet/apns.js';

const credentials = {
  passTypeId: 'pass.com.fidelity.test',
  teamId: 'TESTTEAM01',
  signerCert: Buffer.from('cert'),
  signerKey: Buffer.from('key'),
  wwdr: Buffer.from('wwdr'),
};
function transport(status: number | null, body = '') {
  const request = Object.assign(new EventEmitter(), { setEncoding: vi.fn(), end: vi.fn() });
  const session = Object.assign(new EventEmitter(), {
    request: vi.fn(() => request),
    destroy: vi.fn(),
  });
  const connection = vi.fn(() => session);
  request.end.mockImplementation(() => {
    if (status !== null)
      queueMicrotask(() => {
        request.emit('response', { ':status': status });
        request.emit('data', body);
        request.emit('end');
      });
  });
  return {
    client: createApnsClient(credentials, connection as unknown as typeof connect),
    request,
    session,
    connection,
  };
}
afterEach(() => vi.useRealTimers());

describe('certificate-authenticated APNs adapter', () => {
  it('uses production APNs, the pass certificate/topic and exactly an empty dictionary', async () => {
    const { client, connection, session, request } = transport(200);
    expect(await client.send('a'.repeat(64))).toBe('sent');
    expect(connection).toHaveBeenCalledWith('https://api.push.apple.com', {
      cert: Buffer.concat([credentials.signerCert, credentials.wwdr]),
      key: credentials.signerKey,
    });
    expect(session.request).toHaveBeenCalledWith(
      expect.objectContaining({
        ':method': 'POST',
        ':path': `/3/device/${'a'.repeat(64)}`,
        'apns-topic': credentials.passTypeId,
      }),
    );
    expect(request.end).toHaveBeenCalledWith('{}');
    expect(session.destroy).toHaveBeenCalledTimes(1);
    await client.close();
  });
  it.each([
    [410, '{"reason":"Unregistered"}'],
    [400, '{"reason":"BadDeviceToken"}'],
  ])('reports invalid tokens for %i', async (status, body) => {
    const { client } = transport(status as number, body as string);
    expect(await client.send('a'.repeat(64))).toBe('invalid-token');
    await client.close();
  });
  it.each([
    [429, true],
    [500, true],
    [403, false],
    [400, false],
  ])('classifies %i failures without leaking APNs response text', async (status, retryable) => {
    const { client } = transport(status as number, '{"reason":"Private customer detail"}');
    const error = await client.send('a'.repeat(64)).catch((error: unknown) => error);
    expect(error).toEqual(new ApnsError(retryable as boolean, status as number));
    expect(String(error)).not.toContain('Private customer detail');
    await client.close();
  });
  it('times out, closes the connection, and rejects calls after shutdown', async () => {
    vi.useFakeTimers();
    const { client, session } = transport(null);
    const result = client.send('a'.repeat(64)).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await result).toEqual(new ApnsError(true));
    expect(session.destroy).toHaveBeenCalledTimes(1);
    await client.close();
    await expect(client.send('a'.repeat(64))).rejects.toEqual(new ApnsError(false));
  });
  it('sanitizes transport errors', async () => {
    const { client, session } = transport(null);
    const result = client.send('a'.repeat(64)).catch((error: unknown) => error);
    session.emit('error', new Error('secret push token'));
    expect(await result).toEqual(new ApnsError(true));
    await client.close();
  });
});
