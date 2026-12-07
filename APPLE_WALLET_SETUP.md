# Apple Wallet signing setup

Local credentials have been configured using the existing environment names:

```dotenv
APPLE_TEAM_ID=Q69L6F3CJM
APPLE_PASS_TYPE_ID=pass.com.mindbridgexr.fidelity
APPLE_SIGNER_CERT_PATH=/Users/iadhhamdi/Projects/fidelity-main/apple-wallet/signerCert.fixed.pem
APPLE_SIGNER_KEY_PATH=/Users/iadhhamdi/Projects/fidelity-main/apple-wallet/signerKey.pem
APPLE_WWDR_CERT_PATH=/Users/iadhhamdi/Projects/fidelity-main/apple-wallet/wwdr.pem
```

Keep `APPLE_SIGNER_KEY_PASSPHRASE` in the private server environment or ignored
local `.env`. Do not put it in shell arguments, documentation, client code, or
logs. PEM decryption was already supported; the loader validates the key and
decrypts it in memory for signing and APNs. No private key is exported to disk.
The entire `apple-wallet/` directory is ignored by Git and excluded from Docker's
build context. The runtime image contains no signing credentials.

## Local validation

The supplied certificate matches the configured Team ID and Pass Type ID. Its
chain was verified through WWDR G4 to the public root obtained from
[Apple PKI](https://www.apple.com/certificateauthority/). The signing certificate
expires January 3, 2028 at 17:14:16 UTC; the supplied intermediate expires
December 10, 2030 at 00:00:00 UTC. Both were valid at validation time.

The encrypted key matched the certificate. The focused recheck signs a synthetic
fixture entirely in memory and independently verifies its PKCS#7 signature with
OpenSSL against the existing public Apple root at
`scripts/certificates/apple-root-ca.pem`. It never creates customer records, sends SMS,
starts a worker, or writes a pass file. The offline fixture origin is reserved for
this check and cannot be used by the real customer download route.

```sh
pnpm exec tsx scripts/check-apple-signing.ts
```

## Public origin and startup

Set `BASE_URL` in the private server environment to the actual, publicly reachable
HTTPS backend origin, with no path, query, credentials or fragment. This setup
uses the same origin for the web app and Wallet callbacks. No separate Wallet
URL variable is needed or has been introduced.

`createAppleUpdates` passes that origin and the same credentials to the signer
and APNs client. The generated `webServiceURL` is `BASE_URL`; the existing
`/v1/devices/...`, `/v1/passes/...` and `/v1/log` routes must reach this backend.
Keep the existing serial numbers, QR tokens and Apple authentication tokens.
APNs delivery stays asynchronous through the durable wallet outbox.

Initial real downloads are now served only by **GET `/join/:slug/apple.pkpass`**.
They require the merchant-scoped pending cookie plus a ten-minute handoff cookie,
a completed enrollment, and consumed, matching **real Twilio Verify** approval
evidence. The initial token-only `/card/:token/apple.pkpass` endpoint rejects real
issuance. Mock mode retains its web preview and never returns a signed customer pass.
Approvals from injected automated-test providers are durably marked `MOCK`, even
if the provider claims a Twilio-shaped identifier. Older approvals without assurance
are also insufficient: the customer must verify again. Real trial-account SMS
approved through Twilio's VerificationCheck is genuine verification.

**GET `/join/:slug/wallet`** shows branding, name, current tier, discount, progress,
and the web card. With real signing and a public origin configured, iPhone users
see the Add to Apple Wallet badge and instructions to tap **Add** in Apple's preview.
Desktop users can download privately or enroll again on their iPhone. Android
users see the web card and an explicit Google Wallet unavailability message.
The official English SVG is supplied unmodified from
[Apple's badge assets](https://developer.apple.com/assets/elements/badges/add-to-apple-wallet/add-to-apple-wallet.svg)
under [Apple's badge guidelines](https://developer.apple.com/wallet/add-to-apple-wallet-guidelines/).
Arabic uses the same official artwork with a localized accessible label and
Arabic instructions; no unofficial translated badge is drawn.

Downloads carry `application/vnd.apple.pkpass`, an attachment filename, and
`private, no-store`; generated personal passes stay in memory. Repeated downloads
reuse the serial, QR token and authentication token. `APPLE_PASS_DOWNLOADED` audit
events record downloads separately from observed Apple device registration.
Existing `/v1/*` ApplePass-authenticated callback routes require no enrollment
cookie. The durable worker/outbox continues delivering updates asynchronously.

### Enable and restart

The current private environment still uses `BASE_URL=http://localhost:3000` and
`WALLET_MOCK=true`. **The deployment origin is now `https://app.joinfidelity.site`.** Public DNS,
HTTPS reachability and device testing remain pending deployment. Follow the
[Lightsail runbook](DEPLOYMENT.md) to configure the separate private production
environment; the local development `.env` is intentionally unchanged:

```dotenv
BASE_URL=https://app.joinfidelity.site
WALLET_MOCK=false
```

Use the existing Team ID, Pass Type ID, three absolute credential paths and
`APPLE_SIGNER_KEY_PASSPHRASE` above. Keep the working Twilio settings and
`TWILIO_VERIFY_ALLOWED_COUNTRIES=QA,TN,DZ`. Use the same origin for enrollment,
downloads and callbacks; no separate Wallet URL setting exists. Localhost, HTTP,
IP addresses, reserved placeholder domains, paths and query strings cannot enable
customer issuance. `WALLET_MOCK=false` explicitly enables configured providers;
Google remains unavailable without its own credentials. No Google integration
was added. If HTTPS terminates at one trusted reverse proxy, configure the
existing `TRUST_PROXY_HOPS=1`; otherwise retain its current setting.

From the repository directory:

```sh
pnpm build
pnpm start
```

Stop the existing process with Ctrl+C before starting the rebuilt server. `.env`
is loaded server-side. The production process must be reachable through the
configured HTTPS origin, including `/v1/*`. Do not start a second wallet worker
against a live database merely for testing.

### Focused tests and iPhone test

`pnpm test:wallet-enrollment` uses only isolated random Atlas databases ending in
`_test`, derived from the Atlas connection in `MONGODB_URI` (or an explicit isolated
`MONGODB_TEST_URI`). It never sends SMS: fake providers are marked mock, and the
real adapter's HTTP contract is exercised with an intercepted synthetic response.
This proves application behavior, not a real SMS delivery or device installation.
It does not modify the application's database or reuse live customer records.

On the real public origin, open `/join/<merchant-slug>` in iPhone Safari, enter
your owned number, receive the SMS, and verify. Tap **Add to Apple Wallet**, then
**Add** in Apple's pass preview. Scan the saved QR in the merchant dashboard,
apply the displayed discount in the POS, and confirm. Check tier progress in the
web card and subsequently in Wallet. Downloading alone is not installation;
observed device registration and APNs delivery need the actual iPhone test.

Public HTTPS reachability, real-device installation, callback registration and
real APNs delivery remain pending until that origin is configured. Revocation
status is not checked by offline certificate/signature validation.

## Docker credentials

Use `compose.apple-wallet.yml` as an overlay on `compose.production.yml`. Set
`CREDENTIALS_DIR` to the absolute **host** credential directory in the private
Compose environment. The overlay uses these **container** paths:

```dotenv
APPLE_SIGNER_CERT_PATH=/run/credentials/signerCert.fixed.pem
APPLE_SIGNER_KEY_PATH=/run/credentials/signerKey.pem
APPLE_WWDR_CERT_PATH=/run/credentials/wwdr.pem
```

The existing passphrase variable is inherited from the private server/Compose
secret environment. Do not use local host PEM paths inside the container. The
directory is mounted read-only, and a missing host directory causes an error
instead of creating an empty directory.

The image runs as `node` (UID/GID 1000). That user needs directory search access
and read access to the three files. Owner-only host files owned by a different
UID may need a targeted ACL or a dedicated read-only group; do not make the key
world-readable. Linux hosts can grant UID 1000 read/search ACLs without copying
or changing the key contents. Docker Desktop mapping varies, so check from the
actual runtime user before startup:

```sh
docker compose --env-file .env.production \
  -f compose.production.yml -f compose.apple-wallet.yml \
  run --rm --no-deps app node --input-type=module -e \
  'import {access,constants} from "node:fs/promises"; for (const k of ["APPLE_SIGNER_CERT_PATH","APPLE_SIGNER_KEY_PATH","APPLE_WWDR_CERT_PATH"]) await access(process.env[k],constants.R_OK); console.log("credential_files_readable");'
```

This permission check does not start the app or access MongoDB. Docker execution
was not validated on this machine because the Docker CLI is unavailable. No
container was deployed, credentials uploaded, or live data changed.
