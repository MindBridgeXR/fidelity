# Fidelity company administration

The newer [reusable-program and two-role contract](REUSABLE_PROGRAMS.md) supersedes the legacy role names and merchant-local tier editing described below.

This consolidates the current application and MongoDB persistence. It introduces no second application, provider integration, data conversion or live migration. Existing customer cards, IDs, QR tokens, purchases, subscriptions and wallet identifiers are retained. The supplied attachment contained the written brief only; the shell reuses the existing Fidelity dashboard's green sidebar, typography, panels and responsive layout.

## Feature-to-destination inventory

| Existing capability                                           | Company destination                                                                                                      | Merchant destination                                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Combined platform merchant/customer listing                   | `/platform/merchants`, `/platform/end-users`                                                                             | Own memberships through contextual Dashboard link                                                             |
| Merchant statistics                                           | `/platform` now reports company-wide data; merchant scope remains explicit                                               | Dashboard `/staff/stats`, including operator access                                                           |
| Plan configuration and manual subscription ledger             | `/platform/subscriptions`, `/platform/plans`, merchant `billing` tab                                                     | Read-only service notice on Dashboard; existing own billing/history reads retained without primary navigation |
| Tier configuration/preview/publication                        | `/platform/loyalty` → merchant `loyalty` tab                                                                             | Existing legacy loyalty URL is read-only                                                                      |
| Branding and card preview/publication                         | Merchant `design` tab                                                                                                    | Card Designer `/staff/design`; restaurant admins can publish branding                                         |
| Menu/pricing and activation                                   | Merchant `menu` tab; activation after existing readiness validation                                                      | Legacy menu URL is read-only                                                                                  |
| Membership identity, tier, progress, history, wallet delivery | `/platform/end-users/:membershipId` redirects to explicit merchant membership detail                                     | Own membership directory remains contextual                                                                   |
| Purchase/refund history and authorized refund actions         | `/platform/purchases`, with merchant/type filters; merchant `purchases` tab opens existing quote/confirm refund workflow | Dashboard → Purchases and refunds (`/staff/purchases`) for restaurant admins                                  |
| Invitations, roles, disabling/revocation                      | `/platform/staff` → merchant `team` tab                                                                                  | Existing team page is read-only; no staff mutation rights                                                     |
| Durable wallet delivery inspection and retry                  | `/platform/wallets` → merchant `wallets` tab                                                                             | Existing authorized own wallet reads/retries retained as contextual support routes                            |
| Administrative audit                                          | `/platform/audit`, merchant `audit` tab                                                                                  | No company-wide access                                                                                        |
| Enrollment link/QR                                            | Merchant business profile and downloadable `enrollment-qr.png`                                                           | Existing public enrollment route and cards preserved                                                          |

Company navigation has exactly nine destinations: Overview, Merchants, End users, Loyalty programs, Subscriptions and plans, Purchases and refunds, Staff and access, Wallet operations, Audit log. Merchant primary navigation is Dashboard, Card Scanner, Card Designer; operators see Dashboard and Card Scanner.

**Terminology:** merchants are the platform's clients. End-user totals are **merchant memberships**, not deduplicated people. The same phone at two merchants remains two memberships. General company directories deliberately project safe fields rather than serialize customer passes, credential hashes, invitation tokens or wallet authentication data.

## Final permissions

| Action                                       | SUPER_ADMIN                                          | RESTAURANT_ADMIN                                 | OPERATOR                              |
| -------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------ | ------------------------------------- |
| Login destination                            | `/platform`                                          | `/staff/stats`                                   | `/staff/stats`                        |
| Company overview/directories/audit           | Yes                                                  | Denied                                           | Denied                                |
| Explicit merchant support workspace          | Yes, own actor identity retained                     | Denied                                           | Denied                                |
| Own merchant Dashboard/scanner               | Through explicit support management where applicable | Yes                                              | Yes                                   |
| Card design and branding publication         | Yes, selected merchant URL                           | Own merchant only                                | Denied                                |
| Tier thresholds, benefits, colors and names  | Yes                                                  | Read-only; forged designer payload rejected      | Denied                                |
| Menu/pricing/merchant activation             | Yes                                                  | Read-only menu                                   | Catalogue for scanner only            |
| Plans, external payments, grants/corrections | Yes                                                  | Own read-only history                            | Denied                                |
| Staff invitations/role/access changes        | Yes                                                  | Read-only                                        | Denied                                |
| History, scoped exports, authorized refunds  | Yes                                                  | Own merchant, including after entitlement expiry | Denied administrative history/refunds |
| Wallet inspection/retry                      | Yes                                                  | Existing own support permission retained         | Denied                                |

