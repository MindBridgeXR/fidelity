> Historical reference: setup and feature contracts may be superseded. Follow [README](README.md) and [DEPLOYMENT](DEPLOYMENT.md); local database instructions are retired.

# MVP implementation plan

Source of truth: `code-prompt-loyalty-mvp.md`. Implement and verify one phase at a time.

## Phase 1 — Foundation and customer preview (implemented)

1. **Tooling:** pnpm, Node 22, strict TypeScript/ESM, Fastify, ESLint, Prettier and Vitest.
2. **Persistence:** MongoDB Node.js driver, explicit indexes, string document identifiers, and replica-set transactions. The PostgreSQL schema is retained only as the source contract for the separate import tool.
3. **Onboarding:** validate a JSON restaurant configuration, normalize country codes, hash staff passwords and seed transactionally. Reruns update configuration without resetting customer history.
4. **Rules:** pure, tested functions for lifetime points, completed-card stamp behavior, tier selection, pre-purchase discount, cooldown and E.164 phones.
5. **Enrollment:** bilingual server-rendered `/join/:slug`, validated form submission, race-safe duplicate enrollment, redirect to `/card/:token`.
6. **Preview:** rank-colored HTML card, cached Sharp-rendered stamp strip and an opaque 128-bit QR token. No wallet credentials needed.
7. **Verification:** rule/renderer tests, API integration tests against a disposable MongoDB replica set, typecheck, lint, formatting and production build. Document setup and assumptions.

Acceptance: migrate → seed → submit `/join/demo-cafe` → see the preview; repeated enrollment returns the same card; relevant checks pass.

## Phase 2 — Staff workflow (implemented)

Session login, scanner PWA, restaurant-scoped lookup and transactional confirmation. Lock the pass while checking idempotency/cooldown and appending to the ledger. Return the pre-drink discount and next-visit state. Poll previews. Test concurrent requests, cooldown, rank-up and tenant isolation.

### Implementation plan

- Persistence: keep hashed, expiring staff sessions and confirmation-result snapshots transactionally consistent with the MongoDB ledger.
- `src/auth/`: signed opaque session cookie, database revocation, login/session CSRF tokens and bcrypt verification. Production requires `SESSION_SECRET`; development may use a process-local secret.
- `src/db/drinks.ts`: acquire an idempotency-key transaction lock, then conditionally update the restaurant-scoped pass; check prior result and cooldown, append one event, and advance the preview/wallet update version atomically. A key reused by another staff user or pass returns a conflict.
- `src/routes/staff.ts`, `src/views/staff.ts`, `public/scanner.js`: login, logout, scanner and JSON API. Show the current-purchase discount explicitly, disable repeated submissions, and retain the idempotency key after uncertain network outcomes.
- `src/routes/pwa.ts`, `public/staff-sw.js`: installable manifest/icons, static-only caching and a localized offline fallback. Authenticated pages, API data and card tokens are never cached by the worker.
- `public/card.js`: poll a minimal version endpoint and refresh the preview when a drink commits.
- `tests/`: MongoDB replica-set integration tests for sessions, CSRF, tenant isolation, concurrency, retries, cooldown and rank boundaries; browser smoke test for login → lookup → confirm → automatic customer preview update.

Acceptance: staff can scan a customer QR in a secure-context browser, see the pre-drink discount, confirm exactly once, and see the customer's preview update. Real wallet delivery remains in Phases 3–4.

## Phase 3 — Google Wallet (implemented)

Loyalty class/object creation, signed Save URL, public strip images, update adapter and retry queue; credential-free mock mode and clear unavailable responses.

### Implementation plan

- `src/wallet/google.ts`: Google Wallet REST adapter using `googleapis` and `google-auth-library`, validated service-account credentials, RSA-signed reference-only Save JWTs, and sanitized errors.
- `src/wallet/payload.ts`: loyalty payloads and localized labels. Google exposes `hexBackgroundColor` on LoyaltyClass, not LoyaltyObject, so use one class per restaurant/tier and migrate the object's `classId` on rank-up.
- `src/render/card.ts`: shared ledger-derived card state and cached strip rendering for web and Google. Provide a public default logo when onboarding has no logo URL.
- `src/wallet/update.ts`: Google synchronization and per-card serialization. The initial in-process queue was replaced by the Phase 5 transactional MongoDB delivery queue; every attempt reads current state.
- Customer routes/views: Android/desktop Google save action, iOS Apple preview action pending Phase 4, explicit mock previews, and clear 503 errors without credentials. Save requests provision missing objects synchronously before signing.
- Tests: API payloads, RSA JWT verification, duplicate/upsert races, retry ordering and shutdown, post-commit isolation, public assets, missing/malformed credentials, localization and browser mock-save flow.
- README: issuer onboarding, service-account access, HTTPS image hosting, demo/publishing access, retry limitations and live phone verification.

Decisions: use the existing `Pass.googleObjectId` as a stable suffix, prefixed by `GOOGLE_ISSUER_ID` at the Google boundary. Phase 5 adds durable delivery records and startup recovery to both providers.

## Phase 4 — Apple Wallet (implemented)

Signed store cards, PassKit registration/update protocol, authentication, conditional fetches and mockable APNs delivery; document certificates and HTTPS phone testing.

### Implementation plan

