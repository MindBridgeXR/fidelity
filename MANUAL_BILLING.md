# Merchant subscriptions and external billing

The newer [reusable-program and two-role contract](REUSABLE_PROGRAMS.md) supersedes the legacy role names and merchant-local tier editing described below.

The newer [company administration contract](MASTER_ADMIN.md) supersedes the navigation and branding permissions below: restaurant admins can publish their own card branding, while tiers, billing, menus and staff mutations are master-admin only. Super-admin support uses explicit merchant URLs instead of session-wide switching.

Customer membership stays free. Merchant fees do not enter drink purchases, tier qualification, discounts or refunds. Billing uses the current MongoDB replica-set adapter and shares its transactions and durable wallet outbox. No payment provider, checkout, card collection, hosted portal, webhook, email or statutory invoice is implemented.

## Access and accounting

- New merchants default to `billingPolicy: ENFORCED` and have no enrollment/purchase entitlement until a super admin records coverage or a temporary grant. A plan assignment alone does not activate service.
- Existing merchants with a missing/null policy retain access until explicitly migrated. They are shown as **rollout pending**, never as paid. Their existing administration permissions are retained during this transition; managed read-only permissions apply after rollout.
- Operational restaurant status, subscription state, and evaluated service entitlement are separate. An inactive restaurant does not become operational merely because coverage is paid.
- Each externally received payment records one complete monthly or annual interval at the agreed price. The UI previews the server-calculated coverage end and grace deadline before confirmation. Partial deposits, prorations and automatic collection are outside this release. No production prices or usage limits are supplied.
- Prices are positive integer minor units, validated against the currency's precision (for example QAR 2 decimals, TND 3, JPY 0). Plan edits do not rewrite agreements or payment snapshots. Reassign the agreement explicitly to change its future price; a negotiated price requires an audit reason. Archived plans cannot be newly assigned.
- Coverage uses UTC instants and calendar months/years, with end-of-month preservation. Starts are inclusive; ends are exclusive. Consecutive coverage joins; gaps do not grant early access. The renewal form preserves exact timestamps from previous coverage.
- Initial grace is **7 days**, configurable through `BILLING_GRACE_DAYS` (0–90), then snapshotted on the agreement. Protected operations evaluate server time on every request. Cancellation ends access at paid coverage end with no additional grace. Valid renewed coverage clears scheduled cancellation.
- Complimentary access and support overrides have mandatory reasons and expiries, are stored separately, and never create payment records. They expire without their own grace. Any separately valid paid coverage still applies.
- Payment recording, coverage, agreement projection, audit and customer-card/outbox revisions commit atomically. Merchant locks, request keys, external references and overlap checks prevent duplicate extensions. The browser retains uncertain requests across reloads and retries the same key.
- Reversal/correction appends linked history and invalidates the coverage projection; it never deletes or rewrites the original payment. A correction adds its replacement in the same transaction. **Recording a reversal does not return or move money.** Settle actual external money separately.
- After expiry, new enrollment and purchase confirmation are blocked. Lookup, customer cards/QRs, history, exports and authorized refunds remain available. Tier progress and wallet identifiers are preserved. Wallet work/retries continue asynchronously; installed wallet displays can be stale, so cashier authorization always uses the server.

The modular domain/service/store code is under `src/billing/`. A future provider can invoke these validated services without replacing entitlement rules. `BillingPlanVersion`, `SubscriptionAgreementVersion`, immutable payment snapshots, `BillingAuditNote` and existing `AuditEvent` preserve administrative history.

## Actual navigation and permissions

Sign in at `/staff/login`.

| Role             | Navigation / routes                                                                                                                        | Permissions                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super admin      | Platform → Merchant subscriptions (`/platform/subscriptions`) → merchant detail (`/platform/subscriptions/:id`); Plans (`/platform/plans`) | Configure/archive plans, assign agreements, preview/record payments and renewals, cancel, grant, reverse/correct; publish loyalty/branding and manage staff through existing merchant support navigation |
| Restaurant admin | Subscription & billing (`/staff/billing`), Customers (`/staff/customers`), Loyalty program, Card designer, Purchases and refunds           | Own subscription/payment history and CSV; own customer directory, program and operational records; managed loyalty/branding/staff views are read-only; authorized refunds remain available               |
| Cashier          | Card scanner (`/staff/scan`)                                                                                                               | Existing lookup, review and confirmation workflow; new purchases require current entitlement; no billing administration                                                                                  |