Platform super-admin provisioning remains the existing `pnpm admin:bootstrap` operator command; the company staff directory lists those accounts without exposing credentials. Merchant invitations and access controls are usable in the company UI. No new password reset or impersonation workflow was introduced.

## Routing and cross-tab safety

The main merchant support workspace is `/platform/merchants/:merchantId`. Its tabs are:

```
/platform/merchants/:merchantId
/platform/merchants/:merchantId/billing
/platform/merchants/:merchantId/loyalty
/platform/merchants/:merchantId/design
/platform/merchants/:merchantId/menu
/platform/merchants/:merchantId/customers
/platform/merchants/:merchantId/customers/:membershipId
/platform/merchants/:merchantId/purchases
/platform/merchants/:merchantId/team
/platform/merchants/:merchantId/wallets
/platform/merchants/:merchantId/audit
/platform/merchants/:merchantId/enrollment-qr.png
```

Shared merchant handlers are registered under explicit master paths, retaining the same pricing, tier, refund, wallet and publication services. Their APIs replace `/api/staff/` with `/api/platform/merchants/:merchantId/`. Billing services retain `/api/platform/billing/merchants/:id/…`. The platform session no longer reads or writes `restaurantContextId`; the historical field remains in persistence so no records need removal.

For every master request, the server verifies SUPER_ADMIN, validates the URL merchant ID, loads that merchant, and derives a merchant-bound CSRF token for mutations. A token from merchant A cannot authorize merchant B. This selection exists only for that request. Tabs retain independent forms, draft storage keys and mutation URLs. Logout uses the platform CSRF context. Master actions audit the actual actor and affected merchant; profile changes additionally retain immutable reason/before/after details and refresh cards through the durable outbox.

The old `POST /api/platform/merchants/:id/open` contract returns an explicit workspace URL and audits opening; it no longer switches session scope. Merchant creation returns the new explicit menu URL. The old `GET /platform/subscriptions/:id` safely redirects to the merchant billing tab. Unscoped master requests to legacy `/staff/*` pages redirect to the merchant directory; unscoped master mutations under `/api/staff/*` are rejected, never redirected/replayed. Restaurant users retain their own historical GET pages and operational APIs, with current role enforcement.

Company overview ranges are UTC inclusive calendar dates, with the end converted to an exclusive bound; maximum range is 366 days. Confirmed purchases keep original prices; recorded refunds have their own totals. Each currency is displayed separately. External subscription receipts are never called bank-verified revenue. Service statuses use the shared time-evaluated entitlement calculation, separately from operational ACTIVE/DRAFT state. Near-expiry means paid-through within seven days.

Directories use bounded native MongoDB pages of 25, stable ordering, safe projections and supporting indexes. Merchant status filtering uses the shared entitlement evaluation rather than an out-of-date stored status. Merchant selector suggestions are bounded; **Merchant name or enrollment slug (all merchants)** searches beyond those suggestions. Full status summaries necessarily evaluate all merchants' billing coverage metadata. This is not a materialized analytics system; profile it before a very large rollout. No usage limits were introduced.

## Manual acceptance

Use the existing isolated billing fixtures described in [MANUAL_BILLING.md](MANUAL_BILLING.md). Do not seed or migrate the live Atlas database. The review app uses `http://127.0.0.1:3001`; all fixture accounts have password `billing-test-only-2026`.

