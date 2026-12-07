# Merchant enrollment and the OTP boundary

Mandatory SMS verification is connected through Twilio Verify. See
[SMS verification](SMS_VERIFICATION.md) for provider setup, persisted limits,
approval recovery and real-SMS testing. Missing configuration blocks sending.

The stable public entry remains `GET /join/:slug`. A merchant's enrollment slug
is preserved, and the configured `BASE_URL` supplies the origin for shareable URLs
and QR codes. Request Host headers do not control QR destinations.

## Routes

| Route                                                   | Purpose                                                                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /join/:slug?lang=en` (or `ar`)                     | Merchant branding, published tier rules, and enrollment form.                                             |
| `POST /join/:slug?lang=en`                              | Validate name/mobile/optional email and create or refresh pending details; redirects to the pending page. |
| `GET /join/:slug/pending`                               | Cookie-bound SMS verification screen; missing configuration shows an honest unavailable state.            |
| `GET /join/:slug/wallet`                                | Reserved post-verification handoff; returns no customer/card information while enrollment is pending.     |
| `GET /staff/enrollment-qr.png`                          | Merchant's authenticated QR download, linked from Dashboard.                                              |
| `GET /platform/merchants/:merchantId/enrollment-qr.png` | Master-admin QR download, linked from the existing merchant business workspace.                           |

For the existing Atlas Test Café, the entry path remains
`/join/atlas-smoke-5c4f67`. Public HTTPS is still pending the actual `BASE_URL` from
the Apple Wallet setup; no placeholder origin was installed or used for public
passes. The QR links work with the current local origin during local testing.

Every public entry/submission requires an active merchant, current service
entitlement, and an assigned published program matching its merchant projection.
The benefit and tier list come from that published revision, including its
zero-purchase 15% starting tier. Form inputs use existing E.164 phone utilities
and supported country codes, defaulting to the merchant's country. Optional
email is trimmed and normalized; invalid form values are escaped and preserved.

## Pending state and privacy

Submission alone never calls the membership-creation helper, verifies a mobile,
awards progress, or queues wallet delivery. It also never looks up or discloses
existing customer details. New and existing phone numbers receive the same
pending outcome. There is no customer password or staff login requirement.

`PendingEnrollment` is a native Mongo collection with a 15-minute expiry/TTL
index. Explicit server expiry checks protect requests before background TTL
cleanup runs. It stores merchant-scoped name, normalized phone, optional email,
status, and generation. Only a SHA-256 digest of the browser's random identifier
is stored; the raw identifier lives in a merchant-path-scoped, HttpOnly,
SameSite=Lax cookie (Secure in production). Form submissions require a
merchant/session-bound CSRF token. Neither identifier nor phone is put in a URL.

Identical submissions from the same session are idempotent and retain the same
expiry/generation. Changing details or restarting an expired pending enrollment
rotates the generation, so a future OTP challenge cannot silently authorize
changed details. Different browser sessions do not reveal whether a phone already
belongs to a member. Final membership uniqueness remains merchant plus E.164
phone; shared loyalty programs do not share membership or progress.

The nullable customer `email` field is additive. Existing customers are not
backfilled or rewritten. The repository's existing Mongo persistence adapter is
used; Prisma remains development type generation, with no SQL migration or
database push. New pending indexes are installed by the existing initialization
routine. This task did not run initialization against Atlas or modify live data.

## Verification service boundary

Use `readPendingEnrollment` in `src/enrollment/service.ts` to obtain the server-side
phone and generation for a send challenge. The Twilio adapter and persisted limits
are implemented in `src/enrollment/verification.ts`. Never accept a browser-supplied `verified` flag, phone,
merchant ownership, or customer identifier as proof.

`EnrollmentOtpVerifier.verifyAndConsume(tx, binding, proof)` is the trusted
verification adapter boundary. Bind its challenge to **pendingId, generation,
merchantId, and phoneE164**, enforce one-time consumption/attempt limits, and
consume server-side evidence in the supplied transaction. Network/provider calls
must happen outside that transaction because Mongo may retry its callback.
The Twilio Verify adapter and send/check routes are now connected as documented
in SMS_VERIFICATION.md. There is no fake success route; finalization without
trusted approved evidence fails.

After real verification, call `finalizeVerifiedEnrollment` with that adapter. It
rechecks current merchant/program/entitlement and pending expiry, then atomically
consumes proof, activates or returns the merchant-specific membership, updates
the pending session, and records an audit event. New membership/pass creation
and durable wallet outbox writes reuse the existing helpers. Existing identities,
names, emails, progress, QR tokens and wallet identifiers are preserved; only
trusted verification metadata/revision is updated when needed. Concurrent
completions and retries cannot create duplicate memberships.

Redirect the verified browser to `/join/:slug/wallet`. The handoff offers Apple
Wallet only for a completed, verified session with real signing and a suitable
public HTTPS origin. Until then it displays an unavailable state. Both Apple and
Google public wallet routes independently require server-side mobile verification,
including in mock mode. Production/development public live downloads reject test
placeholder origins. Authenticated ApplePass update callbacks retain their
existing behavior and wallet identities.

## Local manual check

Build/start normally with the existing `.env` and `WALLET_MOCK=true`; keep the
real Apple signing configuration intact. Do not enable live issuance to test
pending enrollment.

1. Sign into the merchant Dashboard and follow its enrollment link. Download its
   QR and check that it opens `/join/<that merchant's slug>`. The master-admin
   merchant business workspace exposes the same URL and QR.
2. Check merchant branding, program name/tiers and the 15% benefit. Test English,
   Arabic, RTL, a narrow screen, and the merchant-default country selector.
3. Submit with missing name/mobile or an invalid email/phone. Correct the errors
   and check that entered values remain. Leave email blank to test the optional
   field.
4. Submit valid details. Expect the verification page without a card URL or existing membership details.
   Missing provider configuration honestly blocks sending; configured manual tests
   request a real SMS as described in SMS_VERIFICATION.md.
   Repeat with the same phone; existing customer details must not be revealed or
   overwritten. These manual submissions create only short-lived pending data.
5. Open `/join/:slug/wallet` in the pending browser: it must remain blocked. An
   expired/missing cookie requires restarting enrollment. Operationally inactive,
   unentitled, or unassigned merchants show an unavailable enrollment page.

## Focused checks

```sh
pnpm typecheck
pnpm build
pnpm test:wallet-enrollment
```

The suite uses unique disposable test databases, fake OTP evidence injected only
into the internal service, and fake APNs. It covers branded pages/QR destinations,
form validation and normalization, CSRF, pending expiry/repeats, eligibility,
privacy, future completion concurrency/merchant isolation, wallet protection, and
mobile English/Arabic. Older Phase 1 tests expecting immediate enrollment/card
redirects describe the retired behavior; this is the pending-enrollment contract.

The verified handoff now displays current membership values and links to the
protected `GET /join/:slug/apple.pkpass` when genuine Twilio approval, real signing
and the public HTTPS origin are configured. Initial token-only real downloads are
blocked. See [Apple Wallet setup](APPLE_WALLET_SETUP.md). All integration databases
are isolated Atlas databases; no local MongoDB instance is used.
