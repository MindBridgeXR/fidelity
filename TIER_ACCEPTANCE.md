# Tier loyalty acceptance

The application continues to use the MongoDB driver adapter and replica-set
transactions. No live database migration, seed, or deployment is part of this
verification. There is no `AGENTS.md` in this checkout or its parent directories.

## What existed and what changed

| Capability           | Inspection finding                                                                                                          | Work completed                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Scanner and menu     | Authenticated `/staff/scan`, camera/manual opaque-token lookup, merchant-scoped catalogue and `/staff/menu` already existed | Kept navigation and confirmation workflow; added full quote details and empty-menu guidance        |
| Purchase persistence | Server pricing, pre-purchase tier, atomic progress/outbox, quote revisions and saved idempotent results already existed     | Connected acceptance fixtures and exact-price/concurrency/rollback tests                           |
| History and refunds  | Merchant history, admin refund quotes/confirmation and recovery already existed                                             | Added original items/prices, subtotal, applied discount and refund status; added scoped detail API |
| Customer and wallets | Card revision polling, shared tier calculation and durable worker already existed; wallet buttons were disabled             | Restored wallet actions; added admin delivery status and scoped, audited failed-job retry          |
| Test setup           | Disposable database helper existed; no repeatable acceptance fixture                                                        | Added guarded fixture CLI, separate acceptance server, historical fixture and acceptance command   |

Loyalty rules remain under **Loyalty program** (`/staff/loyalty`); branding and
appearance remain under **Card designer** (`/staff/design`). Payment is external.
Neither purchase confirmation nor recording a refund moves money.

## Setup without touching the application database

Use Node 22, pnpm 10.18.3, Chromium (`pnpm exec playwright install chromium`), and
a MongoDB replica set. The normal application can continue using Atlas.
Automated tests accept **only** the separate localhost `MONGODB_TEST_URI`, ending
in `_test`; they never fall back to `MONGODB_URI`.

The repository's existing test-only Docker services can supply this replica set
(prepare the private `certs/mongo-keyfile` as described in README Quick start):

```sh
docker compose --profile test up -d --wait mongodb-test mongo-test-replica-init
export MONGODB_TEST_URI='mongodb://fidelity_root:fidelity-test-root@localhost:27018/fidelity_test?replicaSet=rs0&authSource=admin&directConnection=true'
pnpm test:acceptance
```

Each test creates and drops its own randomly named database. The Docker test
service uses temporary storage; its fixture data does not survive container
recreation. A pre-existing local replica set is also supported; use its actual
URI and replica-set name. For example, this workspace's native test service used
`mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true`.
Docker and native services cannot both own port 27018.

For manual acceptance, select a **different**, explicitly named test database.
This may be a dedicated Atlas test database or the local test replica set. Do not
change `.env`'s application `MONGODB_URI`:

```sh
export NODE_ENV=development
# Example for the Docker test service; adapt credentials/set name for your test server.
export TIER_FIXTURE_URI='mongodb://fidelity_root:fidelity-test-root@localhost:27018/tier_acceptance_test?replicaSet=rs0&authSource=admin&directConnection=true'
pnpm fixtures:tiers
pnpm dev:acceptance
```

The acceptance app listens on **http://127.0.0.1:3001** and forces wallet mock
mode. Set `TIER_FIXTURE_PORT` to use another port. The fixture command refuses
production, a missing explicit target, a database without `_test`, or the
configured application database. It never deletes or resets unrelated data.
Reruns retain customer identities, tokens, purchase history and accrued progress;
reserved fixture slugs without ownership markers are rejected. A fresh test
database or enrollment with a new valid phone gives a fresh card for repeat tests.
Do not publish fixtures into an application/production database.

The CLI prints actual card paths/tokens and merchant UUIDs. Treat that output as
test data rather than committing it. These credentials are development/test only:

| Merchant                            | Admin login                       | Operator login                       |
| ----------------------------------- | --------------------------------- | ------------------------------------ |
| A (`tier-acceptance-a`)             | `tier-a-admin@example.test`       | `tier-a-operator@example.test`       |
| B (`tier-acceptance-b`)             | `tier-b-admin@example.test`       | `tier-b-operator@example.test`       |
| History (`tier-acceptance-history`) | `tier-history-admin@example.test` | `tier-history-operator@example.test` |

Password for all fixture accounts: **`tier-test-only-2026`**.
All merchants have Starter 0/15%, Silver 2/20%, Gold 4/25%. The published menu is
Coffee Regular QAR20, Coffee Large QAR40, Tea Regular QAR10. A and B start with a
new customer at zero purchases. Customer enrollment is `/join/<merchant-slug>`.

