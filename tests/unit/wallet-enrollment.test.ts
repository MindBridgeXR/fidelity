import { it, expect } from 'vitest';
import { issuanceOrigin } from '../../src/wallet/origin.js';
const origin = 'https://wallet.fidelity-demo.com';

it('rejects local, insecure, placeholder and malformed public origins', () => {
  for (const url of [
    'http://wallet.fidelity-demo.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://wallet.example',
    'https://wallet.example.',
    'https://example.com',
    'https://wallet.example.org',
    'https://wallet.example.test',
    `${origin}/path`,
    `${origin}/?token=x`,
  ])
    expect(() => issuanceOrigin(url)).toThrow();
  expect(issuanceOrigin(origin)).toBe(origin);
});