Super-admin JSON APIs are under `/api/platform/billing/merchants/:id`: `/assign`, `/payments/preview`, `/payments`, `/payments/:paymentId/preview`, `/payments/:paymentId/correct`, `/payments/:paymentId/reverse`, `/grants`, `/cancel`. Plan mutation is `/api/platform/billing/plans`. They require a current super-admin session and CSRF token. Merchant reads/exports are `/api/staff/billing`, `/api/staff/billing/export`, `/api/staff/customers/export`. Foreign-merchant reads are rejected. Customer exports follow the current paginated search (25 rows), not an unbounded database dump.

## Existing merchant rollout

**No live migration or live billing record was changed during implementation.** Back up the selected database and review each merchant's actual external agreement/payment before applying. Do not infer paid status from purchases, loyalty balances or operational status. The independent tier-progress backfill is unchanged.

Use Node 22 and the configured `MONGODB_URI`. Run the report first:

```sh
pnpm billing:rollout --dry-run
```

It performs reads only and reports every merchant's ID, slug, enforcement marker, presence of a subscription, and evaluated service state. Remaining work is every row with `enforced: false`; `hasSubscription: false` separately identifies missing agreements. Grants may intentionally exist without a plan. Rerun the report after each reviewed rollout.

Create a private JSON file for **one** merchant. Replace all placeholders with real reviewed values and fresh UUID request keys. The actor must already be an enabled super admin. Example temporary transition:

```json
{
  "actorId": "<existing-super-admin-uuid>",
  "merchantId": "<merchant-uuid>",
  "grant": {
    "idempotencyKey": "<fresh-request-uuid>",
    "kind": "COMPLIMENTARY",
    "expiresAt": "<reviewed-future-ISO-UTC-instant>",
    "reason": "Reviewed temporary access while external renewal is arranged",
    "applyRollout": true
  }
}
```

For confirmed paid rollout, replace `grant` with both `assignment` and `payment`:

```json
{
  "assignment": {
    "planId": "<configured-active-plan-uuid>",
    "interval": "MONTHLY",
    "expectedRevision": 0,
    "reason": "Reviewed external subscription agreement",
    "applyRollout": true
  },
  "payment": {
    "idempotencyKey": "<fresh-request-uuid>",
    "expectedRevision": 1,
    "amount": "<exact-full-agreed-major-unit-amount>",
    "currency": "<plan-ISO-currency>",
    "receivedAt": "<actual-received-ISO-instant-not-in-future>",
    "coverageStart": "<reviewed-ISO-coverage-start>",
    "method": "BANK_TRANSFER",
    "externalReference": "<optional-external-receipt-reference>",
    "notes": "Confirmed externally; no banking credentials"
  }
}
```

Include `actorId` and `merchantId` at the top level as in the first example. For an existing agreement, use its current revision for assignment and that revision plus one for payment. `ANNUAL`, `CASH` and `OTHER` are also supported. End date derives from interval; review it in the UI before rollout if needed. Assignment and payment apply together atomically.

```sh
pnpm billing:rollout --apply --file=/private/path/reviewed-merchant.json --confirm-database=EXACT_DATABASE_NAME
pnpm billing:rollout --dry-run
```

Apply refuses a mismatched database confirmation. Rerunning for an enforced merchant returns `changed: false`; it does not add coverage or extend a grant. Use the normal billing UI for later renewals or changes. Newly created enforced merchants also use the UI, rather than this legacy rollout command. Keep JSON files out of source control.

## Isolated fixtures and manual acceptance

Fixtures refuse production, require an explicitly selected database ending `_test`, and refuse the configured application database. **Never point fixture commands at Atlas application data.** A disposable replica set must already be running; this is test infrastructure, not a change to Atlas persistence.

```sh
export NODE_ENV=development
export TIER_FIXTURE_URI='mongodb://127.0.0.1:27018/billing_preview_test?replicaSet=fidelity-test&directConnection=true'
pnpm fixtures:billing
pnpm dev:acceptance
```