## Manual tests 3–12

Log in at `/staff/login` on port 3001. Use the fixture card/token printed by the
seed command. Keep the web card open in another tab and bring it to the foreground
to observe revision polling (up to five seconds).

| Test                     | Steps                                                                                                                                                                                                                                                                  | Expected result                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3 Scanner                | A admin/operator → **Card scanner** (`/staff/scan`). Open manual entry and paste A's 22-character token. Repeat lookup. Try an arbitrary URL and B's token. For camera, scan the generated card QR on localhost or a secure HTTPS origin. Deny camera permission once. | Name, Starter, 15%, zero qualifying purchases, two remaining to Silver. No lookup progress. URLs rejected without navigation; B card not found in A. Camera failure directs staff to permissions/HTTPS/manual entry.                                                                                                                |
| 4 First purchase         | Select Coffee Large ×1 → **Review purchase** → confirm payment received only after external payment.                                                                                                                                                                   | Subtotal QAR40, 15%/QAR6 discount, payable QAR34; progress 1, Starter. Reviewing earns nothing.                                                                                                                                                                                                                                     |
| 5 Second purchase        | Scan again, Coffee Large ×1, review and confirm.                                                                                                                                                                                                                       | Still QAR34 with 15% applied; progress 2 and Silver unlocked. Current purchase discount and next purchase's 20% shown separately.                                                                                                                                                                                                   |
| 6 Subsequent purchases   | Third: Coffee Regular ×2 + Coffee Large ×1 + Tea ×2. Fourth: Coffee Large ×1. Fifth: Coffee Large ×1.                                                                                                                                                                  | Third subtotal QAR100, QAR20 discount, payable QAR80, progress 3. Fourth payable QAR32 at 20%, progress 4, Gold unlocked. Fifth payable QAR30 at 25%; top tier. Quantity never multiplies progress.                                                                                                                                 |
| 7 Duplicate/recovery     | Run acceptance tests named `07`; the V2 Chromium test intentionally loses committed purchase/refund responses and reloads. Manual double-clicks are disabled while pending.                                                                                            | Same saved idempotency request returns one purchase/point. Reload retains the pending key. Different input with the same key is rejected.                                                                                                                                                                                           |
| 8 Concurrency/rollback   | Run tests named `08`. These submit simultaneous requests, stale revisions and test-only persistence/outbox failures.                                                                                                                                                   | One confirmation wins for competing quotes; stale requests fail; aborted transactions leave no purchase/events/progress/revision/outbox changes. Retrying after rollback succeeds.                                                                                                                                                  |
| 9 Refunds                | Admin → **Purchases and refunds** (`/staff/purchases`). After test 6, refund one Tea from the third purchase with a reason: review, then confirm recorded. Refund its remaining items, then fully refund the fourth purchase.                                          | Partial QAR8 refund retains progress 5. Completing third totals QAR80 refunded and progress 4/Gold. Refunding fourth QAR32 changes progress to 3/Silver. Original purchase prices/discounts stay unchanged. Over-refunds fail. External money return is the admin's separate responsibility.                                        |
| 10 Isolation             | In a separate session log into B and try A's card; inspect B's history. Try A's purchase detail/refund URLs using B's session. Log in as operator and try history, wallet retry and tier configuration.                                                                | Lookup/purchase/refund/detail deny cross-merchant access; list contains only B purchases. Operators can scan/confirm but cannot administer refunds/configuration/delivery.                                                                                                                                                          |
| 11 Cards/wallets         | Observe customer card after purchases/refunds/tier publication. Use Apple/Google preview links. Admin → **Wallet updates** (`/staff/wallets`). Run acceptance test `11` for provider failure, authorized retry and worker restart.                                     | Web/lookup/payload tier/count/discount agree. Mock/unavailable providers leave jobs pending. Failed jobs offer an admin-only retry; no QR/auth/provider tokens are exposed. Mock success proves queue behavior only. Live-device verification remains blocked until credentials, issued passes and devices are available.           |
| 12 Historical transition | Use the History merchant UUID from seed output in the commands below. Review dry-run before applying to this test fixture. Rerun seed and backfill.                                                                                                                    | Three recorded purchases, one fully refunded → **2 qualifying purchases**; the partial refund retains its point. Multi-item DrinkEvents are not separate purchases. One unmatched event is reported separately. Existing reward balance `10000` milli-units and wallet/QR identities remain unchanged. Rerun skips converted cards. |

