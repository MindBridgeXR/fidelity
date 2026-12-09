# Mandatory SMS verification

Enrollment now requests SMS through Twilio Verify and activates membership only
after a server-side VerificationCheck returns **approved**. There is no browser
success flag, locally accepted code, production test provider, or SMS fallback.
The provider adapter is `src/enrollment/provider.ts`; the durable orchestration
and OTP completion boundary reuse the native Mongo persistence and existing
`finalizeVerifiedEnrollment` service.

## Server environment

Set these in the private server environment or ignored `.env`, never in browser
code, command arguments, documentation, logs, or support screenshots:

```dotenv
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_VERIFY_SERVICE_SID=
TWILIO_VERIFY_ALLOWED_COUNTRIES=QA,TN,DZ
TWILIO_VERIFY_CODE_TTL_SECONDS=600
VERIFY_LIMIT_WINDOW_SECONDS=3600
VERIFY_PHONE_SEND_LIMIT=5
VERIFY_IP_SEND_LIMIT=10
VERIFY_PHONE_CHECK_LIMIT=15
VERIFY_IP_CHECK_LIMIT=30
```

QA, TN and DZ were explicitly approved by the operator and configured locally.
Example/production env files default to an empty country allowlist. Missing
credentials, invalid account/service identifiers, or an unapproved destination
block sending. Merely setting a local allowlist does not change Twilio permissions.

In the Twilio Console:

- Configure the Verify service for **six-digit** SMS codes. The adapter checks the
  service's code length before sending and fails closed if it differs.
- Enable Verify Fraud Guard blocking and allow only approved destinations in
  **Verify → Settings → Geo permissions**. The adapter sends `RiskCheck=enable`;
  it never disables fraud protection or uses custom/hardcoded verification codes.
- Keep supported English/Arabic Verify templates available. The adapter passes
  `Locale=en` or `Locale=ar`, based on the enrollment language.
- Do not infer account billing status from the UI. Twilio code 21608 is now shown
  as an account/destination restriction, not proof of a trial account. Twilio's
  current error documentation also lists upgraded accounts without an approved
  primary compliance profile. Investigate that only when an actual provider
  response reports 21608. No recipient preverification requirement is imposed by
  Fidelity. See [OTP diagnosis](OTP_DIAGNOSTICS.md).

Twilio's default code lifetime is **10 minutes**, and resending within that
period can reuse the same code/verification SID. Match
`TWILIO_VERIFY_CODE_TTL_SECONDS` to the actual service validity (custom periods
require Twilio support). Local expiry uses the provider's original creation time,
not the latest resend. Twilio's check remains authoritative and expired/missing
verifications never imply approval. Fidelity's pending enrollment is separately
limited to **15 minutes**.

## Routes and browser flow

