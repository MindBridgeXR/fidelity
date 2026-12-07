export function publicWalletOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.hostname.endsWith('.localhost')
  )
    throw new Error('WALLET_PUBLIC_HTTPS_ORIGIN_REQUIRED');
  return url.origin;
}

/** Customer issuance must never use the reserved origins used in signing fixtures. */
export function issuanceOrigin(value: string): string {
  const origin = publicWalletOrigin(value);
  const host = new URL(origin).hostname.toLowerCase().replace(/\.$/, '');
  if (
    /\.(example|test|invalid|localhost|local)$/.test(host) ||
    /(^|\.)example\.(com|org|net)$/.test(host) ||
    !host.includes('.') ||
    /^[\d.]+$/.test(host) ||
    host.includes(':')
  )
    throw new Error('WALLET_PUBLIC_HTTPS_ORIGIN_REQUIRED');
  return origin;
}
