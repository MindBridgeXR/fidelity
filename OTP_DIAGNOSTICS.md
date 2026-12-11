# Tunisia OTP investigation

## Follow-up: confirmed production failures (December 11, 2026)

Sanitized production diagnostics established separate failures:

- The earlier send returned HTTP 403 / Twilio **21608**. Later sends returned
  201 and verification checks returned 200 after account compliance approval.
- The subsequent Tunisia send returned HTTP 403 / Twilio **60410**. This is a
  [temporary Fraud Guard prefix block](https://www.twilio.com/docs/api/errors/60410),
  documented as 12 hours, not a disabled country. The adapter now renders the
  distinct `FRAUD_BLOCK` category in English/Arabic. Do not disable Fraud Guard,
  use `RiskCheck=disable`, clear local limits, or automatically retry SMS.
- Apple downloads logged `APPLE_SIGN_FAILED`. Read-only reproduction isolated
  `ERR_INVALID_ARG_TYPE` while restoring artwork from Atlas: the compatibility
  adapter recursively flattened BSON `Binary`. It now returns a Buffer, preserving
  stored artwork without migration. A private in-memory production signing check
  using the binary conversion succeeded; no pass was published or customer changed.

Verified enrollment recovery now lasts **seven days from provider approval**.
The opaque HttpOnly enrollment cookie identifies the original browser and merchant;
the matching pending record and provider approval remain in Atlas. Opening the
merchant enrollment link resumes approved finalization or completed Wallet setup.
Expired ten-minute Wallet handoffs can be renewed through that verified browser;
direct downloads still require a current handoff and genuine Twilio evidence.
Unverified enrollment still expires after 15 minutes; SMS limits/code expiry are
unchanged. Mock evidence still cannot authorize real issuance.

No data backfill is required. Already-expired/deleted pre-fix sessions cannot be
recovered from a phone number alone. A new browser, cleared cookies, or expired
seven-day recovery requires fresh OTP. Existing membership/profile/progress/pass
identities are preserved when verification recovers the membership.

## Established findings and limits

The supplied message does **not** establish that the production account is a
trial account, that a new SMS request was made, or that Twilio returned 21608
for this incident. Production HTTP diagnostics were not available in the old
implementation, and no paid SMS or production-data query was performed here.

Two application defects are demonstrated:

1. The verification page preferred browser-controlled `?notice=TRIAL` over current
   server state. A valid pending session with a stale/edited URL could therefore
   display the message while its current challenge had no such failure.
2. The English/Arabic message assumed `21608` meant a trial account. Twilio's
   [current 21608 documentation](https://www.twilio.com/docs/api/errors/21608)
   also lists upgraded accounts without an approved primary compliance profile.
   Billing status alone cannot justify that wording. A missing compliance profile
   is a provider-side possibility **only if an actual response reports 21608**;
   it has not been diagnosed for this account.

The adapter still preserves all verification requirements. It does not add a
recipient allowlist, require preverified destinations, bypass OTP, disable fraud
checks, change retries/limits, or automatically resend a request.

## Exact old-message trace

Retired wording: “This Twilio trial account cannot send to this number yet. The
account owner must approve the destination or upgrade.”

The original text was `verificationMessages.en.TRIAL` in
`src/enrollment/verificationMessages.ts`, with the Arabic equivalent alongside it.
`src/views/verification.ts` selected the message in this order: validated query
`notice`, persisted challenge `problem`, then local availability/country fallback.

All ways the old text could be selected:

| Path                                   | What happened                                                                                                              | Was a new Verify send necessarily made?                                        |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /join/:slug/pending?notice=TRIAL` | The route forwarded the query to the view, overriding current state.                                                       | No.                                                                            |
| `POST /join/:slug` → initial send      | The adapter mapped numeric 21608 to `TRIAL`; orchestration stored that category; the route redirected with `notice=TRIAL`. | Not necessarily: the service-settings GET could fail before the send POST.     |
| `POST /join/:slug/send`                | The same mapping/storage/redirect applied to explicit resends.                                                             | Only if the error happened during the send POST, rather than the settings GET. |
| `POST /join/:slug/verify`              | The shared adapter mapped 21608 from a check request to `TRIAL`; the route redirected with it.                             | No new send: this was a code check.                                            |
| Pending refresh/repeated initial form  | The stored `TRIAL` failure was reused. Initial-only duplicate form submissions deliberately do not send again.             | No.                                                                            |
| Automated mock provider                | Test-only adapters can simulate failures without HTTP. They are forbidden outside `NODE_ENV=test`.                         | No; not a production feature.                                                  |

These paths explain how a message can appear without a corresponding **new**
Twilio verification record. They do not identify which path happened on the host.
A request can also fail before a verification SID is returned. Use the HTTP
attempt/response events, rather than absence of a Verify-log entry alone, to
establish whether the send was attempted.

## Local versus provider checks

- Enrollment supports Qatar `+974`, Tunisia `+216`, and Algeria `+213` through the
  existing country selector and E.164 normalization. No individual-recipient
  allowlist exists in the application.
- `TWILIO_VERIFY_ALLOWED_COUNTRIES` is a separate local allowlist from Twilio Geo
  Permissions. A normalized Tunisia destination requires `TN` in the running
  container's local configuration. Local rejection is `COUNTRY`, not a trial error.
- Missing/invalid adapter credentials result in `UNAVAILABLE` before HTTP.
  `NODE_ENV=test` blocks the real adapter before HTTP. `WALLET_MOCK` controls
  wallets, not SMS; it does not simulate approved mobile verification.
- A missing/expired pending session, ineligible merchant, cooldown, send/check
  limits, unknown earlier provider outcome, or a busy operation can block a new
  request locally. Existing approved evidence resumes finalization without reusing
  a consumed OTP. None of these checks infers account billing status.
- The real adapter first performs `GET /v2/Services/{ServiceSid}` to confirm the
  six-digit service configuration, then sends
  `POST /v2/Services/{ServiceSid}/Verifications` with the server-stored normalized
  destination, `Channel=sms`, supported locale and `RiskCheck=enable`.
  Approval still requires `POST .../VerificationCheck` to return `approved`.
- Previously only numeric code **21608** mapped to `TRIAL`. Network failures,
  malformed responses, 401/403 configuration errors and generic 5xx responses did
  not map to that category. The defect was the meaning/UI provenance of the
  category, not a generic catch-all mapping every failure to a trial account.

## Changes

The view ignores query error notices. Fresh transient errors are carried in a
signed, HttpOnly, merchant/session-bound cookie valid for at most two minutes,
then consumed. Unsigned, expired, cross-merchant and cross-session notices are
ignored. Successful sends/checks clear the notice. Durable challenge failures
remain server-authoritative; older stored `TRIAL` values render neutral provider
restriction wording, without claiming a trial account or prescribing recipient
preverification. New 21608 failures use `ACCOUNT_RESTRICTION`.

Each send/check operation has an internal correlation UUID. The settings GET and
subsequent send POST share that UUID. Failed challenges retain the reference, and
new transient errors display a support reference. This is not an enrollment or
Wallet authorization token.

## Structured diagnostics

App logs emit flat `event: "otp_verification"` records with a strict field whitelist:

- `stage`: `local_rejected`, `local_skipped`, `mock_provider_invoked`,
  `provider_request_started`, `provider_response`, `provider_network_error`, or
  `operation_failed`.
- `action`: `service_settings`, `send`, or `check`.
- `category`: local/problem category when applicable.
- `correlationId`: the internal operation UUID.
- `destination`: calling code plus masked national number/last two digits.
- `country`: `TN`, `QA`, `DZ`, or `unknown` if the server cannot identify it.
- `httpStatus`, `twilioCode`, `verificationSid`: only when available. Only
  validated `VE...` verification SIDs are recorded; no account/service credentials.

No auth headers/tokens, OTP input, full phone, session identifier, provider message,
complete response body, or native network exception is logged. If the session no
longer exists, destination/country can be unavailable/unknown. Transaction retries
can repeat local diagnostics with the same correlation ID; only an adapter
`provider_request_started` event identifies an HTTP attempt.

Interpretation:

| Evidence                                                               | Conclusion                                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `local_rejected`, `COUNTRY`, `TN`                                      | Fidelity's local country policy blocked the operation. Check the running country setting.                        |
| `local_skipped`, `EXISTING_CHALLENGE`                                  | A repeated initial submission reused pending state; no automatic resend occurred.                                |
| `local_rejected`, `TEST_MODE`                                          | Real HTTP was blocked by test runtime configuration.                                                             |
| `mock_provider_invoked`                                                | A test provider ran; no real Twilio request is implied. This cannot be enabled in production.                    |
| `provider_request_started`, `service_settings`, without a `send` start | Only the configuration probe was attempted. Inspect its following HTTP/code event.                               |
| `provider_request_started`, `send`                                     | The adapter began the actual Verify send HTTP call. A DNS/timeout failure can still prevent Twilio receiving it. |
| `provider_network_error`                                               | No definitive provider response exists. No approval or automatic retry is assumed.                               |
| `provider_response`, `send`, non-2xx                                   | The logged HTTP status and exact numeric Twilio code are the provider rejection evidence.                        |
| `provider_response`, `send`, 2xx, `verificationSid`                    | Twilio returned a verification resource. This is still not OTP approval or proof of delivery.                    |

## Focused deployment and observation

Use the existing reviewed [Lightsail release procedure](DEPLOYMENT.md). This patch
adds only optional metadata to the existing challenge documents; it needs no data
migration, backfill, reset, or manual database initialization.
After reviewing/pushing the commit, run on Lightsail:

```sh
set -euo pipefail
FIDELITY_PREVIOUS_RELEASE=$(sudo cat /etc/fidelity/current-release)
git -C /opt/fidelity/repository fetch origin --tags
FIDELITY_RELEASE=$(git -C /opt/fidelity/repository rev-parse origin/main)
FIDELITY_RELEASE_DIR="/opt/fidelity/releases/$FIDELITY_RELEASE"
git -C /opt/fidelity/repository worktree add --detach "$FIDELITY_RELEASE_DIR" "$FIDELITY_RELEASE"
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" config --quiet
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" build --pull app
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" run --rm --no-deps app node dist/ops/check-production.js
printf '%s\n' "$FIDELITY_PREVIOUS_RELEASE" | sudo tee /etc/fidelity/previous-release > /dev/null
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" up -d --no-build --wait app caddy
curl --fail --silent --show-error --output /dev/null https://app.joinfidelity.site/readyz
printf '%s\n' "$FIDELITY_RELEASE" | sudo tee /etc/fidelity/current-release > /dev/null
```

If the selected worktree already exists, reuse it. Keep `LOG_LEVEL=info` (or a more
verbose existing level) for diagnostic events. Do not clear pending records or
rate-limit buckets, change country policy, or loosen verification simply to make
a test pass. Existing pending failures can remain until their normal expiry.
Reloading the pending page alone sends no SMS; old query notices are now ignored.

Inspect only non-secret runtime metadata if needed:

```sh
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" exec -T app node -e 'console.log(JSON.stringify({nodeEnv:process.env.NODE_ENV,countries:(process.env.TWILIO_VERIFY_ALLOWED_COUNTRIES??"").split(",").map(c=>c.trim().toUpperCase()).filter(c=>/^[A-Z]{2}$/.test(c)),accountConfigured:Boolean(process.env.TWILIO_ACCOUNT_SID),authConfigured:Boolean(process.env.TWILIO_AUTH_TOKEN),serviceConfigured:Boolean(process.env.TWILIO_VERIFY_SERVICE_SID)}))'
```

For a real retry, **you** submit your owned Tunisia number in the browser, observe
cooldown/attempt limits, and note the support reference. This manual action may
send a paid SMS. Do not paste the number or OTP into chat. Then inspect sanitized
records only (the filter prints a fixed whitelist, not arbitrary log contents):

```sh
sudo bash "$FIDELITY_RELEASE_DIR/deploy/compose.sh" logs --since=15m --no-color --no-log-prefix app | python3 -c '
import sys,json
fields=["event","stage","action","category","correlationId","destination","country","httpStatus","twilioCode","verificationSid"]
for line in sys.stdin:
    try: row=json.loads(line)
    except (ValueError,TypeError): continue
    if row.get("event")=="otp_verification":
        print(json.dumps({k:row[k] for k in fields if k in row}))
'
```

Follow the matching correlation ID. Report the **actual** `httpStatus` and
`twilioCode`, or the local rejection category. If it is 21608 on a paid account,
review Twilio's documented account/compliance restriction with Twilio support;
do not diagnose it as a trial account or require preverified recipients by
assumption. If another code is returned, use that precise code. If only a network
error/local rejection appears, there is no provider rejection code to report.

## Focused checks

```sh
pnpm typecheck
pnpm build
pnpm lint
pnpm exec vitest run --project unit verification-diagnostics.test.ts verify-provider.test.ts
pnpm test:wallet-enrollment sms-verification.test.ts '--testNamePattern=diagnoses Tunisia|uses CSRF'
```

The HTTP contract tests intercept all transport calls, including the Tunisia
send. The two integration cases use disposable Atlas test databases and fake SMS
providers; they never send paid SMS or modify live memberships. Browser regression
expectations use the new server-owned error notice flow.
