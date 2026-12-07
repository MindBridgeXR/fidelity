> Historical reference: setup and feature contracts may be superseded. Follow [README](README.md) and [DEPLOYMENT](DEPLOYMENT.md); local database instructions are retired.

# MVP implementation summary

## V2 progress

The repository includes V2 purchase, loyalty, and refund data structures. Implemented V2 features are
three staff roles, super-admin merchant setup, invitations, manual menus, purchase recording,
versioned spend/stamp rewards, redemption, immutable partial/full refunds, and updated card/wallet
balances. See [V2_BUILD.md](V2_BUILD.md) and [V2_REWARDS.md](V2_REWARDS.md) for setup and exact rules.
The PostgreSQL-to-MongoDB import and cutover remain explicit operator steps. WhatsApp, OCR/CSV import, billing, and expanded analytics remain in
[the V2 roadmap](V2_PLAN.md).

## MVP baseline

All five MVP phases and the card-design wizard are implemented. The app now uses the MongoDB Node.js driver and a replica-set transaction model. The homepage opens staff login. Self-managed Docker/Caddy hosting and PostgreSQL import tooling are documented in [DEPLOYMENT.md](DEPLOYMENT.md).

## Current features

Customer card pages currently use a **QR-download-first** flow. The Apple/Google preview buttons are commented out. Downloads are high-resolution PNGs with the restaurant logo when available; the same token remains valid as loyalty points change. Wallet APIs are still implemented for later re-enablement.

| Area                  | What is implemented                                                                                                                                                 | Status                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Customer enrollment   | Restaurant-specific pages, E.164 phone validation and race-safe repeat enrollment                                                                                   | Available                                                                                             |
| Loyalty rules         | Append-only drink ledger, lifetime points, stamps, configurable ranks and pre-purchase discount timing                                                              | Available                                                                                             |
| Customer cards        | Branded previews, cached PNG stamp strips, opaque QR tokens and live version polling                                                                                | Available                                                                                             |
| Staff access          | Bcrypt passwords, database sessions, CSRF, logout/expiry and session revocation on credential changes                                                               | Available                                                                                             |
| Staff/admin workspace | Modern sidebar, responsive layouts, redesigned login/scanner, smooth transitions, loading states and reduced-motion support                                         | Available                                                                                             |
| Dashboard             | Daily/lifetime drinks, customer count, last confirmation, seven-day chart and recent activity; auto/manual refresh                                                  | Available; all data comes from the restaurant's ledger                                                |
| Scanner               | Camera QR scanning, manual token entry, purchase discount, safe confirmation, cooldown and rank-up feedback                                                         | Available; standard/demo cooldown is 10 seconds                                                       |
| Restaurant isolation  | Staff can access only their restaurant's cards, dashboard data and confirmations                                                                                    | Available                                                                                             |
| Localization/PWA      | English/Arabic, RTL, installable scanner and static-only offline caching                                                                                            | Available                                                                                             |
| Google Wallet         | Stable classes/objects, signed save links, tier colors, hero images and updates                                                                                     | Implemented; live issuer/device verification required                                                 |
| Apple Wallet          | Signed localized passes, PassKit registration/update APIs, conditional fetches and APNs                                                                             | Implemented; Apple enrollment/certificates and real-device verification required                      |
| Durable delivery      | Transactional MongoDB jobs, coalescing, leases, restart recovery, bounded retries and operator commands                                                             | Implemented; replica-set integration checks are required                                              |
| MongoDB               | String document IDs, explicit unique/query indexes, replica-set transactions, and isolated disposable test databases                                                | Adapter implemented; native typed repository refactor and replica-set integration verification remain |
| Deployment            | Non-root Docker runtime, authenticated single-server MongoDB replica set, Caddy HTTPS, persistent storage, health checks and backup/restore procedure               | Docker smoke test requires Docker availability                                                        |
| Quality checks        | Unit/integration tests, browser and container smoke tests, signature verification, lint/typecheck and CI workflow                                                   | Available; hosted CI runs after pushing the repository                                                |
| Card designer         | Four-step wizard, six themes, program name/tagline, logo uploads, stamp icons/count, per-level colors/thresholds/discounts, and atomic publishing to existing cards | Available                                                                                             |
| Preview interaction   | Sticky desktop card plus a floating Preview bubble that opens a phone-friendly dialog, with Escape/backdrop dismissal                                               | Available                                                                                             |
| Mobile enrollment     | Compact title/steps layout, visible form action, and separate calling-code/national-number inputs for Qatar, Tunisia and Algeria                                    | Available; catalogue in `src/catalogue/phoneCountries.ts`                                             |

## Readability improvements completed

| Area                   | Improvement                                                                                                   | Status |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- | ------ |
| Styles                 | Extracted the CSS template string into formatted `public/app.css`; workspace styling is in `public/staff.css` | Done   |
| Views                  | Added reusable workspace shell, icons, metric cards, weekly chart and activity-table helpers                  | Done   |
| Wallet delivery        | Moved claim/renew/acknowledgement operations to `src/db/walletDelivery.ts`                                    | Done   |
| Apple routes           | Extracted registration transactions and changed-serial queries into `src/db/appleRegistrations.ts`            | Done   |
| Scanner state          | Added documented payload types and named display phases without changing idempotency/recovery behavior        | Done   |
| Google synchronization | Moved class/object upserts and per-card ordering into `src/wallet/googleSync.ts`                              | Done   |
| Translations           | Grouped the single-file dictionaries by feature/screen                                                        | Done   |
| Test setup             | Reused the isolated-database helper in the enrollment integration suite                                       | Done   |
| Database configuration | Added validated MongoDB URI resolution and idempotent index initialization                                    | Done   |

## Remaining work

| Priority               | Item                          | What remains                                                                                                                             |
| ---------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Before live Apple use  | Apple enrollment              | Resolve the enrollment issue with Apple Support, then configure the Pass Type ID certificate, private key and matching WWDR intermediate |
| Before live Google use | Google issuer setup           | Verify service-account/issuer access and authorized tester or publishing access                                                          |
| Before launch          | Native wallet testing         | Save real cards on Android/iPhone and verify images, QR scanning, rank changes and notifications                                         |
| Before launch          | Public deployment             | Deploy the app to a stable HTTPS domain and configure production credentials/storage                                                     |
| Before launch          | Real restaurant onboarding    | Replace demo branding, tiers, timezone and staff credentials with the intended restaurant configuration                                  |
| Before launch          | Production operations         | Schedule protected off-host backups and monitoring; rehearse restoration on the deployment host                                          |
| Repository setup       | Hosted CI                     | Review, commit and push the code so GitHub Actions runs remotely                                                                         |
| Pilot                  | Restaurant acceptance testing | Test actual staff devices, camera permissions, network conditions and everyday workflows                                                 |
| Optional later         | Scaling                       | Add shared rate limits, shared image storage and cross-instance foreground-save coordination before using multiple app instances         |
| Optional later         | Phone ownership               | Add SMS/OTP if stronger account/card recovery is required                                                                                |

No live database was connected to, modified, or migrated for this task. Existing PostgreSQL data must be migrated by an operator using the dry-run, backup, write-freeze, verification, cutover, and rollback procedure in [DEPLOYMENT.md](DEPLOYMENT.md). Public wallet acceptance, a production-domain deployment, off-host backups, and monitoring remain operator steps.