```sh
# These commands target ONLY the explicit acceptance test database.
MONGODB_URI="$TIER_FIXTURE_URI" pnpm tiers:backfill --dry-run --restaurant=<history-uuid>
MONGODB_URI="$TIER_FIXTURE_URI" pnpm tiers:backfill --apply --confirm-database=tier_acceptance_test --restaurant=<history-uuid>
MONGODB_URI="$TIER_FIXTURE_URI" pnpm tiers:backfill --apply --confirm-database=tier_acceptance_test --restaurant=<history-uuid>
pnpm fixtures:tiers
```

The unmatched event requires a merchant/operator conversion decision; it is never
silently grouped into a purchase. Legacy reward units are historical accounting,
not tier progress. Existing drink-count thresholds still require merchant review.
No command here has been applied to the live Atlas database.

## Verification evidence

Run `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test`, and
`pnpm test:acceptance`. Test results are recorded below after execution.
The acceptance command includes the new integration suite, the existing tier
transaction suite, fixture guard tests, and both Chromium browser suites.
Historical Phase 2/3 integration tests that still activate retired programs are
not used as acceptance evidence; this does not certify every old smoke script.

Physical phone camera testing and real Apple/Google device refresh are separate
from simulated camera denial, signed test passes and mocked provider delivery.

Executed verification on the disposable native MongoDB 7.0 replica set, with
Node 22 and Chromium (no Atlas data used):

| Check              | Result | Evidence                                                                                          |
| ------------------ | ------ | ------------------------------------------------------------------------------------------------- |
| Typecheck          | Passed | `tsc --noEmit`                                                                                    |
| Lint               | Passed | `eslint . --max-warnings 0`                                                                       |
| Build              | Passed | Both `tsconfig.build.json` and `tsconfig.seed.json`; fixture credentials excluded from seed build |
| Formatting         | Passed | `prettier --check .`                                                                              |
| Full unit suite    | Passed | 150 tests, including QR decoding, wallet payloads and fixture target guards                       |
| Acceptance command | Passed | 25 tests across six files: six unit checks, 17 integration tests, two Chromium workflows          |

| Acceptance test                        | Status                   | Executed evidence                                                                                                                                                                               |
| -------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3 Scanner                              | Passed, automated        | Repeated scoped lookup, invalid URL/foreign card rejection, manual token flow and simulated camera denial; real phone camera not exercised                                                      |
| 4 First purchase                       | Passed                   | QAR40 subtotal, 15%/QAR6 discount, QAR34 payable, progress 1                                                                                                                                    |
| 5 Second purchase                      | Passed                   | 15% applied, Silver unlocked after confirmation                                                                                                                                                 |
| 6 Quantity and further tiers           | Passed                   | Multi-item QAR100 → QAR80, one point; fourth unlocks Gold, fifth uses 25%                                                                                                                       |
| 7 Duplicate/recovery                   | Passed                   | Same-key parallel replay, changed-input rejection, Chromium committed-response loss and reload recovery                                                                                         |
| 8 Concurrency/atomicity                | Passed                   | Competing quotes, stale revisions, purchase/pass/outbox failure rollback and safe retry                                                                                                         |
| 9 History/refunds                      | Passed                   | Partial/full/refund replay, excess rejection, tier downgrade, unchanged historical prices and historical reward accounting; browser refund/card refresh                                         |
| 10 Merchant isolation                  | Passed                   | Lookup, purchase, history/detail, refund and delivery denial; operator admin access denied                                                                                                      |
| 11 Web/wallet consistency and delivery | Passed, mocked providers | Matching web/lookup/signed Apple/Google values; durable retry after worker restart; card refresh after purchase, tier publish and refund; scoped admin retry with CSRF                          |
| 11 Live device delivery                | Blocked                  | No live provider credentials, issued passes or real-device session used; mocked success does not prove live refresh                                                                             |
| 12 Historical fixture/backfill         | Passed                   | Three purchases → two qualifying, one unmatched event reported, dry run unchanged, apply and reruns preserve identity/reward accounting; real fixture CLI rerun and production refusal executed |

The first aggregate browser run exposed an obsolete redirect expectation and a
test-camera mock incompatibility. A later card assertion also needed to wait for
the final tier rather than the intermediate first-purchase refresh. Those test
issues were corrected before the complete acceptance command passed. No failed
checks remain in the executed acceptance set. The full historical integration
suite and Docker smoke were not run and are not marked passed.