- `src/wallet/apple.ts`: validated signing credentials, localized `storeCard` generation with `passkit-generator`, stable serial/authentication identity, PNG icon/logo/strip assets at 1x/2x/3x, and certificate-free customer previews.
- `src/routes/appleWebService.ts`: Apple's five `/v1` endpoints. Registration, deletion and pass download use constant-time `ApplePass` token checks; collection requests use the secret device-library identifier as prescribed by Apple. Logs retain counts only.
- `src/wallet/apns.ts`: production HTTP/2 APNs using the pass-signing certificate/private key, empty JSON payloads, bounded requests and a mockable interface. App `.p8` keys are not used for this certificate-based Wallet protocol.
- `src/wallet/appleUpdates.ts`: independent post-commit push retries, only for registered devices. Remove invalid push-token registrations without deleting a token that was refreshed during delivery.
- `src/db/passUpdates.ts`: a transactional update-clock document provides commit-ordered watermarks; new registrations also get a tag so incremental queries include newly registered older passes.
- Pass download validators: version ETags and `If-Modified-Since`, with conservative same-second handling to avoid missing rapid updates.
- Tests: ephemeral certificate chain and PKCS#7 verification, package content, authenticated protocol/status codes, device/tenant isolation, incremental tags, duplicate registration, conditional fetch, APNs payload/errors/retries and non-blocking confirmation.
- README: Pass Type ID certificate/WWDR acquisition, certificate conversion, HTTPS tunnel and physical iPhone verification. Stop at the Phase 4 review checkpoint.

## Phase 5 — Hardening (implemented)

Complete rate limits and UI polish, staff statistics, deployment Dockerfile, structured operational logging and deployment documentation.

### Implementation plan

- Store coalesced Google/Apple delivery intents in MongoDB in the enrollment, confirmation and Apple registration transactions. Use leases, revision-aware acknowledgements, bounded retries and startup recovery; keep failures inspectable/retryable through an operator CLI.
- Add `/staff/stats` with restaurant-scoped drink totals for the restaurant's configured IANA timezone and the latest drink timestamp. Link it from the scanner and localize all new UI.
- Finish protected-page rate limits, JSON not-found responses, production HTTPS validation, explicit trusted-proxy configuration and privacy-preserving request timing logs.
- Build a non-root production image and Compose with an authenticated MongoDB replica set, Caddy HTTPS, persistent storage, health checks and explicit initialization/seed operations. Exclude credentials from the image/context.
- Add CI, a disposable container smoke test, backup/restore instructions and an end-to-end implementation summary. Validate restart persistence, authentication, timezone boundaries, wallet retries and browser/container workflows.

## Follow-up improvements (implemented)

- Default and demo cooldown is 10 seconds.
- Runtime, seed, and operator commands use a validated MongoDB replica-set URI. Demo Café and its staff account are available through the seed command.
- The staff workspace now has a modern responsive sidebar, redesigned login/scanner, real dashboard metrics, a seven-day chart, recent confirmations, live refresh and reduced-motion-aware animations.
- Stylesheets, workspace/view fragments, delivery operations, Apple registration persistence and Google synchronization have been separated into focused files. Scanner display states and translation groups are documented, and enrollment tests reuse the shared database fixture.

## Card designer wizard (implemented)

- Four steps: Branding → Theme & stamps → Levels & discounts → Review & publish, with a desktop side preview, floating Preview bubble, phone-friendly dialog and sample drink/level controls.
- Six themes: Classic, Botanical, Midnight, Sunset, Ocean and Minimal. Program name/tagline, logo, stamp icon/count and each level's name, lifetime threshold, color and discount are configurable.
- Preserve the zero-drink/zero-discount base level. Require increasing lifetime thresholds and non-decreasing discounts. Keep stamp cycles separate from lifetime rank thresholds.
- Rasterize authenticated PNG/JPEG/WebP logo uploads, strip metadata, store them persistently under the existing asset volume, and verify tenant ownership before publishing.
- Use optimistic configuration revisions and restaurant-scoped transaction locks. Publishing bumps every existing pass's update tag and queues both wallet providers atomically; historical drink events remain immutable.
- Reject stale scanner confirmations after a rules change; idempotent retries of already-completed purchases still return their original result.
- Test uploads, tenant isolation, conflicts, live preview parity, wallet propagation and the complete responsive wizard flow.

## Mobile entry and enrollment (implemented)

- `/` and `/staff` open staff login. Phone layouts use larger touch targets, non-zooming inputs, bottom navigation and stacked activity rows.
- Enrollment is compact, with steps beside the title and the form action visible without scrolling on the tested small-phone viewport.
- `src/catalogue/phoneCountries.ts` is the single source for Qatar (+974), Tunisia (+216) and Algeria (+213). The form separates country code and national number; validation handles formatting/leading zeros and rejects country mismatches.
- Login and startup report invalid MongoDB URI/replica-set configuration rather than falling back to another database.

## Implementation decisions

- Derive lifetime points directly from the drink ledger, without a cached balance.
- Use a separate Apple authentication secret, `lastUpdated` and a monotonic update tag in the schema for the later PassKit phase.
- Duplicate enrollment preserves the existing name and token; changing profile details needs a future authenticated flow.
- Seeded ranks and restaurant configuration are authoritative; staff omitted from a seed file are retained.
- Bound stamp count to 1–24 so strips remain readable with no more than two rows.
- All five code phases are implemented. Live-phone verification requires the relevant issuer credentials; automated tests use generated signing certificates/keys and mocked Google/APNs services. Apple PKCS#7 signatures are independently verified with OpenSSL. Deployment tooling includes a disposable MongoDB replica-set smoke test with backup restoration.
