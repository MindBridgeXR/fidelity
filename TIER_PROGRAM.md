# Tier-only loyalty

Every member starts with 15% off all drinks, including the first purchase. One
confirmed basket earns one qualifying purchase regardless of price or quantity.
Qualification is lifetime and merchant-specific. It is never a redeemable balance.
The tier before purchase prices the basket; a newly unlocked tier applies to the
next purchase. A full refund removes one qualifying purchase exactly once. A
partial refund removes none. A full refund can therefore move a member to a lower
tier; there are no scheduled downgrades, expiry, or resets.

## Configuration and publishing

Use **Card designer** at `/staff/design`. `/staff/loyalty` redirects there. Review
the preview and final review step, then publish. Starting benefits are fixed at
zero purchases / 15%. Higher thresholds and discounts must strictly increase;
thresholds and percentages are integers and discounts must be below 100%.
New merchants and the example seed contain only the starting tier. Higher benefits
require an explicit admin edit. Publishing is revision-checked, refreshes existing
card versions, and queues the existing durable Apple/Google delivery jobs atomically.

Published tiers still use the persisted `minPoints` field, now meaning qualifying
purchases. Existing compatible names, colors, and thresholds are retained. Old
drink thresholds need merchant review: five drinks in one basket now qualify as
one purchase. Runtime compatibility raises the starting tier to 15% and excludes
higher tiers that do not strictly exceed it or have invalid thresholds. No higher
discount is invented. The backfill report lists original and compatible tiers;
the admin must preview and publish the intended configuration.

## Persistence and historical accounting

MongoDB remains the runtime database. Existing Prisma schema/client files are used
only for the repository's existing generated TypeScript types, not SQL access.
No SQL migration is required or added.

New passes have `qualifyingPurchaseCount: 0` and `tierProgressVersion: 1`.
Existing documents missing version 1 require the explicit backfill before a new
priced purchase can be quoted or confirmed (`TIER_MIGRATION_REQUIRED`). Existing
customer identities, QR tokens, wallet identifiers, and audit history are retained.

New purchase confirmation atomically writes the purchase and its price snapshot,
increments qualification by one, advances the pass version, and queues wallets.
Idempotency keys, merchant/pass locks, quote/menu revisions, and pass-version checks
prevent duplicates and stale pricing. Scans, quotes, previews, and pass downloads
do not award progress. Per-drink events remain operational history, never the
qualification counter. The legacy unpriced confirm-drink endpoint only replays old
successful requests; new confirmations require the existing menu/basket workflow.

Spend/stamp activation endpoints return `LOYALTY_MODES_RETIRED`. New purchases
reject redemption. Historical reward balances, program versions, purchase results,
earned/redeemed amounts, and reward/refund ledgers are not deleted or converted.
Historical refunds still use the original purchase's program, allocation, and
rounding rules, even after tier conversion. Such refunds can also reverse the
purchase's qualification when its entire basket has been returned. Application
repositories reject updates/deletes of purchase, refund, reward, audit, and drink
history. Operator-level direct database access is outside that application guard.

## Explicit backfill (not run against Atlas during implementation)

Take a backup and pause purchase/refund writes during the cutover. Run the command
from the same configured environment as the application. Dry-run is the default:

```sh
pnpm tiers:backfill --dry-run
# Optional merchant scope, using the persisted restaurant UUID:
pnpm tiers:backfill --dry-run --restaurant=<restaurant-id>
```

Review the JSON report before applying. It includes:

- Qualifying count for each existing pass: each recorded Purchase counts once
  unless all its original line quantities have been refunded.
- Standalone legacy DrinkEvent IDs without a corresponding purchase. They are
  reported separately and do not become qualification. Do not infer groupings.
- Preserved legacy reward balances, original tiers, compatible tiers, and the
  threshold-review flag.
- Already-converted cards, which are skipped on every rerun.

Apply only after reviewing the exact target and conversion decisions:

```sh
pnpm tiers:backfill --apply --confirm-database=<exact-database-name>
# Add the same --restaurant=<restaurant-id> scope if used for review.
```

The command performs a fresh transactional calculation per merchant, locks its
cards, writes only version-1 progress metadata, advances revisions, queues wallet
updates, and appends a conversion audit event. It never rewrites historical
purchases/refunds or changes reward units. Reruns do not reset progress accrued
after conversion. Large merchants may need an operational maintenance window;
conversion is intentionally atomic per merchant rather than silently partial.

Decisions still requiring a merchant/operator: whether standalone legacy drinks
represent verifiable purchases, what new purchase thresholds are appropriate,
and how to settle outstanding historical reward liabilities. No automatic
conversion of those records is included.

## Verification

The Wallet enrollment card shows tier progress as purchases since entering the
current tier divided by the purchase gap to the next tier. Qualifying purchases
remain the lifetime total. For thresholds 0/2/4, the starting tier shows 0/2 then
1/2; Silver starts at 0/2 with two lifetime purchases. The top tier shows an
explicit completion message. The horizontal meter follows these gaps continuously; numeric purchase counts
remain exact. The old independent
stamp-count layout setting no longer determines tier progress or appears in the
designer controls. No historical backfill is implied by this presentation change.

For reproducible fixtures, exact-price workflow checks and merchant-facing wallet
delivery controls, use [Tier acceptance](TIER_ACCEPTANCE.md).

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:tiers
pnpm smoke:v2
pnpm build
```

Database/browser tests require a disposable localhost replica set and
`MONGODB_TEST_URI` with a database ending in `_test`. They never use Atlas's
`MONGODB_URI`. The dedicated tier suite covers initial eligibility, first pricing,
basket quantities, tier crossings, duplicate/concurrent confirmations, rollback,
refunds, publication, tenant isolation, historical refunds, and backfill reruns.
Wallet unit tests sign real local Apple packages and validate Google payloads.
Browser tests cover the existing cashier interaction, mobile RTL, and lost-response
recovery. Older Phase 1/2 integration scripts still contain historical drink-count
expectations; use the tier suite for the current loyalty contract.
