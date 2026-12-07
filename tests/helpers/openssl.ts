import { existsSync } from 'node:fs';

export function opensslExecutable(): string {
  if (process.env.OPENSSL_BIN) return process.env.OPENSSL_BIN;
  const gitOpenSSL = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
  return process.platform === 'win32' && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl';
}