The preview binds `http://127.0.0.1:3001`, overrides its own database with the selected fixture URI, and uses mock wallets. Fixture reruns preserve records, payment counts and progress; they do not extend coverage or reset passwords. Output includes merchant IDs and card URLs. Separate `_test` databases are created/dropped by automated tests.

All fixture accounts use password **`billing-test-only-2026`**:

| Account                             | Purpose                                       |
| ----------------------------------- | --------------------------------------------- |
| `billing-platform@example.test`     | Super admin                                   |
| `billing-paid@example.test`         | Managed, paid restaurant admin                |
| `billing-unpaid@example.test`       | Managed, unpaid restaurant admin              |
| `billing-legacy@example.test`       | Existing merchant pending rollout             |
| `billing-paid-cashier@example.test` | Paid cashier (same pattern for unpaid/legacy) |

The fixture plan's QAR 100 monthly / QAR 1,000 annual prices are **test data only**, not production pricing. Its synthetic external receipt is not collected money.

1. Sign in as the platform admin. Open **Merchant subscriptions**, inspect the paid/unpaid/legacy statuses, then **Plans**. Create/edit/archive a test plan; confirm old payment snapshots retain their price.
2. Open the unpaid merchant. Its plan alone grants no service. Preview a test externally received payment; confirm no payment exists before confirmation. Confirm it, then preview/record a renewal starting exactly at paid-through. Try overlapping dates: saving must fail.
3. Retry the same saved request after a simulated lost response/reload: only one receipt/coverage is recorded. Change the payload with the same key through an API: it must be rejected.
4. Expand an original payment's correction controls, preview a corrected entry, and confirm. Original receipt remains alongside its reason and linked replacement. Schedule cancellation; access lasts to paid coverage end and grace disappears.
5. On unpaid/legacy merchants, grant a short complimentary period or support override with a reason. It appears under temporary grants, never under payments. Expiry/grace boundaries are also covered with controlled server-time tests; do not change your computer clock or live records.
6. Sign in as the restaurant admin. Billing history/CSV and Customers work; there are no payment-editing controls, and managed loyalty/card-design/staff editing is unavailable. Try another merchant ID: access is denied. The cashier cannot open billing.
7. Use `/join/billing-demo-paid` and its generated `/card/:token`. Confirm one purchase through the existing scanner workflow, then test expiration/reactivation in automated tests: progress, token, refunds, history and wallet identifiers survive. `/join/billing-demo-unpaid` stays blocked until activation.
8. Repeat billing/card navigation with `?lang=ar`, check RTL at 320 px and English at 390 px. Customer cards show a service-unavailable notice when expired; wallet displays explicitly warn that server confirmation controls availability.

## Verification commands

```sh
pnpm typecheck
pnpm lint
pnpm build
pnpm test
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm test:billing
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm test:acceptance --maxWorkers=1 --no-file-parallelism
```

Billing tests cover activation, renewal, concurrent duplicate keys, overlap rejection, currency precision, price snapshots, grace/cancellation/grant boundaries, direct API enforcement, suspended-card/refund/history access, reactivation, correction rollback, permissions/isolation/CSRF, actual CLI dry run/apply/reruns/production refusal, and browser recovery from a committed response lost in transit. Browser captures are generated at `.cache/billing/platform-merchant-390.png` and `.cache/billing/merchant-ar-320.png`. Real external receipt verification and installed Apple/Google device delivery remain operator acceptance tasks.

### Results from implementation verification

- Typecheck, repository ESLint (zero warnings), both production TypeScript builds, and formatting checks passed.
- All 163 unit tests passed. The selected integration suites passed 29 tests (billing 9, tier program 8, tier acceptance 10, membership publication 2).
- Four Chromium workflows passed: billing, tier/cashier, membership design/cards, and V2 onboarding/refunds. In the combined parallel run, tier and membership publication polls timed out; both passed unchanged in a sequential rerun. Run browser suites sequentially on constrained machines.
- No rollout, billing mutation or fixture command was run against Atlas. External payment settlement and real installed-wallet delivery were not exercised.