| Route                            | Behavior                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /join/:slug`                | Existing merchant-branded form with anonymous session/CSRF.                                                                                                                                                  |
| `POST /join/:slug`               | Validate/store pending details, reserve one initial SMS attempt, request the code, redirect to the verification screen. Duplicate identical posts never automatically resend.                                |
| `GET /join/:slug/pending`        | Masked destination, six-digit input, numeric keyboard, one-time-code autofill, resend countdown and change-number action.                                                                                    |
| `POST /join/:slug/send`          | Explicit resend, subject to persisted cooldown and limits.                                                                                                                                                   |
| `POST /join/:slug/verify`        | Check the entered code against the server-stored provider verification SID; persist approval before membership finalization. Can resume a previously persisted approval without rechecking the consumed OTP. |
| `POST /join/:slug/change-number` | Invalidate the current challenge generation and return to the form.                                                                                                                                          |
| `GET /join/:slug/wallet`         | Protected post-verification destination. Pending sessions return to verification; completed sessions require the short-lived handoff cookie.                                                                 |

POST routes require the pending cookie and merchant/session-bound CSRF token.
Browser-supplied phone, merchant, provider SID, customer ID or approval replacements
are rejected. The provider receives only the server-stored normalized phone and
verification SID. OTP values are never persisted, reflected, placed in URLs or
logged. Responses and screens reveal no existing member identity or progress
before verification. English, Arabic, RTL and Arabic-digit input are supported.

Successful verification establishes a separate HttpOnly, SameSite=Lax handoff
cookie (Secure for HTTPS origins and in production), valid for ten minutes, bound to the completed
pending session/generation. Missing or expired grants cannot reveal wallet links.
Existing memberships are recovered by merchant plus E.164 phone, preserving their
profile, progress, QR tokens, wallet identifiers and historical records. Newly
verified memberships start at zero qualifying purchases and the published 15%
starting tier. Verification itself never awards a progress point.

## Persisted protection and retries

- A **60-second resend cooldown**, **three sends per pending enrollment**, and
  **five incorrect checks per provider challenge** are enforced server-side.
  Initial sends, resends, rejected send attempts and ambiguous timeouts consume
  the reserved send budget. Changing details/number does not reset that budget or
  extend the active pending session's expiry.
- Rolling phone/IP send and check limits live in Mongo and are shared across
  browser sessions, merchants, application instances and restarts. There is also
  a phone-wide 60-second cooldown. Keys are hashed; no phone/IP values are exposed
  through the public status page. Use the existing trusted-proxy configuration
  only behind a proxy that replaces untrusted forwarding headers.
- Mongo transactions reserve attempts and operation ownership before provider
  calls. Network calls occur **outside** transactions, so Mongo retries cannot
  resend an SMS or check the same OTP automatically. Concurrent requests see a
  busy state instead of triggering another provider call.
- Challenge generations bind merchant, pending session and phone. Provider SID
  counters also prevent restarting enrollment from resetting the same challenge's
  five-check allowance. Approval evidence is unique per provider verification and
  cannot be consumed for another session, generation, merchant or phone.
- An approved check is durably recorded before the separate, atomic membership
  transaction. That transaction rechecks current merchant operation, entitlement
  and published program, consumes evidence once, activates/recovers membership,
  records verification/audit status, and queues the existing wallet outbox. A
  finalization rollback can resume from stored approval without reusing an OTP
  that Twilio has already consumed.
- Ambiguous provider responses, process interruptions and stale in-flight leases
  never become approval. There is no automatic resend. If a process loses an
  approval before it can be durably stored, the system cannot infer approval from
  Twilio's later 404; the user must explicitly obtain a fresh challenge when
  limits permit. The UI explains the uncertain outcome. No secrets or OTPs appear
  in diagnostic messages.
  An uncertain check keeps resending disabled through the known provider-code
  expiry, so the UI does not repeatedly send the same uncertain challenge.

TTL cleanup covers pending sessions, challenges, short-lived approval evidence,
provider attempt counters and rate-limit buckets. Explicit expiry checks are used
before background cleanup. Application initialization installs the new indexes;
automated checks initialize only isolated Atlas test databases, never live customer records.

Apple credentials, mock mode, billing permissions and tier rules are unchanged.
The protected wallet destination enables real Apple issuance only with genuine
Twilio approval, configured signing credentials and the actual public HTTPS origin.
The current localhost/mock configuration stays blocked; see APPLE_WALLET_SETUP.md.

## Focused checks

```sh
pnpm typecheck
pnpm build
pnpm test:wallet-enrollment
```

Tests use unique disposable databases and a test-only provider/HTTP transport.
The real adapter refuses all requests in `NODE_ENV=test`, even if credentials are
present. No paid SMS or real provider call is made by automated checks.

## Short real-SMS test (manual only)

1. Save all three credentials privately. In Twilio, confirm six-digit codes,
   Fraud Guard, Geo permissions for the destination, and any trial-number approval.
   Keep `WALLET_MOCK=true` and the Apple configuration intact.
2. Use a **separate non-production database/merchant**, not Atlas customer data.
   The existing fixture runner supports this without changing the configured
   live database:

   ```sh
   export NODE_ENV=development
   # Set TIER_FIXTURE_URI privately to a separate MongoDB Atlas database ending in _test.
   # Never use the live customer database for fixture commands.
   pnpm fixtures:billing
   TIER_FIXTURE_PORT=3002 pnpm dev:acceptance
   ```

   Use `development`, not `test`, for this deliberate paid-SMS check. Use an
   isolated Atlas database; never start a local MongoDB database.

3. Open `http://127.0.0.1:3002/join/billing-demo-paid`, enter an owned mobile number
   in an approved country and submit **once**. This manual action requests a real
   SMS and may incur Twilio charges. Check the masked number and countdown.
4. Enter the received code only in that page. Expect the protected wallet
   destination and a verified membership, with Apple Wallet issuance enabled only when real signing and the public HTTPS origin are configured.
   Repeat enrollment with the same number to check recovery without progress or
   identity resets. Observe cooldown/limits; do not share codes in logs or chat.

No deployment or real-SMS test was performed by the implementation task.

Official references: [Verification creation](https://www.twilio.com/docs/verify/api/verification),
[VerificationCheck](https://www.twilio.com/docs/verify/api/verification-check),
[token validity](https://www.twilio.com/docs/verify/api/rate-limits-and-timeouts),
[supported languages](https://www.twilio.com/docs/verify/supported-languages),
[Geo permissions](https://www.twilio.com/docs/verify/preventing-toll-fraud/verify-geo-permissions),
[error codes](https://www.twilio.com/docs/verify/api/error-codes).

Initial Apple issuance uses `GET /join/:slug/apple.pkpass` with the verified
handoff session and durable genuine-provider evidence. Automated provider overrides
are marked `MOCK` and cannot issue real passes. See
[Apple Wallet setup](APPLE_WALLET_SETUP.md) for HTTPS configuration and iPhone testing.

Verification errors now use a short-lived signed notice cookie bound to the
merchant and pending browser session. URL `notice` parameters are ignored.
Structured `otp_verification` events distinguish local rejection, reuse of pending
state, settings lookups, actual Verify sends/checks and uncertain network failures.
Only masked destinations, country, correlation IDs, HTTP status, numeric provider
codes and verification SIDs are recorded. See [OTP diagnosis](OTP_DIAGNOSTICS.md)
for the full message-source trace and deployment/inspection commands.
