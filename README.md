# Fidelity

Merchant-specific loyalty memberships with reusable tier programs, Twilio Verify
enrollment, a cashier confirmation workflow, and protected Apple Wallet issuance.
The application uses Fastify, TypeScript, Node.js 22, and MongoDB Atlas.

## Current behavior

- Exactly two staff roles: `MASTER_ADMIN` and merchant-scoped `MERCHANT`.
- A starting tier at zero purchases grants 15% off all drinks, including the first purchase.
- Each confirmed purchase earns one lifetime qualifying purchase. Tier progress is not redeemable.
- Shared programs never share customers or progress between merchants.
- Enrollment requires a server-side Twilio Verify approval before activating or recovering membership.
- Real Apple Wallet downloads require the verified enrollment handoff, valid signing credentials,
  `WALLET_MOCK=false`, and an actual public HTTPS backend origin.
- Apple serial numbers, authentication tokens, QR tokens and historical purchase discounts remain stable.
- Billing is manual; only master admins manage subscriptions and payments.

## Local startup

Install Node.js 22 (the version in `.nvmrc`) and pnpm 10.18.3. With nvm:

```sh
nvm install
nvm use
corepack enable
pnpm install --frozen-lockfile
pnpm db:generate
cp .env.example .env
```

Skip the copy command if you already have a configured private `.env`.
Set `MONGODB_URI` to your real Atlas connection, including the application database.
Set a strong `SESSION_SECRET` and the working Twilio credentials privately.
Keep `WALLET_MOCK=true` until the actual public HTTPS origin and Apple signing
credentials are configured. Never paste secrets into issues, logs or screenshots.

```sh
pnpm typecheck
pnpm build
pnpm start
```

`pnpm dev` starts the development watcher. No local MongoDB service is required or
provided. Startup installs database indexes idempotently; migrations, backfills,
fixture seeding and staff bootstrap commands are separate, explicit operations.
Do not run fixture commands against the live customer database.

Existing accounts are preserved; there is no automatic demo account or password.
Account creation is an explicit operation through the existing bootstrap command;
consult [master administration](MASTER_ADMIN.md) before creating an account. Staff log in at `/staff/login`; master
admins land at `/platform`, and merchants at their own dashboard.

## Enrollment and Apple Wallet

- `GET/POST /join/:slug`: merchant-branded enrollment entry.
- `/join/:slug/pending`: masked mobile verification, code input and resend controls.
- `/join/:slug/wallet`: protected post-verification membership and Wallet handoff.
- `/join/:slug/apple.pkpass`: signed download requiring both enrollment cookies and genuine approval evidence.
- `/v1/*`: existing Apple Wallet protocol callbacks, authenticated independently of browser sessions.

iPhone testing: enroll → receive SMS → verify → Add to Apple Wallet → tap **Add** →
scan in the merchant dashboard → apply and confirm the displayed discount.
Desktop offers protected downloads; Android offers the web card and an honest
Google Wallet availability message. Google Wallet implementation is outside the
current enrollment rollout.

See [SMS verification](SMS_VERIFICATION.md), [merchant enrollment](MERCHANT_ENROLLMENT.md),
and [Apple Wallet setup](APPLE_WALLET_SETUP.md). Use the same public HTTPS origin
for enrollment, downloads and Apple callbacks. No public tunnel is started by the application.

## Checks

```sh
pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm check:release
```

`pnpm test:wallet-enrollment` runs focused integration checks in isolated Atlas
`_test` databases. It accepts an explicit private `MONGODB_TEST_URI`, or derives
an isolated target from Atlas `MONGODB_URI`. Each helper creates a unique test
database and removes its collections afterward. No local database is started.
Automated checks use synthetic OTP providers/certificates and never send paid SMS.
The separate offline signing check is `pnpm exec tsx scripts/check-apple-signing.ts`.

GitHub CI runs static checks and unit tests on pushes and pull requests. Focused
Atlas tests are manual workflow-dispatch only: configure a dedicated test-only
`MONGODB_TEST_URI` secret in the `atlas-tests` GitHub environment, restrict Atlas
network access appropriately, then enable the workflow's `atlas_tests` input.
Never put the live database connection in that test environment.

## Deployment and version control

[Lightsail deployment](DEPLOYMENT.md) targets Ubuntu 24.04 at
`https://app.joinfidelity.site`, using the existing Atlas database and an application/Caddy
Compose stack. The runbook includes official Docker installation commands, secure
credential transfer, non-root preflight, initialization, startup, updates and rollback. [Apple credential mounts](compose.apple-wallet.yml) remain read-only.
No database container or local database volume is included.

`.env`, private certificates/keys, credentials, backups, generated builds,
`node_modules`, caches and test artifacts are excluded from Git. The sole PEM
exception is Apple's **public** root certificate used for offline validation.
Run `pnpm check:release` before committing; it reports file paths/categories without
printing secret values. Dependencies are reproducible through `pnpm-lock.yaml`.

Operational references: [reusable programs and roles](REUSABLE_PROGRAMS.md),
[master administration](MASTER_ADMIN.md), [tier rules/backfill](TIER_PROGRAM.md),
[cashier workflow](CASHIER_WORKFLOW.md), and [manual billing](MANUAL_BILLING.md).
Older MVP/V2 planning documents describe historical behavior; follow this README
and the current operational guides for setup.
