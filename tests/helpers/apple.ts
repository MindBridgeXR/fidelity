import { generateKeyPairSync } from 'node:crypto';
import forge from 'node-forge';
import { validateAppleCredentials } from '../../src/wallet/apple.js';
import type { ApnsClient } from '../../src/wallet/apns.js';

export const testPassTypeId = 'pass.com.fidelity.test';
export const testTeamId = 'TESTTEAM01';

export function testCertificates() {
  const keys = () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    return {
      privatePem,
      privateKey: forge.pki.privateKeyFromPem(privatePem),
      publicKey: forge.pki.publicKeyFromPem(publicPem),
    };
  };
  const rootKeys = keys();
  const intermediateKeys = keys();
  const signingKeys = keys();
  function certificate(
    serial: string,
    key: ReturnType<typeof keys>,
    subject: forge.pki.CertificateField[],
    issuer?: forge.pki.Certificate,
    ca = false,
  ) {
    const cert = forge.pki.createCertificate();
    cert.publicKey = key.publicKey;
    cert.serialNumber = serial;
    cert.validity.notBefore = new Date(Date.now() - 86400000);
    cert.validity.notAfter = new Date(Date.now() + 7 * 86400000);
    cert.setSubject(subject);
    cert.setIssuer(issuer?.subject.attributes ?? subject);
    cert.setExtensions([
      { name: 'basicConstraints', cA: ca },
      { name: 'keyUsage', digitalSignature: true, keyCertSign: ca, cRLSign: ca },
      { name: 'subjectKeyIdentifier' },
      ...(!ca ? [{ name: 'extKeyUsage', clientAuth: true, emailProtection: true }] : []),
    ]);
    return cert;
  }
  const root = certificate(
    '01',
    rootKeys,
    [{ name: 'commonName', value: 'Fidelity Test Root' }],
    undefined,
    true,
  );
  root.sign(rootKeys.privateKey, forge.md.sha256.create());
  const intermediate = certificate(
    '02',
    intermediateKeys,
    [{ name: 'commonName', value: 'Fidelity Test WWDR' }],
    root,
    true,
  );
  intermediate.sign(rootKeys.privateKey, forge.md.sha256.create());
  const signer = certificate(
    '03',
    signingKeys,
    [
      { type: '0.9.2342.19200300.100.1.1', value: testPassTypeId },
      { name: 'organizationalUnitName', value: testTeamId },
      { name: 'commonName', value: `Pass Type ID: ${testPassTypeId}` },
    ],
    intermediate,
  );
  signer.sign(intermediateKeys.privateKey, forge.md.sha256.create());
  const credentials = validateAppleCredentials({
    passTypeId: testPassTypeId,
    teamId: testTeamId,
    signerCert: Buffer.from(forge.pki.certificateToPem(signer)),
    signerKey: Buffer.from(signingKeys.privatePem),
    wwdr: Buffer.from(forge.pki.certificateToPem(intermediate)),
  });
  return { credentials, root: Buffer.from(forge.pki.certificateToPem(root)) };
}

export class FakeApnsClient implements ApnsClient {
  calls: string[] = [];
  closed = false;
  behavior?: (pushToken: string) => Promise<'sent' | 'invalid-token'>;
  async send(pushToken: string): Promise<'sent' | 'invalid-token'> {
    this.calls.push(pushToken);
    return this.behavior ? this.behavior(pushToken) : 'sent';
  }
  async close() {
    this.closed = true;
  }
}
