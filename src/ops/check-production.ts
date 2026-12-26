import { loadAppleCredentials } from '../wallet/apple.js';
import { loadGoogleCredentials } from '../wallet/google.js';
import { productionConfig } from './production-config.js';

try {
  if (process.getuid?.() === 0) throw new Error('NON_ROOT_REQUIRED');
  const config = productionConfig(process.env);
  const credentials = await loadAppleCredentials(config);
  if (!credentials) throw new Error('SIGNING_CREDENTIALS_REQUIRED');
  if (config.GOOGLE_WALLET_ENABLED) await loadGoogleCredentials(config);
  // Loader reads the configured files and verifies dates, identifiers, key match and WWDR signature.
  console.info(
    JSON.stringify({
      productionConfiguration: 'valid',
      runtimeUid: process.getuid?.(),
      signingFilesReadable: true,
      signingCredentialsValid: true,
      googleConfiguration: config.GOOGLE_WALLET_ENABLED ? 'valid' : 'disabled',
      persistentAssets: 'Atlas',
      walletWorker: 'continuous in backend',
      networkContacted: false,
    }),
  );
} catch {
  // Never log native file/crypto errors, environment values or credential contents.
  console.error(
    'Production preflight failed. Check private configuration, non-root Apple/Google credential access, certificate validity and HTTPS origin. No database or provider was contacted.',
  );
  process.exitCode = 1;
}