1. Sign in as `billing-platform@example.test`. Confirm `/platform`, all nine navigation sections, and real counts. Change the date range. Search/filter merchants and end users, including merchant-name filtering. Purchase and refund totals appear independently by currency.
2. Open a merchant from **Merchants**. Confirm the prominent business name, enrollment URL and downloadable QR. Open each tab. Plans/payments use the existing external-payment preview/confirmation flow; no checkout or banking credentials are collected.
3. Open two merchant workspaces in separate tabs. Change profile names or publish different menu values in each. Confirm each merchant changes only in its own tab. Do not perform this against live records during acceptance.
4. In a merchant's **Loyalty programs** tab, preview then publish a tier change. Check card revisions/outbox and unchanged historical purchase prices. In **Card Designer**, preview and publish branding. Menus, invitations, last-admin protection, history/refunds and failed-wallet retries use their existing controls.
5. Open **End users**, then a membership. Confirm merchant identity, current tier/discount, qualifying purchases, next-tier/top-tier state, purchase/refund history link and wallet delivery state. Try the same membership ID under another merchant: 404. Directory HTML and exports must not contain QR/authentication bearer tokens.
6. Sign in separately as `billing-paid@example.test`. Confirm the three merchant navigation items and own dashboard. Publish branding in **Card Designer**. A forged tier edit inside the designer payload must be denied. Dashboard contextual links preserve own customer/history/refund access. Tier, subscription, activation and staff mutations remain denied.
7. Sign in as `billing-paid-cashier@example.test`: Dashboard and Card Scanner only. Designer and master URLs/APIs return 403. Scanner purchase confirmation still uses current server entitlement and the existing confirmation workflow.
8. Sign in as `billing-unpaid@example.test`: Dashboard shows service-unavailable/contact-platform guidance. Historical reads remain available; new enrollment/purchases remain blocked. Paid renewal restores access without resetting progress.
9. Repeat the overview and merchant profile with `?lang=ar`, at 320 px; check English at 390 px and desktop at 1440 px. Static asset versions and the staff service-worker cache were advanced to prevent stale dashboard scripts after refresh.

## Verification and limitations

Run with Node 22 and an explicitly isolated test replica set:

```sh
pnpm typecheck
pnpm lint
pnpm build
pnpm test
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm test:master
```

Current regression selection:

```sh
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm exec vitest run --project integration --maxWorkers=1 --no-file-parallelism tests/integration/billing.test.ts tests/integration/tier-program.test.ts tests/integration/tier-acceptance.test.ts tests/integration/membership-design.test.ts
MONGODB_TEST_URI='mongodb://127.0.0.1:27018/fidelity_test?replicaSet=fidelity-test&directConnection=true' pnpm exec vitest run --project browser --maxWorkers=1 --no-file-parallelism
```

The new master tests cover role landing pages, every master navigation destination, direct API denial, branding/rule separation, tenant-bound exports/details, merchant search/pagination, same-phone separate memberships, currency/range reporting, actual actor audit, QR download, wallet retry and two-tab CSRF isolation. Browser tests publish menus, tiers and merchant branding; existing browser journeys test billing lost-response recovery and purchase/refund recovery. Captures are under `.cache/master/`: `overview-1440.png`, `overview-390.png`, `merchant-ar-320.png`, `merchant-designer-390.png`.

A broader exploratory run also exercised obsolete Phase 2 suites. `tests/integration/staff.test.ts` cannot initialize its 0%/5% tier fixtures (20 tests skipped after setup failure). `delivery-and-stats.test.ts` has five failures expecting new legacy `confirmDrink` awards or raw DrinkEvent-based statistics; nine other cases pass. These predate this consolidation and conflict with the documented tier-only purchase contract; they remain a separate test-conversion gap. Current tier, cashier, session/role, refund and durable-wallet scenarios have dedicated current-contract coverage. The legacy V2 foundation suite likewise documents old reward assumptions and is not the release acceptance command.

No live data was modified or deployed. Real external payment settlement, production Atlas connectivity and installed-wallet device delivery were not exercised. Screenshot-specific matching cannot be claimed without the missing image; the supplied written request's existing-style requirement was implemented.

### Recorded results

- Typecheck, repository lint (zero warnings), both production builds, and formatting checks passed.
- 163 unit tests passed.
- 35 current-contract integration tests passed: master 6, billing 9, tier program 8, tier acceptance 10, membership publication 2. The final master rerun includes logout from a merchant support page and immutable profile audit detail.
- All five current Chromium workflows passed: master administration/multiple tabs/merchant branding, billing recovery, tier/cashier flow, membership presentation, and onboarding/purchase/refund recovery. Older navigation selectors were updated to the new explicit routes and primary menus.
- The broader legacy-suite failures described above remain visible and are not included in those passing counts.
