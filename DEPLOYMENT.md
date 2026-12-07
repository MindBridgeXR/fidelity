# Deployment and operations

Fidelity uses MongoDB Atlas exclusively. There are no local MongoDB containers,
replica-init helpers, database volumes or PostgreSQL runtime services in the deployment.
Prisma is used only for development type generation; persistence uses the native MongoDB adapter.

## Configuration

Use Node.js 22 and pnpm 10.18.3, or the existing Node 22 Docker image.
Copy `.env.production.example` to a private `.env.production` and set:

- `MONGODB_URI`: the real authenticated Atlas URI with the application database.
- `SESSION_SECRET`: a strong, generated server-only session secret.
- `PUBLIC_HOST`: the DNS host served by Caddy.
- `BASE_URL`: that same actual HTTPS root origin, without path/query/credentials.
- Twilio account, auth token, Verify service and approved country allowlist.
- Apple signing settings from [Apple Wallet setup](APPLE_WALLET_SETUP.md).

Keep mock Wallet mode until signing and the public origin are ready. Real issuance
requires genuine OTP approval and a protected enrollment handoff. Never use an
example/localhost URL in a customer pass. No Google provider or payment collection
provider is added by this rollout.

Atlas must permit the runtime host's network access and support transactions.
Use an appropriately scoped database user; indexes must be creatable. Keep database
credentials out of images, source control and command arguments. Tests use separate
Atlas databases and never the live customer database.

## Container startup

A Linux host needs Docker Compose v2, working DNS, and inbound TCP 80/443 for Caddy.
Review the resolved configuration privately before starting; do not log expanded
secret values. Validate without printing configuration:

```sh
docker compose --env-file .env.production -f compose.production.yml config --quiet
docker compose --env-file .env.production -f compose.production.yml up -d --build --wait
```

The `db-init` service verifies the Atlas connection and installs indexes; the
application starts afterward, and Caddy provides HTTPS. The app has no directly
published host port. Caddy is the controlled ingress; `TRUST_PROXY_HOPS=1` is set
for this single proxy. The application and initializer require outbound Atlas
access. MongoDB data and persistent branding assets are stored in Atlas; derived
asset files use ephemeral `/tmp` storage in the container.

To mount Apple credentials, set `CREDENTIALS_DIR` privately and add
`-f compose.apple-wallet.yml` to both commands. The files remain outside the image
and are mounted read-only. Container user `node` (UID 1000) needs read access to
the supplied certificates/key and search access to the directory. Do not make
private keys world-readable. Keep the encrypted-key passphrase server-side.

## Local process startup

```sh
nvm use
pnpm install --frozen-lockfile
pnpm db:generate
pnpm build
pnpm start
```

The process loads the private `.env`. Stop the previous process before restarting.
Use a trusted HTTPS reverse proxy before real-device Wallet testing. This repository
does not create a public tunnel or deploy automatically.

## Operations

- Check `/healthz` and `/readyz` through the intended HTTPS origin.
- Confirm `/staff/login` redirects each role correctly and rejects cross-merchant access.
- Test enrollment, SMS approval, Add to Wallet, registration, cashier confirmation and subsequent updates.
- Keep `/v1/*` reachable; Apple callbacks use Wallet protocol credentials, not staff sessions.
- Wallet delivery remains asynchronous and durable. `pnpm wallets:status` reports
  delivery state; use existing retry tooling deliberately for failed deliveries.
- Use Atlas-managed backup/restore procedures and protect access to backup data.
  No local database or automated live-data migration is part of startup.
- Review `pnpm tiers:backfill` and `pnpm migrate:programs-roles` documentation and
  dry-run output before any explicitly approved data transition.
- The historical PostgreSQL import command is retained as a separate migration
  tool, not an application dependency or startup step. Do not run it automatically.
- Keep subscription and billing permissions unchanged; payments remain manual.

CI checks and the manual Atlas test environment are described in [README](README.md).
Do not run fixture or browser acceptance seeding commands against live customer data.
